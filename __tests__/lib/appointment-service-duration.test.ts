import type { Pool } from 'pg';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppointment, sendAppointmentNotifications, type CreateAppointmentParams } from '@/lib/appointment-service';
import {
  sendAppointmentBookingNotification,
  sendAppointmentBookingNotificationToPatient,
  sendAppointmentBookingNotificationToAdmins,
} from '@/lib/email';
import { sendPushNotification } from '@/lib/push-notifications';
import { createGoogleCalendarEvent } from '@/lib/google-calendar';
import { _resetSchemaProbeCacheForTests } from '@/lib/schema-probe';

vi.mock('@/lib/email', () => ({
  sendAppointmentBookingNotification: vi.fn(),
  sendAppointmentBookingNotificationToPatient: vi.fn(),
  sendAppointmentBookingNotificationToAdmins: vi.fn(),
}));
vi.mock('@/lib/google-calendar', () => ({ createGoogleCalendarEvent: vi.fn(async () => 'event') }));
vi.mock('@/lib/push-notifications', () => ({ sendPushNotification: vi.fn() }));
vi.mock('@/lib/scheduling-service', () => ({
  getAppointmentRiskSettings: async () => ({ noShowRisk: 0, requiresConfirmation: false, holdExpiresAt: null }),
  checkStepPrerequisites: async () => ({ allowed: true }),
}));
vi.mock('@/lib/scheduling-feature-flags', () => ({ getSchedulingFeatureFlag: async () => false }));
vi.mock('@/lib/scheduling-events', () => ({ emitSchedulingEvent: vi.fn() }));
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/pathway-work-phases-for-episode', () => ({}));
vi.mock('@/lib/active-appointment', () => ({ probeAppointmentsWorkPhaseIdColumn: async () => true }));
vi.mock('@/lib/visit-appointment-sync', () => ({ adoptAppointmentForPhaseVisit: vi.fn() }));
vi.mock('@/lib/appointment-attempts', () => ({ probeAttemptColumns: async () => false }));
vi.mock('@/lib/patient-lock-token', () => ({ lockPatientKeyShare: vi.fn() }));
vi.mock('@/lib/episode-obstacles-server', () => ({ activeObstacleReason: async () => null }));
vi.mock('@/lib/recall-task-lifecycle', () => ({}));

beforeEach(() => {
  vi.clearAllMocks();
  _resetSchemaProbeCacheForTests();
});

const start = new Date('2099-01-21T09:00:00Z');
const previous = new Date('2099-01-20T08:30:00Z');

async function attemptBooking(options: {
  slot: number | null;
  planned?: number | null;
  block?: string | null;
  phase?: number | null;
  visits?: boolean;
  linked?: boolean;
  existingIds?: string[];
  expectedAppointmentId?: string | null;
  pool?: CreateAppointmentParams['pool'];
  deceased?: boolean;
  episodePatient?: string;
  episodeStatus?: string;
}) {
  const { slot, planned, block, phase, visits = true, linked = true } = options;
  let inserted: Record<string, unknown> = {};
  const query = vi.fn(async (sql: string, values: unknown[] = []) => {
    if (sql.includes('FROM patients')) return { rows: [{ halal_datum: options.deceased ? '2026-01-01' : null }] };
    if (sql.includes('FROM patient_episodes')) return { rows: [{
      id: 'episode', care_pathway_id: 'pathway', patient_id: options.episodePatient ?? 'patient', status: options.episodeStatus ?? 'open',
    }] };
    if (sql.includes('FROM available_time_slots')) return { rows: [{
      id: 'slot', start_time: start, duration_minutes: slot, state: 'free',
      dentist_user_id: 'doctor', dentist_email: 'doctor@example.test',
    }] };
    if (sql.includes('FROM information_schema.columns')) {
      return { rows: visits && values[1] === 'visit_id' ? [{}] : [] };
    }
    if (sql.includes('FROM episode_work_phases ewp')) {
      const withVisit = sql.includes('JOIN episode_visits');
      if (withVisit) {
        expect(visits).toBe(true);
        expect(sql).toContain('v.planned_duration_minutes');
        expect(sql).toContain('SUM(x.duration_minutes)');
        expect(sql).toContain("x.visit_id = ewp.visit_id AND x.status IN ('pending', 'scheduled')");
      }
      return { rows: [{
        episode_id: 'episode', work_phase_code: 'proba', duration_minutes: phase,
        ...(withVisit ? { visit_planned_minutes: planned, visit_block_minutes: block } : {}),
      }] };
    }
    if (sql.includes('SELECT id, time_slot_id, approval_status FROM appointments')) {
      expect(sql).toContain('FOR UPDATE');
      expect(sql).toContain('patient_id = $3');
      expect(values[2]).toBe('patient');
      return { rows: (options.existingIds ?? []).map(id => ({ id, time_slot_id: 'slot-' + id, approval_status: 'approved' })) };
    }
    if (sql.includes('UPDATE available_time_slots') && sql.includes('RETURNING start_time')) {
      return { rows: [{ start_time: previous }] };
    }
    if (sql.includes('INSERT INTO appointments')) {
      const columns = sql.match(/INSERT INTO appointments \(([^)]+)\)/)![1].split(', ');
      inserted = Object.fromEntries(columns.map((name, i) => [name, values[i]]));
      return { rows: [{ id: 'appt', patientId: 'patient', durationMinutes: inserted.duration_minutes }] };
    }
    if (sql.includes('SELECT google_calendar_enabled')) return { rows: [{ google_calendar_enabled: true }] };
    return { rows: [] };
  });
  const db = { connect: async () => ({ query, release: vi.fn() }), query } as unknown as Pool;
  const params: CreateAppointmentParams & { durationMinutes: number } = {
    patientId: 'patient', timeSlotId: 'slot', episodeId: 'episode', appointmentType: null,
    pool: options.pool ?? 'work', createdVia: 'worklist', requiresPrecommit: false,
    workPhaseId: linked ? 'phase' : null, stepCode: 'proba', durationMinutes: 999,
    expectedAppointmentId: options.expectedAppointmentId,
  };
  const outcome = await createAppointment(db, params, { email: 'admin@example.test', userId: 'user', role: 'admin' });
  return { db, outcome, inserted, query };
}

