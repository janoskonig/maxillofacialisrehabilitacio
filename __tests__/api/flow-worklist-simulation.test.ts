import { NextRequest } from 'next/server';
import { expect, it, vi } from 'vitest';
import { GET } from '@/app/api/worklists/wip-next-appointments/route';

const { query, hash, refresh } = vi.hoisted(() => ({
  query: vi.fn(), hash: vi.fn(), refresh: vi.fn(),
}));
vi.mock('@/lib/db', () => ({
  getDbPool: () => ({ query }),
  queryWithRetry: (fn: () => unknown) => fn(),
}));
vi.mock('@/lib/api/route-handler', () => ({ authedHandler: (handler: unknown) => handler }));
vi.mock('@/lib/episode-forecast', () => ({
  computeInputsHashBatch: hash, refreshEpisodeForecastCache: refresh,
}));
vi.mock('@/lib/next-step-engine', () => ({
  isBlockedAll: () => false,
  allPendingStepsWithData: () => [{
    workPhaseRowId: 'phase', work_phase_code: 'vaz', stepSeq: 0, stepStatus: 'pending', pool: 'work',
    earliest_date: new Date('2027-01-10'), latest_date: new Date('2027-01-17'), duration_minutes: 45, isFirstPending: true,
  }],
}));

it('returns actionable phases without refreshing the forecast cache for simulation reads', async () => {
  const patientId = 'a77ba197-8715-45ed-b595-6d7420fb8020';
  query.mockResolvedValue({ rows: [] }).mockResolvedValueOnce({
    rows: [{ patientId, episodeId: 'episode', openedAt: new Date('2027-01-01') }],
  });
  const result = await GET(new NextRequest(
    'http://localhost/api/worklists/wip-next-appointments?readOnly=1&patientId=' + patientId,
  ), { params: {} });
  expect(result.status).toBe(200);
  expect((await result.json()).items).toMatchObject([{ patientId, workPhaseId: 'phase', durationMinutes: 45 }]);
  expect(hash).not.toHaveBeenCalled();
  expect(refresh).not.toHaveBeenCalled();
  expect(query.mock.calls.map(([sql]) => sql).join(' ')).not.toMatch(/episode_forecast_cache|\b(UPDATE|DELETE|INSERT)\b/i);
});
