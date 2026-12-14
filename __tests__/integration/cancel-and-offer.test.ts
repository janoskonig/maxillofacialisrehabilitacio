/**
 * Lemondás + új e-mailes ajánlat — viselkedési integrációs tesztek (valódi DB).
 *
 * (a) POST /api/appointments/[id]/cancel-and-offer: a régi foglalás
 *     cancelled_by_doctor, a slotja szabad, a konvertált intent lejár; az új,
 *     pending ajánlat örökli az epizód/fázis kontextust és ÁTVESZI a
 *     munkafázis-kötést (EWP scheduled → az ajánlatra mutat), az új slot foglalt.
 * (b) POST /api/appointments/reject: a végleges elutasítás után a fázis
 *     visszanyílik (pending, link nélkül), a sor cancelled_by_patient, a
 *     slotok szabadok (state is) — az aktív-foglalás őrök nem blokkolnak.
 * (c) POST /api/appointments/approve: az elfogadott ajánlat approved,
 *     a fázis marad scheduled az ajánlatra kötve.
 * (d) DELETE /api/appointments/[id] (sima lemondás): a fázis-kötés innentől
 *     visszanyílik (korábban EWP_DANGLING_APPOINTMENT_LINK maradt).
 * (e) Egy lemondott / visszavont ajánlat tokenje nem fogad el.
 *
 * Route-handlereket hívunk, ezért a factory-k pool-lal futnak és afterEach-ben
 * takarítunk (docs/INTEGRATION_TESTS.md, 2. minta).
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { getDbPool } from '@/lib/db';
import { POST as cancelAndOffer } from '@/app/api/appointments/[id]/cancel-and-offer/route';
import { DELETE as deleteAppointment } from '@/app/api/appointments/[id]/route';
import { POST as rejectOffer, GET as previewRejection } from '@/app/api/appointments/reject/route';
import { POST as approveOffer, GET as previewApproval } from '@/app/api/appointments/approve/route';
import { decideAppointmentOffer } from '@/lib/appointment-offer-decision';
import { notifyOfferDecision } from '@/lib/appointment-offer-notifications';
import {
  cleanupCreated,
  createTestAppointment,
  createTestEpisode,
  createTestPatient,
  createTestSlot,
  createTestSlotIntent,
  createTestUser,
  createTestWorkPhase,
} from './helpers/factories';
import { authedRequest, type TestAuthUser } from './helpers/auth';

vi.mock('@/lib/appointment-offer-notifications', () => ({
  notifyOfferDecision: vi.fn().mockResolvedValue(undefined),
}));

const MS_PER_DAY = 24 * 60 * 60 * 1000;

const createdEpisodeIds: string[] = [];
const createdPatientIds: string[] = [];

afterEach(async () => {
  vi.clearAllMocks();
  const pool = getDbPool();
  if (createdPatientIds.length > 0) {
    // A route által beszúrt ajánlat-sorok (és a státusz-eseményeik) a
    // factory-track-en kívül születtek — a beteg mentén takarítunk.
    await pool.query(
      `DELETE FROM appointment_status_events WHERE appointment_id IN (SELECT id FROM appointments WHERE patient_id = ANY($1::uuid[]))`,
      [createdPatientIds]
    );
    await pool.query(`DELETE FROM appointments WHERE patient_id = ANY($1::uuid[])`, [createdPatientIds]);
    createdPatientIds.length = 0;
  }
  if (createdEpisodeIds.length > 0) {
    await pool.query(`DELETE FROM scheduling_events WHERE entity_id = ANY($1::uuid[])`, [createdEpisodeIds]);
    await pool.query(`DELETE FROM episode_work_phase_audit WHERE episode_id = ANY($1::uuid[])`, [createdEpisodeIds]);
    createdEpisodeIds.length = 0;
  }
  await cleanupCreated();
});

async function adminUser(): Promise<TestAuthUser> {
  const u = await createTestUser(undefined, { role: 'admin' });
  return { id: u.id, email: u.email, role: 'admin' };
}

/** Lefoglalt, munkafázishoz kötött foglalás pillanatképe (intenten át). */
async function bookedWorkPhaseAppointment(user: TestAuthUser) {
  const pool = getDbPool();
  const patient = await createTestPatient();
  createdPatientIds.push(patient.id);
  const episode = await createTestEpisode(undefined, patient.id);
  createdEpisodeIds.push(episode.id);
  const ewp = await createTestWorkPhase(undefined, episode.id, {
    workPhaseCode: 'lenyomat',
    seq: 0,
    status: 'scheduled',
  });
  const slotA = await createTestSlot(undefined, user.id, {
    startTime: new Date(Date.now() + 7 * MS_PER_DAY),
    state: 'booked',
    status: 'booked',
  });
  const intent = await createTestSlotIntent(undefined, episode.id, {
    stepCode: 'lenyomat',
    stepSeq: 0,
    state: 'converted',
    workPhaseId: ewp.id,
  });
  const appointment = await createTestAppointment(undefined, {
    patientId: patient.id,
    timeSlotId: slotA.id,
    episodeId: episode.id,
    workPhaseId: ewp.id,
    slotIntentId: intent.id,
    stepCode: 'lenyomat',
    stepSeq: 0,
    startTime: new Date(Date.now() + 7 * MS_PER_DAY),
  });
  await pool.query(`UPDATE episode_work_phases SET appointment_id = $1 WHERE id = $2`, [
    appointment.id,
    ewp.id,
  ]);
  const slotB = await createTestSlot(undefined, user.id, {
    startTime: new Date(Date.now() + 10 * MS_PER_DAY),
  });
  const slotC = await createTestSlot(undefined, user.id, {
    startTime: new Date(Date.now() + 12 * MS_PER_DAY),
  });
  return { patient, episode, ewp, slotA, slotB, slotC, intent, appointment };
}

