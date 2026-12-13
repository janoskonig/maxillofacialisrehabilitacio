// @vitest-environment node
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/notifications/appointments/[id]/route';
import { requireRole } from '@/lib/auth-server';

const query = vi.fn();
vi.mock('@/lib/db', () => ({ getDbPool: () => ({ query }) }));
vi.mock('@/lib/auth-server', () => ({ requireRole: vi.fn() }));
vi.mock('@/lib/legal/patient-data-access-log', () => ({ maybeLogPatientAccess: vi.fn() }));
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn() } }));

const viewer = {
  userId: '00000000-0000-4000-8000-000000000001',
  email: 'doctor@example.test',
  role: 'fogpótlástanász' as const,
};
const id = '00000000-0000-4000-8000-000000000002';
const now = '2026-03-29T00:00:00.000Z';
const future = '2026-03-29T04:30:00+02:00';

function send(body: unknown, notificationId = id, headers: Record<string, string> = {}) {
  const request = new NextRequest(`http://localhost/api/notifications/appointments/${notificationId}?userId=other`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  return POST(request, { params: { id: notificationId } });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(now));
  vi.mocked(requireRole).mockReset().mockResolvedValue(viewer);
  query.mockReset().mockResolvedValue({ rowCount: 1 });
});
afterEach(() => { vi.useRealTimers(); });

describe('POST /api/notifications/appointments/[id]', () => {
  it.each([401, 403])('rejects unauthorized actions (%i) before touching the notification', async status => {
    vi.mocked(requireRole).mockRejectedValueOnce({ status, message: 'Hozzáférés megtagadva' });
    const res = await send({ action: 'seen' });
    expect(res.status).toBe(status);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(query).not.toHaveBeenCalled();
  });

  it.each(['seen', 'clear'])('marks only the active recipient’s notification as seen and clears any reminder (%s)', async action => {
    const res = await send({ action });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    await expect(res.json()).resolves.toEqual({ success: true });
    const roles = ['admin', 'fogpótlástanász', 'technikus', 'beutalo_orvos'];
    expect(requireRole).toHaveBeenCalledWith(expect.anything(), roles);
    expect(query).toHaveBeenCalledTimes(1);
    const [sql, values] = query.mock.calls[0];
    expect(sql).toContain('UPDATE public.staff_appointment_notifications');
    expect(sql).toContain('seen_at = statement_timestamp(), remind_at = $3::timestamptz');
    expect(sql).toContain('n.id = $1::uuid AND n.user_id = $2::uuid');
    expect(sql).toContain('u.id = n.user_id AND u.active IS TRUE AND u.role = ANY($4::text[])');
    expect(values).toEqual([id, viewer.userId, null, roles]);
  });

  it('accepts a future instant behind the deployment proxy and preserves the offset', async () => {
    const res = await send({ action: 'remind', remindAt: future }, id, {
      origin: 'https://rehabilitacios-protetika.hu',
      'x-forwarded-proto': 'https',
      'x-forwarded-host': 'rehabilitacios-protetika.hu',
    });
    expect(res.status).toBe(200);
    expect(query.mock.calls[0][1].slice(0, 3)).toEqual([id, viewer.userId, '2026-03-29T02:30:00.000Z']);
  });

  it('does not disclose whether a notification belongs to someone else', async () => {
    query.mockResolvedValueOnce({ rowCount: 0 });
    const res = await send({ action: 'remind', remindAt: future });
    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toEqual({ error: 'Az értesítés nem található.' });
  });

  it('refuses cross-origin and non-JSON requests', async () => {
    expect((await send({ action: 'seen' }, id, { origin: 'https://other.example' })).status).toBe(403);
    expect((await send({ action: 'seen' }, id, { 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    expect((await send({ action: 'clear' }, id, { 'Content-Type': 'text/plain' })).status).toBe(415);
    expect(query).not.toHaveBeenCalled();
  });

  it('rejects a malformed notification id', async () => {
    expect((await send({ action: 'seen' }, 'malformed')).status).toBe(400);
    expect(query).not.toHaveBeenCalled();
  });

  it.each([
    '{', null, [[]], {}, { action: 'delete' }, { action: 'seen', userId: 'other' },
    { action: 'clear', remindAt: future }, { action: 'remind' }, { action: 'remind', remindAt: null },
    { action: 'remind', remindAt: '2026-04-31T12:00:00Z' },
    { action: 'remind', remindAt: '2026-04-08T12:00:00' },
    { action: 'remind', remindAt: '2026-04-08T12:00:00+25:00' },
    { action: 'remind', remindAt: '2026-03-28T23:59:59Z' },
    { action: 'remind', remindAt: now },
  ])('refuses invalid or stale input %j without changing the existing reminder', async body => {
    expect((await send(body)).status).toBe(400);
    expect(query).not.toHaveBeenCalled();
  });
});
