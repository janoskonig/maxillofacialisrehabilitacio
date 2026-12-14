import { NextRequest } from 'next/server';
import { afterEach, expect, it, vi } from 'vitest';
import { GET } from '@/app/api/worklists/slots-for-booking/route';
import { fetchMorePlannerSlots, fetchPlannerSlots } from '@/components/visit-plan/planner/live';
import type { PlannerVisit } from '@/components/visit-plan/planner/model';

const { query } = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock('@/lib/db', () => ({ getDbPool: () => ({ query }) }));
vi.mock('@/lib/api/route-handler', () => ({
  roleHandler: (_roles: unknown, handler: unknown) => handler,
}));

const startTime = '2027-01-11T09:00:00.123456+01:00';
const id = '987c8a07-467a-402d-81df-976f282d3890';
const visit: PlannerVisit = {
  id: 'visit', title: 'Vázpróba', minutes: 45, status: 'open', gap: 7, actual: null,
  start: null, end: null, teeth: [], jaws: [],
  item: {
    episodeId: 'ep', patientId: 'p', currentStage: 'STAGE_5', nextStep: 'Vázpróba', overdueByDays: 0,
    windowStart: '2027-01-09', windowEnd: '2027-01-15', bookableWindowStart: '2027-01-10',
    pool: 'work', durationMinutes: 45, priorityScore: 0, noShowRisk: 0, assignedProviderId: id,
  },
};

afterEach(() => { query.mockReset(); vi.unstubAllGlobals(); });

it('passes the precise timestamp and tie-breaking ID through the planner without changing visit filters', async () => {
  const request = vi.fn((url: string, _init: RequestInit) => GET(new NextRequest('http://localhost' + url)));
  vi.stubGlobal('fetch', request);
  const signal = new AbortController().signal;
  const boundary = { startTime, id, state: 'free' };
  const sameTime = { ...boundary, id: '987c8a07-467a-402d-81df-976f282d3891' };
  query.mockResolvedValueOnce({ rows: [boundary] }).mockResolvedValueOnce({ rows: [sameTime] });
  const [last] = await fetchPlannerSlots(visit, signal);
  expect(await fetchMorePlannerSlots(visit, last, signal)).toEqual([sameTime]);
  expect(request.mock.calls[1][1]).toMatchObject({ credentials: 'include', signal });
  const filters = ['work', 45, '2027-01-10', id];
  expect(query.mock.calls[0][1]).toEqual([...filters, 50]);
  expect(query.mock.calls[0][0]).toContain('to_json(ats.start_time)');
  expect(query.mock.calls[0][0]).toContain('ORDER BY ats.start_time ASC, ats.id ASC');
  const [sql, params] = query.mock.calls[1];
  expect(sql).toContain('(ats.start_time, ats.id) > ($5::timestamptz, $6::uuid)');
  expect(sql).toContain('ORDER BY ats.start_time ASC, ats.id ASC');
  expect(sql).toContain('LIMIT $7');
  expect(params).toEqual([...filters, startTime, id, 50]);
});

it.each([
  { afterId: id }, { afterStart: startTime }, { afterId: id, afterStart: 'not-a-date' },
  { afterId: 'invalid', afterStart: startTime },
])('rejects invalid or incomplete pagination before querying %o', async args => {
  const url = new URL('http://localhost/api/worklists/slots-for-booking');
  Object.entries(args).forEach(([key, value]) => url.searchParams.set(key, value));
  expect((await GET(new NextRequest(url))).status).toBe(400);
  expect(query).not.toHaveBeenCalled();
});

it('keeps bounded, unpaged requests and their response unchanged', async () => {
  const appointment = { id, startTime: new Date(startTime), state: 'free' };
  query.mockResolvedValueOnce({ rows: [appointment] });
  const response = await GET(new NextRequest('http://localhost/api/worklists/slots-for-booking?windowEnd=2027-02-01'));
  expect(query.mock.calls[0][0]).toContain('ats.start_time as "startTime"');
  expect(query.mock.calls[0][1]).toEqual(['work', 30, '2027-02-01', 20]);
  expect(await response.json()).toMatchObject({
    slots: [{ id, startTime: appointment.startTime.toISOString() }],
    queryEcho: { windowEndISO: '2027-02-01', nearestFree: false },
  });
});
