import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { POST as portalBooking } from '@/app/api/patient-portal/appointments/route';
import { GET as sendReminders } from '@/app/api/push/reminders/route';
import { getPatientPortalSessionInfo } from '@/lib/patient-portal-server';
import { getDbPool } from '@/lib/db';
import { sendAppointmentReminderEmail } from '@/lib/email';
import { createAppointment } from '@/lib/appointment-service';
import { decideAppointmentOffer } from '@/lib/appointment-offer-decision';
import { cleanupCreated, createTestAppointment, createTestPatient, createTestSlot, createTestUser } from './helpers/factories';

vi.mock('@/lib/patient-portal-server', () => ({ getPatientPortalSessionInfo: vi.fn() }));
vi.mock('@/lib/email', () => ({
  sendEmail: vi.fn(),
  sendAppointmentReminderEmail: vi.fn(),
  sendAppointmentBookingNotification: vi.fn(),
  sendAppointmentBookingNotificationToPatient: vi.fn(),
  sendAppointmentBookingNotificationToAdmins: vi.fn(),
}));
vi.mock('@/lib/push-notifications', () => ({ sendPushNotification: vi.fn() }));
vi.mock('@/lib/calendar', () => ({ generateIcsFile: vi.fn(async () => Buffer.from('ics')) }));
vi.mock('@/lib/google-calendar', () => ({ createGoogleCalendarEvent: vi.fn(), deleteGoogleCalendarEvent: vi.fn() }));
vi.mock('@/lib/appointment-offer-notifications', () => ({ notifyOfferDecision: vi.fn().mockResolvedValue(undefined) }));

let patientId: string;
let user: Awaited<ReturnType<typeof createTestUser>>;
const day = 24 * 60 * 60 * 1000;

beforeEach(async () => {
  user = await createTestUser(undefined, { role: 'admin' });
  patientId = (await createTestPatient()).id;
  vi.mocked(getPatientPortalSessionInfo).mockResolvedValue({ patientId });
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  const pool = getDbPool();
  await pool.query('DELETE FROM appointment_status_events WHERE appointment_id IN (SELECT id FROM appointments WHERE patient_id=$1)', [patientId]);
  await pool.query('DELETE FROM appointments WHERE patient_id=$1', [patientId]);
  await cleanupCreated();
});

async function history() {
  const { rows } = await getDbPool().query(
    'SELECT sender_type, interaction FROM messages WHERE patient_id=$1 AND interaction IS NOT NULL ORDER BY created_at',
    [patientId],
  );
  return rows.map(({ sender_type, interaction }) => ({ sender: sender_type, ...interaction }));
}

function submit(body: Record<string, string>) {
  return portalBooking(new NextRequest('http://test.local/api/patient-portal/appointments', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }));
}

async function pending() {
  const slot = await createTestSlot(undefined, user.id, {
    startTime: new Date(Date.now() + day + 30 * 60 * 1000), state: 'booked', status: 'booked',
  });
  const { id } = await createTestAppointment(undefined, { patientId, timeSlotId: slot.id });
  const { rows } = await getDbPool().query(
    `UPDATE appointments SET approval_status='pending',approval_token=repeat('a',64),dentist_email=$2
     WHERE id=$1 RETURNING offer_id`, [id, user.email],
  );
  return { appointmentId: id, offerId: rows[0].offer_id, slotId: slot.id };
}