async function runCancelAndOffer(
  user: TestAuthUser,
  appointmentId: string,
  body: Record<string, unknown>
) {
  const req = await authedRequest(
    `http://test.local/api/appointments/${appointmentId}/cancel-and-offer`,
    { user, method: 'POST', body }
  );
  return cancelAndOffer(req, { params: { id: appointmentId } });
}

async function offerKeys(appointmentId: string) {
  const { rows } = await getDbPool().query<{ token: string; offerId: string }>(
    'SELECT approval_token AS token, offer_id AS "offerId" FROM appointments WHERE id = $1',
    [appointmentId],
  );
  expect(rows[0].token).toHaveLength(64);
  expect(rows[0].offerId).toHaveLength(36);
  return rows[0];
}

function confirmOffer(decision: 'approve' | 'reject', keys: { token: string; offerId: string }) {
  const route = decision === 'approve' ? approveOffer : rejectOffer;
  return route(new NextRequest(`http://test.local/api/appointments/${decision}`, {
    method: 'POST',
    body: new URLSearchParams(keys),
  }));
}

describe('cancel-and-offer — lemondás + jóváhagyásra váró ajánlat', () => {
  it('(a) a régi sor lemondva, az ajánlat örökli a kontextust és átveszi a fázis-kötést', async () => {
    const pool = getDbPool();
    const user = await adminUser();
    const { episode, ewp, slotA, slotB, slotC, intent, appointment } = await bookedWorkPhaseAppointment(user);

    const res = await runCancelAndOffer(user, appointment.id, {
      timeSlotId: slotB.id,
      alternativeTimeSlotIds: [slotC.id],
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.cancelledAppointmentId).toBe(appointment.id);
    const appointmentId: string = body.offer.id;

    // Régi sor: kanonikus lemondás
    const old = await pool.query(
      `SELECT appointment_status, slot_intent_id, approval_token FROM appointments WHERE id = $1`,
      [appointment.id]
    );
    expect(old.rows[0].appointment_status).toBe('cancelled_by_doctor');
    expect(old.rows[0].slot_intent_id).toBeNull();
    const slotAfter = await pool.query(`SELECT state, status FROM available_time_slots WHERE id = $1`, [slotA.id]);
    expect(slotAfter.rows[0]).toEqual({ state: 'free', status: 'available' });
    const intentAfter = await pool.query(`SELECT state FROM slot_intents WHERE id = $1`, [intent.id]);
    expect(intentAfter.rows[0].state).toBe('expired');
    const events = await pool.query(
      `SELECT new_status FROM appointment_status_events WHERE appointment_id = $1`,
      [appointment.id]
    );
    expect(events.rows.map((r) => r.new_status)).toContain('cancelled_by_doctor');

    // Új ajánlat: pending, örökölt kontextus, foglalt slot
    const offer = await pool.query(
      `SELECT approval_status, approval_token, appointment_status, episode_id, work_phase_id, step_code, step_seq,
              pool, attempt_number, time_slot_id, alternative_time_slot_ids
         FROM appointments WHERE id = $1`,
      [appointmentId]
    );
    expect(offer.rows[0].approval_status).toBe('pending');
    expect(offer.rows[0].approval_token).toHaveLength(64);
    expect(offer.rows[0].appointment_status).toBeNull();
    expect(offer.rows[0].episode_id).toBe(episode.id);
    expect(offer.rows[0].work_phase_id).toBe(ewp.id);
    expect(offer.rows[0].step_code).toBe('lenyomat');
    expect(offer.rows[0].step_seq).toBe(0);
    expect(offer.rows[0].attempt_number).toBe(1);
    expect(offer.rows[0].time_slot_id).toBe(slotB.id);
    expect(offer.rows[0].alternative_time_slot_ids).toEqual([slotC.id]);
    const slotB2 = await pool.query(`SELECT state, status FROM available_time_slots WHERE id = $1`, [slotB.id]);
    expect(slotB2.rows[0]).toEqual({ state: 'booked', status: 'booked' });

    // Fázis: az ajánlatra mutat, scheduled; audit-nyom mindkét lépésről
    const ewpAfter = await pool.query(`SELECT status, appointment_id FROM episode_work_phases WHERE id = $1`, [ewp.id]);
    expect(ewpAfter.rows[0]).toEqual({ status: 'scheduled', appointment_id: appointmentId });
    // Egy tranzakcióban azonos a created_at, ezért halmazként nézzük.
    const audit = await pool.query(
      `SELECT old_status, new_status FROM episode_work_phase_audit WHERE episode_work_phase_id = $1`,
      [ewp.id]
    );
    expect(audit.rows.map((r) => `${r.old_status}->${r.new_status}`).sort()).toEqual(
      ['pending->scheduled', 'scheduled->pending'].sort()
    );

    // REPROJECT_INTENTS az epizódra
    const ev = await pool.query(
      `SELECT 1 FROM scheduling_events WHERE entity_id = $1 AND event_type = 'REPROJECT_INTENTS'`,
      [episode.id]
    );
    expect(ev.rows.length).toBeGreaterThan(0);
  });

  it('(b) végleges elutasítás: a fázis visszanyílik, a sor cancelled_by_patient, a slotok szabadok', async () => {
    const pool = getDbPool();
    const user = await adminUser();
    const { patient, episode, ewp, slotB, appointment } = await bookedWorkPhaseAppointment(user);

    const res = await runCancelAndOffer(user, appointment.id, { timeSlotId: slotB.id });
    expect(res.status).toBe(201);
    const appointmentId: string = (await res.json()).offer.id;
    const rejectRes = await confirmOffer('reject', await offerKeys(appointmentId));
    expect(rejectRes.status).toBe(200);
    expect(await rejectRes.text()).toContain('Időpont elvetve');

    const offer = await pool.query(
      `SELECT approval_status, appointment_status FROM appointments WHERE id = $1`,
      [appointmentId]
    );
    expect(offer.rows[0]).toEqual({ approval_status: 'rejected', appointment_status: 'cancelled_by_patient' });
    const ewpAfter = await pool.query(`SELECT status, appointment_id FROM episode_work_phases WHERE id = $1`, [ewp.id]);
    expect(ewpAfter.rows[0]).toEqual({ status: 'pending', appointment_id: null });
    const slotB2 = await pool.query(`SELECT state, status FROM available_time_slots WHERE id = $1`, [slotB.id]);
    expect(slotB2.rows[0]).toEqual({ state: 'free', status: 'available' });

    // Az elutasított sor nem „aktív": ugyanarra a fázisra új sor beszúrható
    // (idx_appointments_unique_work_phase_active nem blokkol).
    const slotD = await createTestSlot(undefined, user.id, { startTime: new Date(Date.now() + 14 * MS_PER_DAY) });
    await expect(
      createTestAppointment(undefined, {
        patientId: patient.id,
        timeSlotId: slotD.id,
        episodeId: episode.id,
        workPhaseId: ewp.id,
        stepCode: 'lenyomat',
        stepSeq: 0,
      })
    ).resolves.toBeTruthy();
  });

  it('(b2) alternatívával: első elvetés → a következő slot, a fázis-kötés megmarad', async () => {
    const pool = getDbPool();
    const user = await adminUser();
    const { patient, ewp, slotA, slotB, slotC, appointment } = await bookedWorkPhaseAppointment(user);

    const res = await runCancelAndOffer(user, appointment.id, {
      timeSlotId: slotB.id,
      alternativeTimeSlotIds: [slotC.id],
    });
    const { offer: replacement } = await res.json();
    const appointmentId: string = replacement.id;
    const oldKeys = await offerKeys(appointmentId);
    expect(replacement.offerId).toBe(oldKeys.offerId);
    const first = await confirmOffer('reject', oldKeys);
    expect(await first.text()).toContain('Alternatív időpont');

    const offer = await pool.query(
      `SELECT approval_status, appointment_status, time_slot_id, current_alternative_index FROM appointments WHERE id = $1`,
      [appointmentId]
    );
    expect(offer.rows[0]).toMatchObject({ approval_status: 'pending', appointment_status: null, time_slot_id: slotC.id, current_alternative_index: 0 });
    const slots = await pool.query(
      `SELECT id, state, status FROM available_time_slots WHERE id = ANY($1::uuid[]) ORDER BY start_time`,
      [[slotB.id, slotC.id]]
    );
    expect(slots.rows.find((r) => r.id === slotB.id)).toMatchObject({ state: 'free', status: 'available' });
    expect(slots.rows.find((r) => r.id === slotC.id)).toMatchObject({ state: 'booked', status: 'booked' });
    const ewpAfter = await pool.query(`SELECT status, appointment_id FROM episode_work_phases WHERE id = $1`, [ewp.id]);
    expect(ewpAfter.rows[0]).toEqual({ status: 'scheduled', appointment_id: appointmentId });

    // A régi levél, a megnyitott űrlap és a régi chatkártya sem szólhat az új időpontról.
    const newKeys = await offerKeys(appointmentId);
    expect(newKeys.token).not.toBe(oldKeys.token);
    expect(newKeys.offerId).not.toBe(oldKeys.offerId);
    const oldPreview = await previewApproval(new NextRequest(`http://test.local/api/appointments/approve?token=${oldKeys.token}`));
    expect(oldPreview.status).toBe(404);
    expect((await confirmOffer('approve', oldKeys)).status).toBe(409);
    expect((await confirmOffer('approve', { ...newKeys, token: oldKeys.token })).status).toBe(409);
    await expect(decideAppointmentOffer({
      channel: 'chat', decision: 'approve', appointmentId,
      patientId: patient.id,
      offerId: oldKeys.offerId,
    })).rejects.toMatchObject({ status: 409, code: 'STALE_OFFER' });
    expect(await offerKeys(appointmentId)).toEqual(newKeys);

    // Az új e-mailes megerősítés a kiválasztott alternatívát foglalva hagyja.
    const approveRes = await confirmOffer('approve', newKeys);
    expect(approveRes.status).toBe(200);
    const afterApprove = await pool.query(`SELECT state, status FROM available_time_slots WHERE id = $1`, [slotC.id]);
    expect(afterApprove.rows[0]).toEqual({ state: 'booked', status: 'booked' });
    const approved = await pool.query(`SELECT approval_status, time_slot_id FROM appointments WHERE id = $1`, [appointmentId]);
    expect(approved.rows[0]).toEqual({ approval_status: 'approved', time_slot_id: slotC.id });
    const history = await pool.query(
      'SELECT id, time_slot_id, status, decision_channel FROM appointment_offers WHERE appointment_id = $1 ORDER BY created_at',
      [appointmentId],
    );
    expect(history.rows).toEqual([
      { id: oldKeys.offerId, time_slot_id: slotB.id, status: 'rejected', decision_channel: 'email' },
      { id: newKeys.offerId, time_slot_id: slotC.id, status: 'approved', decision_channel: 'email' },
    ]);
    const previousStart = await pool.query(
      'SELECT previous_start_time FROM appointments WHERE id=$1', [appointmentId],
    );
    const original = await pool.query('SELECT start_time FROM available_time_slots WHERE id=$1', [slotA.id]);
    expect(previousStart.rows[0].previous_start_time).toEqual(original.rows[0].start_time);
    const staff = await pool.query(
      'SELECT event_type FROM staff_appointment_notifications WHERE appointment_id=$1 AND user_id=$2',
      [appointmentId, user.id],
    );
    expect(staff.rows).toEqual([{ event_type: 'booked' }]);
    expect(notifyOfferDecision).toHaveBeenCalledTimes(2);
  });

  it('egyidejű, ellentétes e-mailes és chatdöntésből csak az egyik érvényesül', async () => {
    const user = await adminUser();
    const { patient, appointment, slotB } = await bookedWorkPhaseAppointment(user);
    const offer = await runCancelAndOffer(user, appointment.id, { timeSlotId: slotB.id });
    const appointmentId = (await offer.json()).offer.id;
    const keys = await offerKeys(appointmentId);
    const [chat, email] = await Promise.allSettled([
      decideAppointmentOffer({ channel: 'chat', decision: 'reject', patientId: patient.id, appointmentId, offerId: keys.offerId }),
      decideAppointmentOffer({ channel: 'email', decision: 'approve', ...keys }),
    ]);
    expect([chat.status, email.status].sort()).toEqual(['fulfilled', 'rejected']);
    const lost = [chat, email].find(result => result.status === 'rejected');
    expect(lost).toMatchObject({ reason: { status: 409, code: 'STALE_OFFER' } });
    const record = await getDbPool().query(
      `SELECT o.status, o.decision_channel, a.approval_status, s.state
         FROM appointment_offers o JOIN appointments a ON o.appointment_id = a.id
         JOIN available_time_slots s ON s.id = a.time_slot_id WHERE o.id = $1`,
      [keys.offerId],
    );
    expect(record.rows[0]).toEqual(chat.status === 'fulfilled'
      ? { status: 'rejected', decision_channel: 'chat', approval_status: 'rejected', state: 'free' }
      : { status: 'approved', decision_channel: 'email', approval_status: 'approved', state: 'booked' });
    expect(notifyOfferDecision).toHaveBeenCalledTimes(1);
  });

  it('csak a saját páciens dönthet, azonos döntés ismétlése nem küld új értesítést', async () => {
    const user = await adminUser();
    const { patient, appointment, slotB } = await bookedWorkPhaseAppointment(user);
    const other = await createTestPatient();
    createdPatientIds.push(other.id);
    const res = await runCancelAndOffer(user, appointment.id, { timeSlotId: slotB.id });
    const appointmentId = (await res.json()).offer.id;
    const { offerId } = await offerKeys(appointmentId);
    const request = { channel: 'chat', decision: 'approve', appointmentId, offerId, patientId: patient.id } as const;
    await expect(decideAppointmentOffer({ ...request, patientId: other.id }))
      .rejects.toMatchObject({ status: 404, code: 'OFFER_NOT_FOUND' });
    const results = await Promise.all([decideAppointmentOffer(request), decideAppointmentOffer(request)]);
    expect(results[0]).toMatchObject({ success: true });
    expect(results[1]).toEqual(results[0]);
    expect(notifyOfferDecision).toHaveBeenCalledTimes(1);
    const history = await getDbPool().query('SELECT status, decision_channel FROM appointment_offers WHERE id = $1', [offerId]);
    expect(history.rows).toEqual([{ status: 'approved', decision_channel: 'chat' }]);
  });

  it('a slot helyben történő átírásával a régi ajánlat megszűnik, lejárt időpont nem fogadható el', async () => {
    const pool = getDbPool();
    const user = await adminUser();
    const { patient, appointment, slotB } = await bookedWorkPhaseAppointment(user);
    const res = await runCancelAndOffer(user, appointment.id, { timeSlotId: slotB.id });
    const appointmentId = (await res.json()).offer.id;
    const previous = await offerKeys(appointmentId);
    await pool.query("UPDATE available_time_slots SET start_time = NOW() - interval '1 minute' WHERE id = $1", [slotB.id]);
    const current = await pool.query('SELECT offer_id, approval_token FROM appointments WHERE id = $1', [appointmentId]);
    expect(current.rows[0].approval_token).toBeNull();
    expect(current.rows[0].offer_id).not.toBe(previous.offerId);
    expect((await confirmOffer('approve', previous)).status).toBe(409);
    await expect(decideAppointmentOffer({
      patientId: patient.id, channel: 'chat', decision: 'approve', appointmentId, offerId: current.rows[0].offer_id,
    })).rejects.toMatchObject({ status: 409, code: 'OFFER_EXPIRED' });
    expect(notifyOfferDecision).not.toHaveBeenCalled();
  });

  it.each(['reject', 'approve', 'replace', 'delete'] as const)(
    '%s közben érintetlen marad a másik páciens által lefoglalt alternatíva',
    async (action) => {
      const pool = getDbPool();
      const user = await adminUser();
      const { patient, slotB, slotC, appointment } = await bookedWorkPhaseAppointment(user);
      const next = await createTestSlot(undefined, user.id, { startTime: new Date(Date.now() + 14 * MS_PER_DAY) });
      const offer = await runCancelAndOffer(user, appointment.id, {
        timeSlotId: slotB.id, alternativeTimeSlotIds: [slotC.id, next.id],
      });
      const appointmentId = (await offer.json()).offer.id;
      const { offerId } = await offerKeys(appointmentId);
      const other = await createTestPatient();
      createdPatientIds.push(other.id);
      await pool.query("UPDATE available_time_slots SET status = 'booked', state = 'booked' WHERE id = $1", [slotC.id]);
      await createTestAppointment(undefined, { patientId: other.id, timeSlotId: slotC.id });

      if (action === 'replace') {
        expect((await runCancelAndOffer(user, appointmentId, { timeSlotId: next.id })).status).toBe(201);
      } else if (action === 'delete') {
        const req = await authedRequest(`http://test.local/api/appointments/${appointmentId}`, { user, method: 'DELETE' });
        expect((await deleteAppointment(req, { params: { id: appointmentId } })).status).toBe(200);
      } else {
        await decideAppointmentOffer({ channel: 'portal', decision: action, patientId: patient.id, appointmentId, offerId });
        const after = await pool.query('SELECT time_slot_id FROM appointments WHERE id = $1', [appointmentId]);
        expect(after.rows[0].time_slot_id).toBe(action === 'reject' ? next.id : slotB.id);
      }

      const protectedSlot = await pool.query(
        `SELECT s.status, s.state, a.patient_id FROM available_time_slots s
          JOIN appointments a ON a.time_slot_id = s.id WHERE s.id = $1`,
        [slotC.id],
      );
      expect(protectedSlot.rows[0]).toEqual({ status: 'booked', state: 'booked', patient_id: other.id });
    },
  );

  it('(c) elfogadás: az ajánlat approved, a fázis scheduled marad az ajánlaton', async () => {
    const pool = getDbPool();
    const user = await adminUser();
    const { ewp, slotB, appointment } = await bookedWorkPhaseAppointment(user);

    const res = await runCancelAndOffer(user, appointment.id, { timeSlotId: slotB.id });
    const appointmentId: string = (await res.json()).offer.id;
    const keys = await offerKeys(appointmentId);
    for (const [action, preview] of [['approve', previewApproval], ['reject', previewRejection]] as const) {
      const get = await preview(new NextRequest(`http://test.local/api/appointments/${action}?token=${keys.token}`));
      expect(get.status).toBe(200);
      expect(await get.text()).toContain(keys.offerId);
      expect(await offerKeys(appointmentId)).toEqual(keys);
    }
    expect(notifyOfferDecision).not.toHaveBeenCalled();
    const approveRes = await confirmOffer('approve', keys);
    expect(approveRes.status).toBe(200);
    expect(await approveRes.text()).toContain('Időpont elfogadva');

    const offer = await pool.query(`SELECT approval_status, appointment_status, approved_at FROM appointments WHERE id = $1`, [appointmentId]);
    expect(offer.rows[0].approval_status).toBe('approved');
    expect(offer.rows[0].appointment_status).toBeNull();
    expect(offer.rows[0].approved_at).not.toBeNull();
    const ewpAfter = await pool.query(`SELECT status, appointment_id FROM episode_work_phases WHERE id = $1`, [ewp.id]);
    expect(ewpAfter.rows[0]).toEqual({ status: 'scheduled', appointment_id: appointmentId });
  });

  it('(d) sima lemondás (DELETE): a fázis visszanyílik, nem marad dangling link', async () => {
    const pool = getDbPool();
    const user = await adminUser();
    const { ewp, slotA, appointment } = await bookedWorkPhaseAppointment(user);

    const req = await authedRequest(`http://test.local/api/appointments/${appointment.id}`, { user, method: 'DELETE' });
    const res = await deleteAppointment(req, { params: { id: appointment.id } });
    expect(res.status).toBe(200);

    const gone = await pool.query(`SELECT 1 FROM appointments WHERE id = $1`, [appointment.id]);
    expect(gone.rows).toHaveLength(0);
    const ewpAfter = await pool.query(`SELECT status, appointment_id FROM episode_work_phases WHERE id = $1`, [ewp.id]);
    expect(ewpAfter.rows[0]).toEqual({ status: 'pending', appointment_id: null });
    const slotAfter = await pool.query(`SELECT state, status FROM available_time_slots WHERE id = $1`, [slotA.id]);
    expect(slotAfter.rows[0]).toEqual({ state: 'free', status: 'available' });
  });

  it('(e) guard-ok: lemondott sorra 409, e-mail nélküli betegre 400; a visszavont ajánlat tokenje nem fogad el', async () => {
    const pool = getDbPool();
    const user = await adminUser();
    const { patient, slotB, slotC, appointment } = await bookedWorkPhaseAppointment(user);

    // első kör: ajánlat B-re
    const res1 = await runCancelAndOffer(user, appointment.id, { timeSlotId: slotB.id });
    expect(res1.status).toBe(201);
    const offer1: string = (await res1.json()).offer.id;
    const token1: string = (await pool.query(`SELECT approval_token FROM appointments WHERE id = $1`, [offer1])).rows[0].approval_token;

    // a már lemondott eredeti sorra újra: 409
    const again = await runCancelAndOffer(user, appointment.id, { timeSlotId: slotC.id });
    expect(again.status).toBe(409);
    expect((await again.json()).code).toBe('APPOINTMENT_NOT_OPEN');

    // az ajánlatot magát is le lehet mondani új ajánlattal (B → C): a régi token elhal
    const res2 = await runCancelAndOffer(user, offer1, { timeSlotId: slotC.id });
    expect(res2.status).toBe(201);
    const withdrawn = await pool.query(`SELECT approval_status, appointment_status, approval_token FROM appointments WHERE id = $1`, [offer1]);
    expect(withdrawn.rows[0]).toEqual({ approval_status: 'pending', appointment_status: 'cancelled_by_doctor', approval_token: null });
    const stale = await previewApproval(new NextRequest(`http://test.local/api/appointments/approve?token=${token1}`), { params: {} });
    expect(stale.status).toBe(404);

    // e-mail nélküli beteg: 400, semmi nem változik
    const offer2: string = (await res2.json()).offer.id;
    await pool.query(`UPDATE patients SET email = NULL WHERE id = $1`, [patient.id]);
    const slotE = await createTestSlot(undefined, user.id, { startTime: new Date(Date.now() + 20 * MS_PER_DAY) });
    const noMail = await runCancelAndOffer(user, offer2, { timeSlotId: slotE.id });
    expect(noMail.status).toBe(400);
    expect((await noMail.json()).code).toBe('PATIENT_EMAIL_REQUIRED');
    const untouched = await pool.query(`SELECT appointment_status FROM appointments WHERE id = $1`, [offer2]);
    expect(untouched.rows[0].appointment_status).toBeNull();
  });
});
