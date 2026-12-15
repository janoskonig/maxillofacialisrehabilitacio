import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { trackNotification } from '@/lib/appointment-notifications';
import { canCancelAppointment, canDownloadCalendar, canMoveAppointment } from '@/lib/appointment-actions';

const mocks = vi.hoisted(() => ({
  pool: vi.fn(), query: vi.fn(), connect: vi.fn(), release: vi.fn(),
  dentist: vi.fn(), patient: vi.fn(), google: vi.fn(), offer: vi.fn(), create: vi.fn(),
}));
vi.mock('@/lib/db', () => ({ getDbPool: () => ({ query: mocks.pool, connect: mocks.connect }) }));
vi.mock('@/lib/api/route-handler', () => {
  const withUser = (handler: Function) => (req: NextRequest) =>
    handler(req, { auth: { userId: 'staff', role: 'admin', email: 'admin@example.test' }, params: { id: 'visit' } });
  return { authedHandler: withUser, roleHandler: (_roles: string[], handler: Function) => withUser(handler) };
});
vi.mock('@/lib/email', () => ({
  sendAppointmentCancellationNotification: mocks.dentist,
  sendAppointmentCancellationNotificationToPatient: mocks.patient,
  sendAppointmentModificationNotification: mocks.dentist,
  sendAppointmentModificationNotificationToPatient: mocks.patient,
  sendConditionalAppointmentRequestToPatient: mocks.offer,
  sendConditionalAppointmentNotificationToAdmin: vi.fn(),
}));
vi.mock('@/lib/appointment-slot-release', () => ({ purgeCancelledAppointmentsOnSlot: vi.fn() }));
vi.mock('@/lib/appointment-calendar-release', () => ({ releaseGoogleCalendarEventForCancelledSlot: vi.fn() }));
vi.mock('@/lib/google-calendar', () => ({ createGoogleCalendarEvent: mocks.google, deleteGoogleCalendarEvent: vi.fn() }));
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/activity', () => ({ logActivity: vi.fn() }));
vi.mock('@/lib/appointment-service', () => ({ createAppointment: mocks.create }));
vi.mock('@/lib/recompute-kezeleoorvos', () => ({}));
vi.mock('@/lib/visit-appointment-sync', () => ({}));
vi.mock('@/lib/slot-intent-projector', () => ({}));
vi.mock('@/lib/scheduling-events', () => ({ emitSchedulingEvent: vi.fn() }));
vi.mock('@/lib/recall-task-lifecycle', () => ({ syncRecallTaskForAppointmentStatus: vi.fn() }));
vi.mock('@/lib/episode-work-phase-revert-lookup', () => ({}));
vi.mock('@/lib/stage-suggestion-service', () => ({}));
vi.mock('@/lib/recall-tasks', () => ({}));
vi.mock('@/lib/appointment-stage-transition', () => ({ parseAppointmentClinicalEvent: () => null }));

import { PUT as move, DELETE as cancel } from '@/app/api/appointments/[id]/route';
import { GET as download } from '@/app/api/appointments/[id]/calendar.ics/route';
import { PATCH as status } from '@/app/api/appointments/[id]/status/route';
import { GET as list, POST as book } from '@/app/api/appointments/route';
import { POST as retry } from '@/app/api/appointments/notifications/retry/route';
import { POST as offer } from '@/app/api/appointments/pending/route';

const retryId = '8d8dd49f-358b-4fea-9103-8db80874af95';
const oldTime = '2099-01-21T09:00:00Z';
const newTime = '2099-01-28T09:00:00Z';
const visit = {
  id: 'visit', email: 'patient@example.test', patient_id: 'p', patient_email: 'patient@example.test', patient_name: 'SyntheticPatient', patient_taj: '000000000',
  time_slot_id: 's1', old_time_slot_id: 's1', start_time: oldTime, old_start_time: oldTime, duration_minutes: 60,
  time_slot_user_id: 'u1', time_slot_user_email: 'dentist@example.test', dentist_email: 'dentist@example.test',
  approval_status: null, appointment_status: null, old_room: '32', old_location: 'Old address',
};
function request(method = 'GET', body?: Record<string, unknown>, query = '') {
  return new NextRequest('http://localhost/api/appointments' + query, {
    method, ...(body ? { body: JSON.stringify(body) } : {}),
  });
}
beforeEach(() => {
  vi.resetAllMocks();
  mocks.connect.mockResolvedValue({ query: mocks.query, release: mocks.release });
  mocks.pool.mockResolvedValue({ rows: [visit] });
  mocks.query.mockImplementation(async (sql: string) => ({
    rows: [sql.includes('INSERT INTO appointment_notification_retries') ? { id: retryId } : visit],
    rowCount: 1,
  }));
});

