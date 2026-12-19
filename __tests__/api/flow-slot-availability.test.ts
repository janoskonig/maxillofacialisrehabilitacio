import { NextRequest } from 'next/server';
import { afterEach, expect, it, vi } from 'vitest';
import { GET } from '@/app/api/worklists/slots-for-booking/route';
import { GET as calendar } from '@/app/api/appointments/calendar/route';
import { SQL_APPOINTMENT_ACTIVE_STATUS_FRAGMENT } from '@/lib/active-appointment';

const { query } = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock('@/lib/db', () => ({ getDbPool: () => ({ query }) }));
vi.mock('@/lib/api/route-handler', () => ({
  roleHandler: (_roles: unknown, handler: unknown) => handler,
  authedHandler: (handler: (req: NextRequest, context: unknown) => Response) =>
    (req: NextRequest) => handler(req, { auth: { role: 'fogpótlástanász', email: 'me@example.test' } }),
}));

afterEach(() => query.mockReset());

async function lookup(search: string) {
  query.mockResolvedValueOnce({ rows: [] });
  const res = await GET(new NextRequest('http://localhost/api/worklists/slots-for-booking?' + search));
  expect(res.status).toBe(200);
  expect(query).toHaveBeenCalledOnce();
  const [sql, params] = query.mock.calls[0];
  return { sql: sql as string, params };
}

it('filters active bookings across episodes for each slot owner, keeping pending offers and ignoring rejections', async () => {
  const { sql } = await lookup('readOnly=1');
  expect(sql).toContain('NOT EXISTS');
  expect(sql).toContain('JOIN appointments a ON a.time_slot_id = reserved.id');
  expect(sql).toContain('reserved.user_id = ats.user_id');
  expect(sql).toContain(SQL_APPOINTMENT_ACTIVE_STATUS_FRAGMENT);
  expect(sql).toContain("a.approval_status IS DISTINCT FROM 'rejected'");
  expect(sql).not.toMatch(/episode_id|patient_id|FOR UPDATE/i);
});

it('uses half-open intervals and the current slot time before limiting each simulation page', async () => {
  const id = '987c8a07-467a-402d-81df-976f282d3890';
  const after = '2027-01-11T09:00:00.123456Z';
  const { sql, params } = await lookup(
    `simulation=1&pool=control&durationMinutes=45&providerId=${id}&afterStart=${after}&afterId=${id}&limit=50`
  );
  expect(sql).toContain('reserved.start_time < ats.start_time + make_interval(mins => COALESCE(ats.duration_minutes, 30))');
  expect(sql).toContain('ats.start_time < GREATEST(');
  expect(sql).toContain('WHEN a.start_time = reserved.start_time THEN a.end_time');
  expect(sql).toContain('reserved.start_time + make_interval(mins => COALESCE(reserved.duration_minutes, a.duration_minutes, 30))');
  expect(sql).toContain('(ats.start_time, ats.id) > ($4::timestamptz, $5::uuid)');
  expect(sql).toContain('LIMIT $6');
  expect(params).toEqual(['control', 1, id, after, id, 50]);
});

it('uses the default slot length if no minimum duration was requested', async () => {
  const { sql, params } = await lookup('simulation=1&durationMinutes=0');
  expect(sql).toContain('COALESCE(ats.duration_minutes, 30)');
  expect(params).toEqual(['work', 1, 20]);
});

it('retains the requested visit length for actual booking requests', async () => {
  const { sql, params } = await lookup('durationMinutes=90');
  expect(sql).toContain('ats.duration_minutes >= $2');
  expect(params).toEqual(['work', 90, 20]);
});

it.each(['', 'simulation=0'])('keeps ordinary slot lookups unchanged (%s)', async search => {
  const { sql, params } = await lookup(search);
  expect(sql).not.toContain('JOIN appointments');
  expect(sql).not.toContain('NOT EXISTS');
  expect(params).toEqual(['work', 30, 20]);
});

it('applies the same overlap check to calendar openings within both clinician restrictions', async () => {
  query.mockResolvedValue({ rows: [] });
  const search = new URLSearchParams({
    startDate: '2027-01-03', endDate: '2027-01-10', includeAvailableSlots: 'true', dentistEmail: 'other@example.test',
  });
  const response = await calendar(new NextRequest('http://localhost/api/appointments/calendar?' + search));
  expect(response.status).toBe(200);
  expect(query).toHaveBeenCalledTimes(2);
  const [bookings, free] = query.mock.calls;
  expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  expect(bookings[0]).toContain('a.episode_id as "episodeId"');
  expect(bookings[0]).toContain('a.previous_start_time AS "previousStartTime"');
  expect(bookings[0]).toContain('AS "phaseLabels"');
  expect(bookings[0]).toContain('a.duration_minutes as "durationMinutes"');
  expect(bookings[0]).toContain('WHEN a.start_time = ats.start_time THEN a.end_time');
  expect(bookings[0]).toContain('ats.user_id as "providerId"');
  expect(free[0]).toContain('ats.user_id as "providerId"');
  expect(free[0]).toContain('ats.slot_purpose as "slotPurpose"');
  expect(bookings[0]).toContain('a.work_phase_id as "workPhaseId"');
  expect(free[0]).toContain("ats.state = 'free' AND ats.start_time > CURRENT_TIMESTAMP");
  expect(free[0]).toContain('reserved.user_id = ats.user_id');
  expect(free[0]).toContain('ats.user_id = (SELECT id FROM users WHERE email = $4)');
  expect(free[0]).toContain('u.email = $5');
  expect(free[1]).toEqual(['2027-01-03', '2027-01-10', 'available', 'me@example.test', 'other@example.test']);
  expect(query.mock.calls.every(([sql]) => sql.trim().startsWith('SELECT'))).toBe(true);
});