async function book(options: Parameters<typeof attemptBooking>[0]) {
  const { db, outcome, inserted, query } = await attemptBooking(options);
  if (!outcome.ok) throw new Error(outcome.validationError.error);
  return { db, result: outcome.result, inserted, query };
}

describe('phase appointment precondition', () => {
  it.each([
    { pool: 'work', episodePatient: 'another-patient', expectedAppointmentId: null, code: 'EPISODE_NOT_FOUND' },
    { pool: 'consult', episodeStatus: 'closed', expectedAppointmentId: 'old', code: 'EPISODE_NOT_OPEN' },
    { pool: 'control', episodeStatus: 'paused', expectedAppointmentId: null, code: 'EPISODE_NOT_OPEN' },
    { pool: 'work', deceased: true, expectedAppointmentId: 'old', code: 'PATIENT_DECEASED' },
  ] as const)('rejects invalid planning context before touching slots ($code)', async input => {
    const { outcome, query } = await attemptBooking({ slot: 60, existingIds: ['old'], ...input });
    expect(outcome).toMatchObject({ ok: false, validationError: { code: input.code } });
    expect(query).toHaveBeenNthCalledWith(1, 'BEGIN');
    expect(query).toHaveBeenNthCalledWith(2, expect.stringMatching(/halal_datum FROM patients .*FOR SHARE/), ['patient']);
    if (input.code !== 'PATIENT_DECEASED') {
      expect(query).toHaveBeenNthCalledWith(3, expect.stringMatching(/FROM patient_episodes .*FOR UPDATE/), ['episode']);
    }
    expect(query.mock.calls.some(([sql]) => /available_time_slots|INSERT INTO appointments/.test(sql))).toBe(false);
    expect(query).toHaveBeenLastCalledWith('ROLLBACK');
  });

  it('retains the legacy path for a consultation without a planner snapshot', async () => {
    const { query } = await book({ slot: 30, pool: 'consult', linked: false });
    expect(query.mock.calls.some(([sql]) => /halal_datum|FROM patient_episodes .*FOR UPDATE/.test(sql))).toBe(false);
    expect(query).toHaveBeenCalledWith('COMMIT');
  });

  it.each([
    { existingIds: ['newer'], expectedAppointmentId: null },
    { existingIds: ['newer'], expectedAppointmentId: 'old' },
    { existingIds: [], expectedAppointmentId: 'old' },
    { existingIds: ['old', 'other'], expectedAppointmentId: 'old' },
  ])('does not cancel, release or book on a stale preview %o', async (input) => {
    const { outcome, query } = await attemptBooking({ slot: 60, ...input });
    expect(outcome).toMatchObject({ ok: false, validationError: { status: 409, code: 'APPOINTMENT_CHANGED' } });
    expect(query).toHaveBeenLastCalledWith('ROLLBACK');
    expect(query.mock.calls.some(([sql]) =>
      /cancelled_by_doctor|UPDATE available_time_slots|INSERT INTO appointments/.test(sql)
    )).toBe(false);
  });

  it.each(['old', undefined])('permits a matching or legacy move (expected ID %s)', async expectedAppointmentId => {
    const { query, inserted } = await book({ slot: 60, existingIds: ['old'], expectedAppointmentId });
    expect(inserted.previous_start_time).toEqual(previous);
    expect(query).toHaveBeenCalledWith(expect.stringContaining("appointment_status = 'cancelled_by_doctor'"), ['old']);
    expect(query).toHaveBeenCalledWith(expect.stringContaining("state = 'free'"), ['slot-old']);
    expect(query).toHaveBeenCalledWith('COMMIT');
  });

  it('accepts a new booking when the snapshot and locked rows both show no appointment', async () => {
    const { query } = await book({ slot: 60, expectedAppointmentId: null });
    expect(query).toHaveBeenCalledWith('COMMIT');
  });
});

