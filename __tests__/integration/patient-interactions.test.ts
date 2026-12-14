import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { getDbPool } from '@/lib/db';
import { getPatientMessages } from '@/lib/communication';
import { decideAppointmentOffer } from '@/lib/appointment-offer-decision';
import { publishReminderCard, completeReminderCard, recordRepeatReminder } from '@/lib/patient-reminder-chat';
import { getPatientPortalSessionInfo, verifyPatientPortalSession } from '@/lib/patient-portal-server';
import { GET as portalAppointments } from '@/app/api/patient-portal/appointments/route';
import { GET as messages } from '@/app/api/messages/route';
import { POST as requestDocument } from '@/app/api/document-request-send/route';
import { POST as uploadDocument } from '@/app/api/patient-portal/documents/route';
import { POST as saveLog, GET as readLogs } from '@/app/api/communication-logs/route';
import { POST as mergePatients } from '@/app/api/admin/merge-patients/route';
import { PUT as moveAppointment } from '@/app/api/appointments/[id]/route';
import { listenForPatientInteractions } from '@/lib/messaging/interaction-listener';
import { cleanupCreated, createTestAppointment, createTestPatient, createTestEpisode, createTestSlot, createTestUser } from './helpers/factories';
import { authedRequest, type TestAuthUser } from './helpers/auth';

vi.mock('@/lib/appointment-offer-notifications', () => ({ notifyOfferDecision: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/lib/patient-portal-server', () => ({
  verifyPatientPortalSession: vi.fn(), getPatientPortalSessionInfo: vi.fn(),
}));
vi.mock('@/lib/ftp-client', () => ({
  isFtpConfigured: () => true, getMaxFileSize: () => 1e6,
  generateDocumentFilename: () => 'test.pdf', uploadFile: async () => '/test.pdf',
}));

let patientId: string;
let user: TestAuthUser;
beforeEach(async () => {
  user = { ...await createTestUser(undefined, { role: 'admin' }), role: 'admin' };
  patientId = (await createTestPatient()).id;
  await getDbPool().query('UPDATE patients SET kezeleoorvos_user_id=$2 WHERE id=$1', [patientId, user.id]);
  vi.mocked(verifyPatientPortalSession).mockResolvedValue(patientId);
  vi.mocked(getPatientPortalSessionInfo).mockResolvedValue({ patientId });
});

afterEach(async () => {
  vi.clearAllMocks();
  await getDbPool().query(
    'DELETE FROM appointment_status_events WHERE appointment_id IN (SELECT id FROM appointments WHERE patient_id=$1)',
    [patientId],
  );
  await cleanupCreated();
});

async function pending() {
  const first = await createTestSlot(undefined, user.id, { state: 'booked', status: 'booked' });
  const second = await createTestSlot(undefined, user.id, { startTime: new Date(Date.now() + 8 * 86400000) });
  const { id } = await createTestAppointment(undefined, { patientId, timeSlotId: first.id });
  const { rows } = await getDbPool().query(
    `UPDATE appointments SET approval_status='pending',approval_token=repeat('a',64),
       dentist_email=$2,alternative_time_slot_ids=$3::jsonb WHERE id=$1 RETURNING offer_id`,
    [id, user.email, JSON.stringify([second.id])],
  );
  return { appointmentId: id, offerId: rows[0].offer_id, slotId: first.id };
}

async function chat(doctorId = user.id, canActAsPatient = true) {
  return getPatientMessages(patientId, { doctorId, isPatientPortal: true, canActAsPatient });
}

