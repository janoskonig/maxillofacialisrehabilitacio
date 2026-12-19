import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { _resetSchemaProbeCacheForTests } from '@/lib/schema-probe';

const mocks = vi.hoisted(() => ({
  query: vi.fn(), clientQuery: vi.fn(), release: vi.fn(),
  phases: [] as Array<Record<string, unknown>>,
  appointments: [] as Array<Record<string, unknown>>,
  intents: [] as Array<Record<string, unknown>>,
}));
vi.mock('@/lib/api/route-handler', () => ({ roleHandler: (_roles: unknown, handler: unknown) => handler }));
vi.mock('@/lib/db', () => ({ getDbPool: () => ({ query: mocks.query, connect: async () => ({ query: mocks.clientQuery, release: mocks.release }) }) }));
vi.mock('@/lib/step-labels', () => ({ getStepLabelMap: async () => new Map() }));
vi.mock('@/lib/plan-items-flags', () => ({ isReadPlanItemsEnabled: () => false }));
import { GET } from '@/app/api/treatment-plan-timeline/route';

const patientId = '11111111-1111-4111-8111-111111111111';
const episodeId = '22222222-2222-4222-8222-222222222222';
const context = { auth: { userId: 'staff', email: 'staff@example.test', role: 'admin' }, params: {}, correlationId: 'test' } as const;
const request = (query: string) => new NextRequest(`http://localhost/api/treatment-plan-timeline?${query}`);

beforeEach(() => {
  vi.clearAllMocks();
  _resetSchemaProbeCacheForTests();
  mocks.phases = [];
  mocks.appointments = [];
  mocks.intents = [];
  mocks.query.mockImplementation(async (sql: string) => ({ rows: sql.includes('FROM patient_episodes pe') ? [{
    episode_id: episodeId, patient_id: patientId, patient_name: 'Tesztbeteg', reason: 'traumás sérülés', status: 'open',
    opened_at: '2026-01-01T09:00:00Z', plan_start_date: null, closed_at: null,
    work_phases_json: [], steps_json: [], care_pathway_name: null,
  }] : sql.includes('FROM stage_catalog') ? [{ code: 'STAGE_7', reason: 'traumás sérülés', label_hu: 'Gondozás alatt', order_index: 7 }] : [] }));
  mocks.clientQuery.mockImplementation(async (sql: string) => ({ rows: sql.includes('FROM stage_events')
    ? [{ episode_id: episodeId, stage_code: 'STAGE_7', at: '2026-02-01T09:00:00Z' }]
    : sql.includes('FROM information_schema.columns') ? [{}]
    : sql.includes('FROM appointments a') ? mocks.appointments
    : sql.includes('FROM slot_intents si') ? mocks.intents
    : sql.includes('FROM episode_work_phases ewp') ? mocks.phases : [] }));
});