describe('phase-linked appointment duration', () => {
  it.each([
    { slot: 90, phase: 40, planned: 60, block: '75', expected: 90 },
    { slot: null, phase: 40, planned: 60, block: '75', expected: 60 },
    { slot: null, phase: 40, planned: null, block: '75', expected: 75 },
    { slot: null, phase: 40, planned: null, block: null, expected: 40 },
    { slot: null, phase: 40, visits: false, expected: 40 },
    { slot: null, phase: null, expected: 30 },
    { slot: 90, linked: false, expected: 30 },
  ])('writes $expected minutes and the matching end time for %o', async (input) => {
    const { result, inserted, query } = await book(input);
    expect(inserted.duration_minutes).toBe(input.expected);
    expect(inserted.end_time).toEqual(new Date(start.getTime() + input.expected * 60_000));
    expect(result.appointment.durationMinutes).toBe(input.expected);
    expect(result.durationMinutes).toBe(input.expected);
    if (input.slot != null) {
      expect(query.mock.calls.some(([sql]) => sql.includes('information_schema.columns'))).toBe(false);
    }
  });

  it('sends one confirmation per recipient without matching patients to staff push by email', async () => {
    const { result } = await book({ slot: 30 });
    const db = { query: vi.fn(async (sql: string) => {
      if (sql.includes('SELECT email FROM users')) return { rows: [{ email: 'admin@example.test' }] };
      if (sql.includes('SELECT doktor_neve')) return { rows: [{ doktor_neve: 'Dr. Példa' }] };
      if (sql.includes('SELECT id FROM users')) return { rows: [{ id: 'patient-user' }] };
      return { rows: [] };
    }) } as unknown as Pool;
    await sendAppointmentNotifications(db, {
      ...result, offerApproved: true, bookerEmail: 'admin@example.test',
      patient: { nev: 'Teszt', taj: '', email: 'patient@example.test' },
    });
    expect(sendAppointmentBookingNotification).toHaveBeenCalledOnce();
    expect(vi.mocked(sendAppointmentBookingNotification).mock.calls[0][0]).toBe('doctor@example.test');
    expect(sendAppointmentBookingNotificationToPatient).toHaveBeenCalledOnce();
    expect(vi.mocked(sendAppointmentBookingNotificationToPatient).mock.calls[0].slice(0, 6)).toEqual([
      'patient@example.test', 'Teszt', null, start, 'Dr. Példa', 'doctor@example.test',
    ]);
    expect(sendAppointmentBookingNotificationToAdmins).not.toHaveBeenCalled();
    expect(sendPushNotification).not.toHaveBeenCalled();
  });

  it('uses the booked duration for both emailed iCalendar and Google Calendar', async () => {
    const { db, result, inserted } = await book({ slot: null, phase: 35, block: '75' });
    await sendAppointmentNotifications(db, {
      ...result, patient: { nev: 'Teszt', taj: '' }, bookerEmail: 'admin@example.test',
    });
    const ics = vi.mocked(sendAppointmentBookingNotification).mock.calls[0][5].toString();
    expect(ics).toContain('DTSTART:20990121T090000Z');
    expect(ics).toContain('DTEND:20990121T101500Z');
    expect(createGoogleCalendarEvent).toHaveBeenCalledWith(
      'doctor', expect.objectContaining({ startTime: start, endTime: inserted.end_time }),
    );
  });
});