describe('Páciensinterakciók a közös üzenetfolyamban', () => {
  it('csak véglegesítés után küld tartalom nélküli frissítési jelzést a megfelelő címzetteknek', async () => {
    const emit = vi.fn();
    const to = vi.fn(() => ({ emit }));
    const stop = listenForPatientInteractions({ to } as unknown as Parameters<typeof listenForPatientInteractions>[0]);
    const client = await getDbPool().connect();
    try {
      await vi.waitFor(async () => {
        const listening = await client.query(`SELECT 1 FROM pg_stat_activity
          WHERE datname=current_database() AND query='LISTEN patient_interaction_change' AND state='idle'`);
        expect(listening.rowCount).toBeGreaterThan(0);
      }, { timeout: 5000 });
      await client.query('BEGIN');
      expect(await publishReminderCard(client, patientId, 'consent')).toBe(true);
      await client.query('ROLLBACK');
      await client.query('BEGIN');
      expect(await publishReminderCard(client, patientId, 'consent')).toBe(true);
      expect(emit).not.toHaveBeenCalled();
      await client.query('COMMIT');
      await vi.waitFor(() => expect(emit.mock.calls).toEqual([['patient-interactions-changed']]));
      expect(to).toHaveBeenCalledWith(['patient:' + patientId, 'user:' + user.id, 'staff:admin']);
    } finally {
      stop();
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('összevonáskor a két azonos teendő miatt nem veszhet el egy üzenet sem', async () => {
    const pool = getDbPool();
    const secondary = await createTestPatient();
    await pool.query('UPDATE patients SET kezeleoorvos_user_id=$2 WHERE id=$1', [secondary.id, user.id]);
    await publishReminderCard(pool, patientId, 'consent');
    await publishReminderCard(pool, secondary.id, 'consent');
    await publishReminderCard(pool, secondary.id, 'self_fill');
    const result = await mergePatients(await authedRequest('http://test.local/api/admin/merge-patients', {
      user, method: 'POST', body: { primaryPatientId: patientId, secondaryPatientId: secondary.id },
    }));
    expect(await result.json()).toMatchObject({ success: true });
    const cards = await chat();
    expect(cards).toHaveLength(3);
    expect(cards.filter(m => m.interaction?.action)).toHaveLength(2);
  });

  it('a beteg csak a saját kártyáján dönthet, az elutasított ajánlat változatlanul visszakereshető', async () => {
    const { appointmentId, offerId } = await pending();
    const [original] = await chat();
    expect(original.interaction).toMatchObject({ kind: 'offer', action: 'decide', appointmentId, offerId });
    expect(JSON.stringify(original)).not.toContain('a'.repeat(64));
    expect((await chat(user.id, false))[0].interaction).not.toHaveProperty('action');
    expect((await getPatientMessages(patientId, { isAdmin: true }))[0].interaction).not.toHaveProperty('action');
    expect(await chat((await createTestUser()).id)).toEqual([]);
    await decideAppointmentOffer({ channel: 'chat', patientId, appointmentId, offerId, decision: 'reject' });
    const [next, reply, old] = await chat();
    expect(old.id).toBe(original.id);
    expect(old.interaction).toMatchObject({ status: 'rejected', channel: 'chat', startTime: original.interaction!.startTime });
    expect(old.interaction).not.toHaveProperty('action');
    expect(reply).toMatchObject({ senderType: 'patient', readAt: null, interaction: { kind: 'activity', channel: 'chat' } });
    expect(next.interaction).toMatchObject({ action: 'decide', appointmentId });
    expect(next.interaction!.offerId).not.toBe(offerId);
    const { rows } = await getDbPool().query('SELECT approval_token FROM appointments WHERE id=$1', [appointmentId]);
    await decideAppointmentOffer({
      channel: 'email', token: rows[0].approval_token, offerId: next.interaction!.offerId!, decision: 'approve',
    });
    const updated = await chat();
    expect(updated[1].interaction).toMatchObject({ status: 'approved', channel: 'email' });
    expect(updated.every(m => !m.interaction?.action)).toBe(true);
    expect(updated.filter(m => m.senderType === 'patient' && !m.readAt)).toHaveLength(2);
  });

  it('lapozott beszélgetésben a régi ajánlatot a saját szálán lehet megtalálni és lezárni', async () => {
    const { appointmentId, offerId, slotId } = await pending();
    const pool = getDbPool();
    await pool.query(
      `INSERT INTO messages(patient_id,sender_id,sender_type,sender_email,message)
       SELECT $1,$2,'doctor','',i::text FROM generate_series(1,55) i`, [patientId, user.id],
    );
    const load = async (doctorId: string) => {
      const req = new NextRequest('http://test.local/api/messages?patientId=' + patientId + '&doctorId=' + doctorId, {
        headers: { 'X-Chat-Portal': '1', 'X-Chat-Page': 'latest' },
      });
      return (await messages(req)).json();
    };
    const first = await load(user.id);
    expect(first.hasMore).toBe(true);
    expect(first.messages).toHaveLength(50);
    expect(first.interactions).toMatchObject([{ interaction: { offerId, action: 'decide' } }]);
    expect((await load((await createTestUser()).id)).interactions).toEqual([]);
    await decideAppointmentOffer({ channel: 'chat', patientId, appointmentId, offerId, decision: 'approve' });
    const updated = await load(user.id);
    const card = updated.interactions.find((m: { id: string }) => m.id === first.interactions[0].id);
    expect(card.interaction.status).toBe('approved');
    expect(card.interaction).not.toHaveProperty('action');
    await pool.query("UPDATE available_time_slots SET start_time=start_time+interval '2 hours' WHERE id=$1",
      [slotId]);
    const portal = await portalAppointments(new NextRequest('http://test.local/api/patient-portal/appointments'));
    const [appointment] = (await portal.json()).appointments;
    expect(Date.parse(appointment.previousStartTime)).toEqual(Date.parse(card.interaction.startTime));
    expect(appointment.canCancel).toBe(true);
    expect(appointment).not.toHaveProperty('approvalToken');
  });

  it('portál és admin egyidejű bejelentkezésekor is külön kezeli az előnézetet és az élő beteget', async () => {
    await pending();
    const url = 'http://test.local/api/messages?patientId=' + patientId + '&doctorId=' + user.id;
    const portalRequest = async () => {
      const req = await authedRequest(url, { user });
      req.headers.set('X-Chat-Portal','1');
      return req;
    };
    const get = async () => (await messages(await portalRequest())).json();
    expect((await get()).messages[0].interaction.action).toBe('decide');
    vi.mocked(getPatientPortalSessionInfo).mockResolvedValueOnce({ patientId, impersonatedBy: user.id });
    expect((await get()).messages[0].interaction).not.toHaveProperty('action');
    vi.mocked(getPatientPortalSessionInfo).mockResolvedValueOnce(null);
    expect((await messages(await portalRequest())).status).toBe(401);
  });

  it('helyben átírt időpontra vagy vizittípusra a régi ajánlat már nem érvényes', async () => {
    const { appointmentId, offerId, slotId } = await pending();
    const pool = getDbPool();
    await pool.query("UPDATE available_time_slots SET start_time=start_time+interval '1 hour' WHERE id=$1", [slotId]);
    await pool.query("UPDATE appointments SET appointment_type='kontroll' WHERE id=$1", [appointmentId]);
    const cards = await chat();
    expect(cards.map(m => m.interaction?.status)).toEqual(['pending', 'withdrawn', 'withdrawn']);
    expect(cards[0].interaction?.action).toBe('decide');
    await expect(decideAppointmentOffer({ appointmentId, patientId, offerId, channel: 'chat', decision: 'approve' }))
      .rejects.toMatchObject({ code: 'STALE_OFFER' });
  });

  it('egy nyitott ajánlatot nem lehet kész foglalásként áthelyezni vagy újra felkínálni az elutasított sávját', async () => {
    const { appointmentId, offerId, slotId } = await pending();
    const pool = getDbPool();
    const move = await moveAppointment(await authedRequest('http://test.local/api/appointments/' + appointmentId, {
      user, method: 'PUT', body: { startTime: new Date(Date.now() + 10 * 86400000) },
    }), { params: { id: appointmentId } });
    expect(move.status).toBe(409);
    await pool.query(
      'UPDATE appointments SET alternative_time_slot_ids=alternative_time_slot_ids || $2::jsonb WHERE id=$1',
      [appointmentId, JSON.stringify([slotId.toUpperCase()])],
    );
    const reject = (id: string) => decideAppointmentOffer({ appointmentId, patientId, offerId: id, channel: 'chat', decision: 'reject' });
    expect((await reject(offerId)).hasMoreAlternatives).toBe(true);
    const [next] = await chat();
    expect((await reject(next.interaction!.offerId!)).hasMoreAlternatives).toBe(false);
    expect((await chat()).filter(m => m.interaction?.kind === 'offer')).toHaveLength(2);
  });

  it('epizódonként egy OHIP-teendő, egy ismételt jelzés és egy teljesítési visszaigazolás marad', async () => {
    const pool = getDbPool();
    const { id } = await createTestEpisode(undefined, patientId);
    const state = { episodeId: id, timepoint: 'T0' as const };
    await Promise.all([publishReminderCard(pool, patientId, state), publishReminderCard(pool, patientId, state)]);
    const visible = await chat();
    expect(visible).toHaveLength(1);
    expect(visible[0].interaction).toMatchObject({ action: 'questionnaire', href: expect.stringContaining(id) });
    await Promise.all([recordRepeatReminder(pool, patientId, state), recordRepeatReminder(pool, patientId, state)]);
    await Promise.all([completeReminderCard(pool, patientId, state, true), completeReminderCard(pool, patientId, state, true)]);
    const history = await chat();
    expect(history).toHaveLength(3);
    expect(history[2].interaction).toMatchObject({ kind: 'ohip', status: 'completed' });
    expect(history[2].interaction).not.toHaveProperty('href');
    expect(history[0].senderType).toBe('patient');
  });

  it('új adatpótlási kérésnél a korábbi teljesítés megmarad', async () => {
    const pool = getDbPool();
    await publishReminderCard(pool, patientId, 'self_fill');
    await completeReminderCard(pool, patientId, 'self_fill', false);
    await publishReminderCard(pool, patientId, 'self_fill');
    expect((await chat()).map(m => m.interaction?.status)).toEqual(['pending', 'completed']);
  });

  it('csak a kifejezetten megosztott összefoglalót továbbítja, a belső naplót nem', async () => {
    const url = 'http://test.local/api/communication-logs';
    const write = async (patientSummary?: string) => saveLog(await authedRequest(url, {
      user, method: 'POST', body: { patientId, patientSummary, communicationType: 'phone',
        direction: 'doctor_to_patient', content: 'belső feljegyzés', subject: 'belső tárgy' },
    }));
    expect((await write()).status).toBe(200);
    expect(await chat()).toEqual([]);
    expect((await write('Kérjük, hívjon vissza.')).status).toBe(200);
    const history = await chat();
    expect(history).toHaveLength(1);
    expect(history[0].interaction).toMatchObject({ kind: 'summary', description: 'Kérjük, hívjon vissza.' });
    expect(JSON.stringify(history)).not.toContain('belső');
    expect((await readLogs(new NextRequest(url + '?patientId=' + patientId))).status).toBe(401);
  });

  it('a dokumentumkérést a megfelelő feltöltés zárja le, az önálló feltöltés külön üzenet', async () => {
    const res = await requestDocument(await authedRequest('http://test.local/api/document-request-send', {
      user, method: 'POST', body: { patientId, mode: 'patient', documentTag: 'op' },
    }));
    expect(res.status).toBe(200);
    const { patientMessage } = await res.json();
    const upload = (fromChat: boolean) => {
      const body = new FormData();
      body.append('file', new Blob(['test'], { type: 'application/pdf' }), 'test.pdf');
      if (fromChat) {
        body.append('sourceMessageId', patientMessage.id);
        body.append('fromChat', 'true');
      }
      return uploadDocument(new NextRequest('http://test.local/api/patient-portal/documents', { method: 'POST', body }));
    };
    expect((await upload(true)).status).toBe(200);
    expect(await chat()).toMatchObject([{ id: patientMessage.id, interaction: { kind: 'document', status: 'completed' } }]);
    expect((await upload(false)).status).toBe(200);
    const history = await chat();
    expect(history).toHaveLength(2);
    expect(history[0].interaction?.action).toBe('documents');
  });
});