describe('Időpont-interakciók a beteg és a rendelő beszélgetésében', () => {
  it('csak a páciens kérhet időpontot és a beutalás adatai nem kerülnek a chatbe', async () => {
    const body = { beutaloIndokolas: 'privát megjegyzés' };
    vi.mocked(getPatientPortalSessionInfo).mockResolvedValueOnce({ patientId, impersonatedBy: user.id });
    expect((await submit(body)).status).toBe(403);
    expect(await history()).toEqual([]);
    expect((await submit(body)).status).toBe(200);
    expect(await history()).toEqual([
      { sender: 'patient', kind: 'activity', title: 'Időpontkérés rögzítve', channel: 'portal' },
    ]);
  });

  it('a direkt foglalás után egyetlen emlékeztető készül, a függő ajánlatra egy sem', async () => {
    const slot = await createTestSlot(undefined, user.id, { slotPurpose: 'consult', startTime: new Date(Date.now() + day) });
    const booked = await submit({ timeSlotId: slot.id });
    expect(booked.status).toBe(200);
    const { appointment } = await booked.json();
    expect((await submit({ timeSlotId: slot.id })).ok).toBe(false);
    await pending();
    vi.stubEnv('APPOINTMENT_REMINDER_API_KEY', 'local-only');
    const remind = () => sendReminders(new NextRequest('http://test.local/api/push/reminders', {
      headers: { 'x-api-key': 'local-only' },
    }));
    const responses = await Promise.all([remind(), remind()]);
    expect(responses.map(r => r.status)).toEqual([200, 200]);
    expect(await history()).toMatchObject([
      { sender: 'patient', kind: 'appointment', title: 'Időpont lefoglalva', appointmentId: appointment.id },
      { sender: 'doctor', kind: 'offer', status: 'pending' },
      { sender: 'doctor', kind: 'appointment', title: 'Időpont-emlékeztető', appointmentId: appointment.id },
    ]);
    expect(vi.mocked(sendAppointmentReminderEmail).mock.calls.filter(args => args[5] === patientId)).toHaveLength(1);
  });

  it('másik beteg lemondása után új foglalást hoz létre, a régi vizit adatai nem kerülnek át', async () => {
    const previous = await createTestPatient();
    const slot = await createTestSlot(undefined, user.id, { slotPurpose: 'consult' });
    const oldBooking = await createTestAppointment(undefined, {
      patientId: previous.id, timeSlotId: slot.id, appointmentStatus: 'cancelled_by_doctor',
    });
    const pool = getDbPool();
    await pool.query("UPDATE appointments SET appointment_type='munkafazis',is_chain_reservation=true WHERE id=$1", [oldBooking.id]);
    const result = await submit({ timeSlotId: slot.id });
    expect(result.status).toBe(200);
    const { appointment } = await result.json();
    expect(appointment.id).not.toBe(oldBooking.id);
    const cards = await history();
    expect(cards).toMatchObject([{ kind: 'appointment', appointmentId: appointment.id }]);
    expect(cards[0]).not.toHaveProperty('appointmentType');
    expect((await pool.query('SELECT id FROM messages WHERE patient_id=$1', [previous.id])).rows).toEqual([]);
  });

  it('a rendelő foglalását és törlését is rögzíti, a régi kártya már nem aktív', async () => {
    const slot = await createTestSlot(undefined, user.id, { slotPurpose: 'consult' });
    const booking = await createAppointment(getDbPool(), {
      patientId, timeSlotId: slot.id, episodeId: null, appointmentType: 'elso_konzultacio',
      pool: 'consult', createdVia: 'worklist', requiresPrecommit: false,
    }, { email: user.email, userId: user.id, role: user.role });
    expect(booking).toMatchObject({ ok: true });
    await getDbPool().query('DELETE FROM appointments WHERE time_slot_id=$1', [slot.id]);
    const cards = await history();
    expect(cards).toMatchObject([
      { sender: 'doctor', title: 'Időpont lefoglalva', status: 'cancelled' },
      { sender: 'doctor', title: 'A rendelő lemondta az időpontot', status: 'cancelled' },
    ]);
    expect(cards[0]).not.toHaveProperty('action');
  });

  it('a sáv törlése pontosan egy lemondást hoz létre a chatben és a munkatársi értesítések között', async () => {
    const pool = getDbPool();
    const slot = await createTestSlot(undefined, user.id, { slotPurpose: 'consult' });
    const booked = await submit({ timeSlotId: slot.id });
    expect(booked.status).toBe(200);
    const { appointment } = await booked.json();
    await pool.query('DELETE FROM available_time_slots WHERE id=$1', [slot.id]);
    expect(await history()).toMatchObject([
      { sender: 'patient', title: 'Időpont lefoglalva', status: 'cancelled' },
      { sender: 'doctor', title: 'A rendelő lemondta az időpontot', status: 'cancelled' },
    ]);
    const staff = await pool.query(
      'SELECT event_type FROM staff_appointment_notifications WHERE appointment_id=$1 AND user_id=$2 ORDER BY created_at',
      [appointment.id, user.id],
    );
    expect(staff.rows.map(row => row.event_type)).toEqual(['booked', 'cancelled']);
    const queued = await pool.query(
      'SELECT 1 FROM chat_notification_outbox o JOIN messages m ON o.message_id=m.id WHERE m.patient_id=$1',
      [patientId],
    );
    expect(queued.rows).toHaveLength(0);
  });

  it('az elfogadott ajánlat módosítása és lemondása nem írja át a döntést, a törlés nem dupláz', async () => {
    const { offerId, appointmentId, slotId } = await pending();
    await decideAppointmentOffer({ channel: 'chat', patientId, appointmentId, offerId, decision: 'approve' });
    const pool = getDbPool();
    await pool.query("UPDATE available_time_slots SET start_time=start_time+interval '2 days' WHERE id=$1", [slotId]);
    await pool.query("UPDATE appointments SET appointment_status='cancelled_by_patient' WHERE id=$1", [appointmentId]);
    await pool.query('DELETE FROM appointments WHERE id=$1', [appointmentId]);
    expect(await history()).toMatchObject([
      { kind: 'offer', status: 'rescheduled' },
      { kind: 'activity', title: 'Időpont elfogadva', channel: 'chat' },
      { kind: 'appointment', title: 'Időpont módosítva', status: 'cancelled' },
      { sender: 'patient', kind: 'appointment', title: 'A páciens lemondta az időpontot' },
    ]);
    expect((await pool.query('SELECT status FROM appointment_offers WHERE id=$1', [offerId])).rows[0].status).toBe('approved');
  });

  it('az ismétlendő vizitről csak a betegnek szóló tájékoztatást írja ki', async () => {
    const slot = await createTestSlot(undefined, user.id, { startTime: new Date(Date.now() - day) });
    const visit = await createTestAppointment(undefined, { patientId, timeSlotId: slot.id, createdBy: 'patient-portal' });
    await getDbPool().query(
      `UPDATE appointments SET appointment_status='unsuccessful',attempt_failed_at=now(),
         attempt_failed_reason='belső megjegyzés',attempt_failed_by=$2 WHERE id=$1`,
      [visit.id, user.email],
    );
    const cards = await history();
    expect(cards).toMatchObject([{ sender: 'doctor', kind: 'appointment', title: 'Új időpont szükséges' }]);
    expect(JSON.stringify(cards)).not.toContain('belső megjegyzés');
  });

  it('a visszavont ajánlat, a belső import és a múltbeli foglalás nem küld lemondást', async () => {
    await pending();
    for (const days of [2, -2]) {
      const slot = await createTestSlot(undefined, user.id, { startTime: new Date(Date.now() + days * day) });
      await createTestAppointment(undefined, { patientId, timeSlotId: slot.id, createdBy: days < 0 ? 'patient-portal' : user.email });
    }
    await getDbPool().query('DELETE FROM appointments WHERE patient_id=$1', [patientId]);
    expect(await history()).toMatchObject([{ kind: 'offer', status: 'withdrawn' }]);
  });
});