describe('Patient-scoped shared treatment timeline', () => {
  it('flags a conflicting visit link without inferring an appointment or editing the chart', async () => {
    mocks.phases = [{ episode_id: episodeId, episode_work_phase_id: 'p1', step_code: 'proba', step_seq: 0,
      pool: 'work', duration_minutes: 30, status: 'completed', appointment_conflict: true }];
    const response = await GET(request('status=open'), context);
    const data = await response.json();
    expect(data.episodes[0].steps[0]).toMatchObject({
      workPhaseId: 'p1', appointmentConflict: true, appointmentId: null, status: 'completed',
    });
  });
  it('keeps a care episode without a template or future construction steps', async () => {
    const response = await GET(request(`patientId=${patientId}&episodeId=${episodeId}&status=all`), context);
    const data = await response.json();
    expect(data.episodes).toHaveLength(1);
    expect(data.episodes[0]).toMatchObject({ episodeId, currentStageCode: 'STAGE_7', currentStageLabel: 'Gondozás alatt', steps: [] });
    const [sql, params] = mocks.query.mock.calls[0];
    expect(sql).toContain('pe.patient_id = $1 AND pe.id = $2');
    expect(sql).not.toContain('pe.care_pathway_id IS NOT NULL');
    expect(params.slice(0, 2)).toEqual([patientId, episodeId]);
    expect(mocks.release).toHaveBeenCalledOnce();
  });
  it('preserves manual completion and does not recreate skipped phases from the template', async () => {
    mocks.phases = [
      { episode_id: episodeId, episode_work_phase_id: 'done', step_code: 'lenyomat', step_seq: 0, pool: 'work', duration_minutes: 30, status: 'completed', completed_at: '2026-01-15T10:00:00Z' },
      { episode_id: episodeId, episode_work_phase_id: 'skip', step_code: 'probak', step_seq: 1, pool: 'work', duration_minutes: 30, status: 'skipped' },
    ];
    const response = await GET(request(`patientId=${patientId}&episodeId=${episodeId}&status=all`), context);
    const data = await response.json();
    expect(data.episodes[0].steps).toHaveLength(1);
    expect(data.episodes[0].steps[0]).toMatchObject({ workPhaseId: 'done', status: 'completed', appointmentStart: '2026-01-15T10:00:00.000Z' });
  });
  it('keeps bookings and planning windows on their saved phase after reordering repeated steps', async () => {
    const base = { episode_id: episodeId, step_code: 'kontroll', pool: 'control', status: 'pending' };
    mocks.phases = ['first', 'second', 'third'].map((id, step_seq) => ({ ...base, episode_work_phase_id: id, step_seq }));
    mocks.appointments = [
      { ...base, id: 'past', step_seq: 0, work_phase_id: 'second', start_time: '2026-03-01T10:00:00Z', appointment_status: 'completed' },
      { ...base, id: 'next', step_seq: 0, work_phase_id: 'third', start_time: '2027-01-02T10:00:00Z', appointment_status: null },
      { ...base, id: 'orphan', step_seq: 0, work_phase_id: 'removed', start_time: '2027-01-03T10:00:00Z' },
    ];
    mocks.intents = [{ ...base, id: 'window', step_seq: 2, work_phase_id: 'first', state: 'open', window_start: '2027-01-01' }];
    const { episodes } = await (await GET(request(''), context)).json();
    expect(episodes[0].steps).toMatchObject([
      { workPhaseId: 'first', appointmentId: null, status: 'planned', intentId: 'window', windowStart: '2027-01-01' },
      { workPhaseId: 'second', appointmentId: 'past', status: 'completed', intentId: null },
      { workPhaseId: 'third', appointmentId: 'next', status: 'booked', intentId: null },
    ]);
    const sql = mocks.clientQuery.mock.calls.find(([query]) => query.includes('FROM appointments a'))![0];
    expect(sql).toContain('link.appointment_id = a.id AND link.episode_id = a.episode_id');
    expect(sql).toContain('COALESCE(phase_owner.phase_id, ewp.merged_into_episode_work_phase_id, a.work_phase_id, si.work_phase_id)');
    expect(sql).toContain('a.visit_detached_at IS NULL');
    expect(sql).toContain("a.approval_status IS DISTINCT FROM 'rejected'");
    expect(sql).toContain('pe.id = a.episode_id AND pe.patient_id = a.patient_id');
    expect(sql).toContain('COALESCE(ats.start_time, a.start_time) AS start_time');
  });
  it('can read a phase on schemas without visit-owned appointments or explicit detachments', async () => {
    mocks.clientQuery.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [] });
    mocks.phases = [{ episode_id: episodeId, episode_work_phase_id: 'p1', step_code: 'proba', step_seq: 0,
      pool: 'work', duration_minutes: 30, status: 'pending' }];
    const response = await GET(request('status=open'), context);
    expect((await response.json()).episodes[0].steps[0]).toMatchObject({
      workPhaseId: 'p1', appointmentId: null, status: 'planned',
    });
    const sql = mocks.clientQuery.mock.calls.map(([query]) => query).join(' ');
    expect(sql).not.toMatch(/visit_detached_at|FROM episode_visits/);
    expect(sql).toContain('false AS appointment_conflict');
  });
  it('reserves direct links before matching unlinked legacy bookings by code and sequence or date order', async () => {
    const base = { episode_id: episodeId, step_code: 'kontroll', pool: 'control', status: 'pending' };
    mocks.phases = ['a', 'b', 'c', 'd', 'e'].map((id, step_seq) => ({ ...base, episode_work_phase_id: id, step_seq }));
    mocks.appointments = [
      { ...base, id: 'booked', step_seq: null, work_phase_id: 'b' },
      { ...base, id: 'missed', step_seq: 1, work_phase_id: 'b', appointment_status: 'no_show' },
      { ...base, id: 'fifo1', step_seq: null },
      { ...base, id: 'fifo2', step_seq: null },
      { ...base, id: 'legacy', step_seq: 3 },
      { ...base, id: 'stale', step_seq: 4, step_code: 'other' },
    ];
    const { episodes } = await (await GET(request(''), context)).json();
    expect(episodes[0].steps.map((s: { appointmentId: string | null }) => s.appointmentId))
      .toEqual(['fifo1', 'booked', 'fifo2', 'legacy', null]);
  });
  it.each([`patientId=invalid`, `episodeId=${episodeId}`, `patientId=${patientId}&episodeId=invalid`])('rejects invalid or unscoped identifiers: %s', async (query) => {
    const response = await GET(request(query), context);
    expect(response.status).toBe(400);
    expect(mocks.query).not.toHaveBeenCalled();
  });
});

it('applies follow-up eligibility and global treatment order before limiting the timeline', async () => {
  mocks.query.mockResolvedValueOnce({ rows: [{
    episode_id: episodeId, patient_id: patientId, patient_name: 'Tesztbeteg', reason: 'traumás sérülés', status: 'open',
    opened_at: '2026-01-01T09:00:00Z', plan_start_date: null, closed_at: null,
    work_phases_json: [], steps_json: [], care_pathway_name: null, matching_count: '201',
  }] });
  const response = await GET(request('activeOnly=1&ordering=start_asc&limit=1'), context);
  const data = await response.json();
  expect(mocks.query.mock.calls[0][0]).toMatch(/IS DISTINCT FROM 'STAGE_7'[\s\S]*ORDER BY COALESCE\(pe.plan_start_date, pe.opened_at\) ASC, pe.id ASC[\s\S]*LIMIT/);
  expect(data.meta).toMatchObject({ matchingEpisodes: 201, nextOffset: 1 });
});
