import { NextRequest } from 'next/server';
import { afterEach, expect, it, vi } from 'vitest';
import { GET } from '@/app/api/episodes/[id]/recall-tasks/route';

const { query, ensure, paused } = vi.hoisted(() => ({
  query: vi.fn(), ensure: vi.fn(), paused: vi.fn().mockResolvedValue(false),
}));
vi.mock('@/lib/clinical-write-stop', () => ({ clinicalWritePaused: paused }));
vi.mock('@/lib/db', () => ({ getDbPool: () => ({ query }) }));
vi.mock('@/lib/recall-tasks', () => ({ ensureRecallTasksForEpisode: ensure }));
vi.mock('@/lib/activity', () => ({ logActivity: vi.fn() }));
vi.mock('@/lib/api/route-handler', () => ({
  roleHandler: (_roles: unknown, handler: unknown) => handler,
}));
afterEach(() => vi.clearAllMocks());

const url = 'http://localhost/api/episodes/upper/recall-tasks';
const params = { id: 'upper' };

it('reads recall tasks without repairs, hiding stale cancelled appointment links in the response only', async () => {
  const stale = { id: 'recall', appointmentId: 'a', appointmentStatus: 'cancelled_by_patient', appointmentStart: '2027-01-06' };
  const linked = { id: 'recall2', appointmentId: 'b', appointmentStatus: null };
  query.mockResolvedValue({ rows: [stale, linked] });
  const result = await GET(new NextRequest(url + '?readOnly=1'), { params });
  expect(ensure).not.toHaveBeenCalled();
  expect(query).toHaveBeenCalledOnce();
  expect(query.mock.calls[0][0]).toMatch(/^SELECT /);
  expect(await result.json()).toMatchObject({ recallTasks: [{ id: 'recall', appointmentId: null, appointmentStart: null }, linked] });
  expect(stale.appointmentId).toBe('a');
});

it('preserves ordinary recall handling without the simulation flag', async () => {
  query.mockResolvedValue({ rows: [] });
  await GET(new NextRequest(url), { params });
  expect(ensure).toHaveBeenCalledOnce();
  expect(query.mock.calls[0][0]).toMatch(/^UPDATE episode_tasks/);
});

it('preserves the clinical write stop even without the read-only flag', async () => {
  paused.mockResolvedValueOnce(true);
  query.mockResolvedValue({ rows: [] });
  await GET(new NextRequest(url), { params });
  expect(ensure).not.toHaveBeenCalled();
  expect(query).toHaveBeenCalledOnce();
  expect(query.mock.calls[0][0]).toMatch(/^SELECT /);
});
