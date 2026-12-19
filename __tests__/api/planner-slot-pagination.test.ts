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

it('resolves a linked opening by ID with the ordinary pool, doctor, date and overlap guards', async () => {
  vi.stubGlobal('fetch', (url: string) => GET(new NextRequest('http://localhost' + url)));
  const slotId = 'c0d0e58c-63da-466e-a014-50c7b5c405e3';
  const slot = { id: slotId, state: 'free', startTime, durationMinutes: 10 };
  query.mockResolvedValueOnce({ rows: [slot] });
  const search = { from: '2027-01-09', readOnly: true, includeShorter: true, slotId };
  expect(await fetchPlannerSlots(visit, new AbortController().signal, search)).toEqual([slot]);
  const [sql, params] = query.mock.calls[0];
  expect(sql).toContain("ats.state = 'free' AND ats.start_time > CURRENT_TIMESTAMP");
  expect(sql).toContain("ats.status = 'available'");
  expect(sql).toContain('reserved.user_id = ats.user_id');
  expect(sql).toContain('ats.id = $3::uuid');
  expect(sql).toContain('ats.user_id = $5');
  expect(params).toEqual(['work', 1, slotId, search.from, id, 50]);
});

it('rejects a malformed slot link without falling back to a general search', async () => {
  const res = await GET(new NextRequest('http://localhost/api/worklists/slots-for-booking?slotId=bad'));
  expect(res.status).toBe(400);
  expect(query).not.toHaveBeenCalled();
});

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
  const filters = ['work', 45, '2027-01-09', id];
  expect(query.mock.calls[0][1]).toEqual([...filters, 50]);
  expect(query.mock.calls[0][0]).toContain('to_json(ats.start_time)');
  expect(query.mock.calls[0][0]).toContain("ats.start_time >= ($3::date::timestamp AT TIME ZONE 'Europe/Budapest')");
  expect(query.mock.calls[0][0]).toContain('ORDER BY ats.start_time ASC, ats.id ASC');
  const [sql, params] = query.mock.calls[1];
  expect(sql).toContain('(ats.start_time, ats.id) > ($5::timestamptz, $6::uuid)');
  expect(sql).toContain('ORDER BY ats.start_time ASC, ats.id ASC');
  expect(sql).toContain('LIMIT $7');
  expect(params).toEqual([...filters, startTime, id, 50]);
});

it('keeps the previous appointment end and chosen duration filter across manual search pages', async () => {
  vi.stubGlobal('fetch', (url: string) => GET(new NextRequest('http://localhost' + url)));
  const search = { from: '2027-01-08T09:30:00+01:00', includeShorter: true };
  const signal = new AbortController().signal;
  query.mockResolvedValue({ rows: [] });
  await fetchPlannerSlots(visit, signal, search);
  await fetchMorePlannerSlots(visit, { id, startTime }, signal, search);
  await fetchPlannerSlots({ ...visit, status: 'booked' }, signal, search);
  expect(query.mock.calls.map(([, params]) => params)).toEqual([
    ['work', 1, search.from, id, 50],
    ['work', 1, search.from, id, startTime, id, 50],
    ['work', 45, search.from, id, 50],
  ]);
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

it('covers the entire Budapest day on a bounded search even when the clocks change', async () => {
  const appointment = { id, startTime: new Date('2027-03-28T21:59:00Z'), state: 'free' };
  query.mockResolvedValueOnce({ rows: [appointment] });
  const day = '2027-03-28';
  const response = await GET(new NextRequest(`http://localhost/api/worklists/slots-for-booking?windowStart=${day}&windowEnd=${day}`));
  const [sql, params] = query.mock.calls[0];
  expect(sql).toContain('ats.start_time as "startTime"');
  expect(sql).toContain("ats.start_time >= ($3::date::timestamp AT TIME ZONE 'Europe/Budapest')");
  expect(sql).toContain("ats.start_time < (($4::date + 1)::timestamp AT TIME ZONE 'Europe/Budapest')");
  expect(params).toEqual(['work', 30, day, day, 20]);
  expect(await response.json()).toMatchObject({
    slots: [{ id, startTime: appointment.startTime.toISOString() }],
    queryEcho: { windowStartISO: day, windowEndISO: day, nearestFree: false },
  });
});

it.each([true, false])('keeps exact timestamp bounds for manual searches, nearestFree=%s', async nearestFree => {
  const windowEnd = '2027-01-15T16:30:00Z';
  const search = new URLSearchParams({ windowStart: startTime, windowEnd, nearestFree: nearestFree ? '1' : '0' });
  query.mockResolvedValueOnce({ rows: [] });
  const response = await GET(new NextRequest('http://localhost/api/worklists/slots-for-booking?' + search));
  const [sql, params] = query.mock.calls[0];
  expect(sql).toContain('ats.start_time > CURRENT_TIMESTAMP');
  expect(sql).toContain('ats.start_time >= $3::timestamptz');
  if (nearestFree) expect(sql).not.toContain('ats.start_time <');
  else expect(sql).toContain('ats.start_time <= $4::timestamptz');
  expect(params).toEqual(['work', 30, startTime, ...(nearestFree ? [] : [windowEnd]), 20]);
  expect(await response.json()).toMatchObject({
    queryEcho: { windowStartISO: startTime, windowEndISO: nearestFree ? null : windowEnd, nearestFree },
  });
});

it.each([
  'nearestFree=1&windowStart=2027-02-29', 'windowEnd=2027-04-31', 'windowStart=0000-01-01', 'windowStart=not-a-date',
])('rejects invalid calendar bounds before querying %s', async search => {
  const response = await GET(new NextRequest('http://localhost/api/worklists/slots-for-booking?' + search));
  expect(response.status).toBe(400);
  expect(query).not.toHaveBeenCalled();
});
