import { NextRequest } from 'next/server';
import { expect, it, vi } from 'vitest';
import { POST } from '@/app/api/scheduling/events-worker/route';

const { query, refresh, forecast } = vi.hoisted(() => ({ query: vi.fn(), refresh: vi.fn(), forecast: vi.fn() }));
vi.mock('@/lib/db', () => ({ getDbPool: () => ({ query }) }));
vi.mock('@/lib/api/cron-auth', () => ({ hasValidCronKey: () => true }));
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn() } }));
vi.mock('@/lib/refresh-episode-next-step-cache', () => ({
  resolveEpisodeIdFromEvent: async (_db: unknown, _type: string, id: string | null) => id,
  refreshEpisodeNextStepCache: refresh,
}));
vi.mock('@/lib/refresh-episode-forecast-cache', () => ({ refreshEpisodeForecastCache: forecast }));

it('acknowledges deleted targets and successful refreshes but leaves failed events for retry', async () => {
  query.mockResolvedValueOnce({ rows: [
    { id: 'a', entity_id: 'episode-a' }, { id: 'b', entity_id: 'episode-b' },
    { id: 'c', entity_id: null }, { id: 'd', entity_id: 'episode-d' },
  ] });
  refresh.mockRejectedValueOnce(new Error('next step unavailable'));
  forecast.mockRejectedValueOnce(new Error('forecast unavailable'));

  const response = await POST(new NextRequest('http://test.local/api/scheduling/events-worker', { method: 'POST' }));

  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ processed: 2, failed: 2 });
  expect(query).toHaveBeenLastCalledWith(expect.stringContaining('UPDATE scheduling_events'), [['c', 'd']]);
  expect(forecast.mock.calls).toEqual([['episode-b'], ['episode-d']]);
});
