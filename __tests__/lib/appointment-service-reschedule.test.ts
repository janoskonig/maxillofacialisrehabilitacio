import type { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { createAppointment } from '@/lib/appointment-service';

vi.mock('@/lib/email', () => ({}));
vi.mock('@/lib/google-calendar', () => ({}));
vi.mock('@/lib/push-notifications', () => ({}));
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn() } }));
vi.mock('@/lib/patient-lock-token', () => ({ lockPatientKeyShare: vi.fn() }));
vi.mock('@/lib/scheduling-service', () => ({
  getAppointmentRiskSettings: async () => ({ noShowRisk: 0, requiresConfirmation: false, holdExpiresAt: null }),
}));
vi.mock('@/lib/scheduling-events', () => ({ emitSchedulingEvent: vi.fn() }));
vi.mock('@/lib/active-appointment', () => ({ probeAppointmentsWorkPhaseIdColumn: async () => true }));
vi.mock('@/lib/appointment-attempts', () => ({
  probeAttemptColumns: async () => true,
  nextAttemptNumber: async () => 1,
}));
vi.mock('@/lib/visit-appointment-sync', () => ({ adoptAppointmentForPhaseVisit: vi.fn() }));

const original = new Date('2099-01-02T10:00:00Z');
const target = new Date('2099-01-03T11:00:00Z');

async function book(approvalStatuses: (string | null)[], releasedTime = original) {
  const query = vi.fn(async (sql: string, params: unknown[] = []) => {
    if (sql.includes('FROM available_time_slots ats')) {
      return { rows: [{ state: 'free', start_time: target, dentist_email: 'test@example.com' }] };
    }
    if (sql.includes('FROM episode_work_phases')) {
      return { rows: [{ episode_id: 'episode', work_phase_code: 'step' }] };
    }
    if (sql.includes('FROM appointments') && sql.includes('FOR UPDATE')) {
      expect(sql).toContain('patient_id = $3');
      expect(sql).toContain('appointment_status IS NULL');
      expect(params).toEqual(['episode', 'new-slot', 'patient', 'phase', 'step', 1]);
      return { rows: approvalStatuses.map((approval_status, i) => ({
        id: 'previous-' + i, time_slot_id: 'slot-' + i, approval_status,
      })) };
    }
    if (sql.includes('UPDATE available_time_slots') && sql.includes('RETURNING start_time')) {
      return { rows: [{ start_time: releasedTime }] };
    }
    if (sql.includes('INSERT INTO appointments')) return { rows: [{ id: 'replacement' }] };
    return { rows: [] };
  });
  const pool = { connect: async () => ({ query, release: vi.fn() }) } as unknown as Pool;
  const result = await createAppointment(pool, {
    patientId: 'patient', timeSlotId: 'new-slot', episodeId: 'episode', pool: 'consult',
    workPhaseId: 'phase', stepCode: 'step', stepSeq: 1, appointmentType: null,
    createdVia: 'worklist', requiresPrecommit: false,
  }, { email: 'test@example.com', userId: 'doctor', role: 'admin' });
  expect(result.ok).toBe(true);
  const [sql, values] = query.mock.calls.find(([sql]) => sql.includes('INSERT INTO appointments'))!;
  expect(sql).toContain('previous_start_time = EXCLUDED.previous_start_time');
  const columns = sql.match(/INSERT INTO appointments \(([^)]+)\)/)![1].split(', ');
  return values![columns.indexOf('previous_start_time')];
}

describe('Munkafázis újrafoglalása', () => {
  it('az előző, elfogadott foglalás felszabadított sávjának kezdetét őrzi meg', async () => {
    expect(await book([null])).toEqual(original);
    expect(await book(['approved'])).toEqual(original);
  });

  it('nem örököl régi időpontot új foglalás, ajánlat, több találat vagy azonos kezdés esetén', async () => {
    expect(await book([])).toBeNull();
    expect(await book(['pending'])).toBeNull();
    expect(await book(['rejected'])).toBeNull();
    expect(await book([null, 'approved'])).toBeNull();
    expect(await book([null], target)).toBeNull();
  });
});