describe('Scheduling actions and notifications', () => {
  it.each([
    { appointment_status: 'completed' }, { appointment_status: 'no_show' }, { appointment_status: 'unsuccessful' },
    { approval_status: 'rejected' }, { appointment_status: 'cancelled_by_patient' },
    { start_time: '2000-01-01', old_start_time: '2000-01-01' }, { recorded_at: '2000-01-01' },
  ])('refuses destructive edits and confirmed downloads for %o', async state => {
    mocks.pool.mockResolvedValue({ rows: [{ ...visit, ...state }] });
    expect((await cancel(request('DELETE'))).status).toBe(409);
    expect((await move(request('PUT', { startTime: newTime }))).status).toBe(409);
    expect((await download(request())).status).toBe(409);
    expect(mocks.connect).not.toHaveBeenCalled();
    expect(mocks.dentist).not.toHaveBeenCalled();
  });

  it('explains why new bookings, reschedules and offers are disabled after death', async () => {
    mocks.pool.mockResolvedValue({ rows: [{ ...visit, halal_datum: '2021-01-03' }] });
    for (const response of [
      await book(request('POST', { patientId: 'p', timeSlotId: 's2', pool: 'consult' })),
      await offer(request('POST', { patientId: 'p', timeSlotId: 's2' })),
      await move(request('PUT', { startTime: newTime })),
    ]) {
      expect(response.status).toBe(409);
      const result = await response.json();
      expect(result.code).toBe('PATIENT_DECEASED');
      expect(result.error).toMatch(/Elhunyt/);
    }
    expect(mocks.connect).not.toHaveBeenCalled();
    expect(mocks.offer).not.toHaveBeenCalled();
  });

  it('requires an active patient in non-planner booking transactions even if a stale client asks to skip the check', async () => {
    mocks.create.mockResolvedValue({ ok: false, validationError: {
      error: 'Elhunyt betegnek nem foglalható időpont.', code: 'PATIENT_DECEASED', status: 409,
    } });
    const res = await book(request('POST', { patientId: 'p', timeSlotId: 's2', pool: 'consult', requireActivePatient: false }));
    expect(res.status).toBe(409);
    expect(mocks.create.mock.calls[0][1].requireActivePatient).toBe(true);
    expect((await res.json()).code).toBe('PATIENT_DECEASED');
  });

  it('rechecks eligibility under lock if the patient record changes before commit', async () => {
    mocks.query.mockResolvedValue({ rows: [{ halal_datum: '2021-01-03' }] });
    const moved = await move(request('PUT', { startTime: newTime }));
    expect((await moved.json()).code).toBe('PATIENT_DECEASED');
    mocks.pool.mockResolvedValueOnce({ rows: [visit] }).mockResolvedValueOnce({
      rows: [{ id: 's2', start_time: newTime, status: 'available' }],
    });
    const offered = await offer(request('POST', { patientId: 'p', timeSlotId: 's2' }));
    expect((await offered.json()).code).toBe('PATIENT_DECEASED');
    expect(mocks.query.mock.calls.filter(([sql]) => sql.includes('FOR SHARE'))).toHaveLength(2);
    expect(mocks.query.mock.calls.filter(([sql]) => sql === 'ROLLBACK')).toHaveLength(2);
    expect(mocks.query.mock.calls.some(([sql]) => sql.startsWith('INSERT'))).toBe(false);
  });

  it('only offers withdrawal for a future pending offer', async () => {
    const pending = { startTime: oldTime, approvalStatus: 'pending' };
    expect(canCancelAppointment(pending)).toBe(true);
    expect(canMoveAppointment(pending)).toBe(false);
    expect(canDownloadCalendar(pending)).toBe(false);
    mocks.pool.mockResolvedValue({ rows: [{ ...visit, approval_status: 'pending' }] });
    expect((await download(request())).status).toBe(409);
  });

  it('rolls back stale cancellation before touching the slot, phase or appointment', async () => {
    mocks.query.mockResolvedValue({ rows: [], rowCount: 0 });
    expect((await cancel(request('DELETE'))).status).toBe(409);
    const sql = mocks.query.mock.calls.map(([text]) => text);
    expect(sql[1]).toContain('a.appointment_status IS NULL');
    expect(sql[1]).toContain('s.start_time > NOW()');
    expect(sql[1]).toContain('FOR UPDATE');
    expect(sql[2]).toBe('ROLLBACK');
    expect(sql).toHaveLength(3);
  });

  it('preserves room, supports a cleared type and uses the same saved hour in both attachments, Google and downloads', async () => {
    mocks.pool.mockResolvedValueOnce({ rows: [visit] })
      .mockResolvedValueOnce({ rows: [{ google_calendar_enabled: true }] });
    mocks.patient.mockRejectedValue(new Error('SMTP failed'));
    const res = await move(request('PUT', { startTime: newTime, appointmentType: null }));
    expect(res.status).toBe(200);
    expect((await res.json()).notifications).toEqual({ patient: 'failed', dentist: 'submitted', retryIds: { patient: retryId } });
    const creation = mocks.query.mock.calls.find(([sql]) => sql.includes('INSERT INTO available_time_slots'));
    expect(creation?.[1]).toEqual(['u1', new Date(newTime), 'Old address', '32', null, 60]);
    expect(mocks.query.mock.calls.filter(([sql]) => sql === 'COMMIT')).toHaveLength(1);
    expect(mocks.query.mock.calls.filter(([sql]) => sql === 'ROLLBACK')).toHaveLength(0);
    const event = mocks.google.mock.calls[0][1];
    expect(+event.endTime - +event.startTime).toBe(60 * 60_000);
    const file = mocks.dentist.mock.calls[0][6].toString();
    expect(mocks.patient.mock.calls[0][5].toString()).toBe(file);
    mocks.pool.mockResolvedValue({ rows: [{ ...visit, start_time: newTime, approval_status: 'approved' }] });
    const response = await download(request());
    expect(response.status).toBe(200);
    for (const data of [file, await response.text()]) {
      expect(data).toContain('DTSTART:20990128T090000Z');
      expect(data).toContain('DTEND:20990128T100000Z');
      expect(data).toContain('STATUS:CONFIRMED');
      expect(data).not.toMatch(/SyntheticPatient|000000000|TAJ:/);
    }
  });

  it('reports the cancellation independently of a failed notification', async () => {
    mocks.dentist.mockRejectedValue(new Error('test failure'));
    const response = await cancel(request('DELETE'));
    expect(await response.json()).toEqual({
      success: true, notifications: { dentist: 'failed', patient: 'submitted', retryIds: { dentist: retryId } },
    });
    const insert = mocks.query.mock.calls.find(([sql]) => sql.includes('INSERT INTO appointment_notification_retries'));
    expect(insert?.[1].slice(0, 8)).toEqual(['staff', 'admin', 'p', 'u1', 'visit', 's1', 'cancel', 'dentist']);
    expect(JSON.stringify(insert?.[1])).not.toContain('@');
    mocks.pool.mockResolvedValueOnce({ rows: [{
      kind: 'cancel', recipient: 'dentist', old_start: new Date(oldTime), fingerprint: insert?.[1][8],
      dentist_email: visit.dentist_email, nev: visit.patient_name, taj: visit.patient_taj,
    }] }).mockResolvedValueOnce({ rows: [] });
    mocks.dentist.mockResolvedValue(undefined);
    expect(await (await retry(request('POST', { retryId }))).json()).toEqual({ status: 'submitted' });
    expect(mocks.pool.mock.calls.at(-1)?.[1]).toEqual([retryId, 'staff', 'admin']);
    expect((await retry(request('POST', { retryId }))).status).toBe(409);
    expect(mocks.query.mock.calls.filter(([sql]) => sql.includes('DELETE FROM appointments'))).toHaveLength(1);
    expect(mocks.dentist).toHaveBeenCalledTimes(2);
    expect(mocks.patient).toHaveBeenCalledTimes(1);
  });

  it('keeps the cancellation result if retry storage is unavailable', async () => {
    mocks.patient.mockRejectedValue(new Error('SMTP failed'));
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes('INSERT INTO appointment_notification_retries')) throw new Error('unavailable');
      return { rows: [visit], rowCount: 1 };
    });
    const result = await cancel(request('DELETE'));
    expect(await result.json()).toEqual({ success: true, notifications: { patient: 'failed', dentist: 'submitted' } });
    expect(mocks.query.mock.calls.filter(([sql]) => sql === 'ROLLBACK')).toHaveLength(0);
  });

  it('refuses arbitrary destinations and stale recipients when retrying mail', async () => {
    expect((await retry(request('POST', { retryId, email: 'other@example.test' }))).status).toBe(400);
    expect(mocks.pool).not.toHaveBeenCalled();
    mocks.pool.mockResolvedValueOnce({ rows: [{
      kind: 'cancel', recipient: 'patient', patient_email: 'other@example.test', fingerprint: 'obsolete',
    }] });
    expect((await retry(request('POST', { retryId }))).status).toBe(409);
    expect(mocks.patient).not.toHaveBeenCalled();
    expect(mocks.dentist).not.toHaveBeenCalled();
  });

  it('separates deliberate mail skips from SMTP acceptance', async () => {
    expect(await trackNotification(null)).toBe('no_address');
    expect(await trackNotification(async skip => skip('dry_run'))).toBe('dry_run');
    expect(await trackNotification(async skip => skip('blocked'))).toBe('blocked');
  });

  it('returns a saved offer even when both SMTP and admin digest preparation fail', async () => {
    const slot = { id: 's2', user_id: 'u1', active: true, start_time: newTime, state: 'free', status: 'available' };
    mocks.pool.mockResolvedValueOnce({ rows: [{ id: 'p', email: visit.patient_email }] })
      .mockResolvedValueOnce({ rows: [slot] }).mockRejectedValueOnce(new Error('digest unavailable'));
    mocks.query.mockImplementation(async (sql: string) => ({ rows: [sql.includes('FOR UPDATE OF s') ? slot : visit] }));
    mocks.offer.mockRejectedValue(new Error('SMTP failed'));
    const response = await offer(request('POST', { patientId: 'p', timeSlotId: 's2' }));
    expect(response.status).toBe(201);
    expect((await response.json()).notifications.patient).toBe('failed');
    expect(mocks.query.mock.calls.filter(([sql]) => sql.includes('INSERT INTO appointments'))).toHaveLength(1);
  });

  it('filters both offer counts and page queries before paging in stable newest-first order', async () => {
    mocks.pool.mockResolvedValueOnce({ rows: [{ total: '54' }] }).mockResolvedValueOnce({ rows: [] });
    const response = await list(request('GET', undefined, '?patientId=p&offersOnly=true&page=1&limit=50'));
    expect((await response.json()).pagination.totalPages).toBe(2);
    for (const [sql] of mocks.pool.mock.calls) expect(sql).toContain('WHERE a.patient_id = $1 AND a.approval_status IS NOT NULL');
    expect(mocks.pool.mock.calls[1][0]).toMatch(/ORDER BY a.created_at DESC, a.id DESC\s+LIMIT/);
  });

  it.each(['unsuccessful', 'completed'])('prevents a silent %s reversal through the generic outcome endpoint', async previous => {
    mocks.query.mockResolvedValue({ rows: [{ appointmentStatus: previous }] });
    const response = await status(request('PATCH', { appointmentStatus: null }));
    expect(response.status).toBe(409);
    expect(mocks.query.mock.calls.at(-1)?.[0]).toBe('ROLLBACK');
  });

  it('audits a deliberate correction before committing', async () => {
    mocks.query.mockImplementation(async (sql: string) => ({
      rows: [{ appointmentStatus: sql.includes('FOR UPDATE') ? 'completed' : 'no_show' }],
    }));
    const response = await status(request('PATCH', { appointmentStatus: 'no_show', correctionReason: 'Téves státuszválasztás' }));
    expect(response.status).toBe(200);
    const audit = mocks.query.mock.calls.find(([sql]) => sql.includes('INSERT INTO activity_logs'));
    expect(JSON.parse(audit?.[1][2])).toMatchObject({
      oldStatus: 'completed', newStatus: 'no_show', reason: 'Téves státuszválasztás',
    });
  });
});
