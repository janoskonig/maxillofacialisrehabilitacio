import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { GET as worklist } from '@/app/api/worklists/wip-next-appointments/route';
import { POST as book } from '@/app/api/appointments/route';

const { query, createAppointment } = vi.hoisted(() => ({ query: vi.fn(), createAppointment: vi.fn() }));
vi.mock('@/lib/db', () => ({ getDbPool: () => ({ query }), queryWithRetry: (fn: () => unknown) => fn() }));
vi.mock('@/lib/api/route-handler', () => ({
  authedHandler: (handler: unknown) => handler,
  roleHandler: (_roles: unknown, handler: (req: NextRequest, ctx: unknown) => unknown) =>
    (req: NextRequest) => handler(req, { auth: { role: 'admin', userId: 'doctor', email: 'doctor@example.test' } }),
}));
vi.mock('@/lib/episode-forecast', () => ({
  computeInputsHashBatch: async () => new Map(),
  refreshEpisodeForecastCache: async () => {},
}));
vi.mock('@/lib/worklist-prior-attempts', () => ({ enrichWorklistPriorAttempts: vi.fn() }));
vi.mock('@/lib/appointment-service', () => ({ createAppointment }));
vi.mock('@/lib/recompute-kezeleoorvos', () => ({}));
vi.mock('@/lib/visit-appointment-sync', () => ({}));
vi.mock('@/lib/slot-intent-projector', () => ({}));

beforeEach(() => {
  query.mockReset();
  createAppointment.mockReset();
});

describe('planner booking API', () => {
  it.each([
    { visits: true, planned: null, expected: 75 },
    { visits: true, planned: 90, expected: 90 },
    { visits: false, planned: null, expected: 30 },
  ])('uses the full visit duration for the worklist and its availability lookup %o', async ({ visits, planned, expected }) => {
    query.mockImplementation(async (sql: string) => {
      if (sql.includes('SELECT DISTINCT pe.id')) return { rows: [{ episodeId: 'episode', patientId: 'patient' }] };
      if (sql.includes('SELECT column_name FROM information_schema.columns')) {
        return { rows: visits ? [{ column_name: 'visit_id' }, { column_name: 'merged_into_episode_work_phase_id' }] : [] };
      }
      if (sql.includes('SELECT ewp.id, ewp.episode_id')) {
        if (visits) {
          expect(sql).toContain('ewp_v.planned_duration_minutes AS visit_planned_minutes');
          expect(sql).toContain('SUM(x.duration_minutes)');
          expect(sql).toContain("x.visit_id = ewp.visit_id AND x.status IN ('pending', 'scheduled')");
          expect(sql).toContain('AS visit_block_minutes');
          expect(sql).toContain('ewp.merged_into_episode_work_phase_id IS NULL');
        } else {
          expect(sql).not.toContain('episode_visits');
          expect(sql).not.toContain('visit_id');
        }
        return { rows: [{
          id: 'phase', episode_id: 'episode', work_phase_code: 'proba', duration_minutes: 30,
          pathway_order_index: 0, seq: 0, status: 'pending', pool: 'work', completed_at: null,
          ...(visits ? { visit_id: 'visit', visit_planned_minutes: planned, visit_block_minutes: '75' } : {}),
        }] };
      }
      return { rows: [] };
    });
    const response = await worklist(new NextRequest('http://localhost/api/worklists/wip-next-appointments?patientId=patient'), { params: {} });
    expect(response.status).toBe(200);
    expect((await response.json()).items).toMatchObject([{ workPhaseId: 'phase', durationMinutes: expected }]);
    expect(query).toHaveBeenCalledWith(expect.stringContaining('SELECT ats.start_time AS t'), ['work', expect.any(String), expected]);
  });

  it.each([null, 'old', undefined])('preserves expectedAppointmentId %s through the POST boundary', async expectedAppointmentId => {
    query.mockResolvedValue({ rows: [{ id: 'patient' }] });
    createAppointment.mockResolvedValue({ ok: false, validationError: { status: 409, code: 'APPOINTMENT_CHANGED', error: 'Megváltozott.' } });
    const response = await book(new NextRequest('http://localhost/api/appointments', {
      method: 'POST',
      body: JSON.stringify({ patientId: 'patient', episodeId: 'episode', workPhaseId: 'phase', timeSlotId: 'slot', expectedAppointmentId }),
    }), { params: {} });
    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe('APPOINTMENT_CHANGED');
    expect(createAppointment.mock.calls[0][1].expectedAppointmentId).toBe(expectedAppointmentId);
  });
});
