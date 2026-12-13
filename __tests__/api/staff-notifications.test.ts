import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from '@/app/api/notifications/route';
import { requireAuth } from '@/lib/auth-server';

const query = vi.fn();
vi.mock('@/lib/db', () => ({ getDbPool: () => ({ query }) }));
vi.mock('@/lib/auth-server', () => ({ requireAuth: vi.fn() }));
vi.mock('@/lib/legal/patient-data-access-log', () => ({ maybeLogPatientAccess: vi.fn() }));
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn() } }));

const viewer = {
  userId: '00000000-0000-4000-8000-000000000001',
  email: 'doctor@example.test',
  role: 'fogpótlástanász' as const,
};
const request = () => new NextRequest('http://localhost/api/notifications?userId=other&role=admin&limit=999');
const date = new Date('2026-04-03T08:00:00Z');
const task = {
  id: 'task-1', kind: 'task', title: '  Visszahívás  ', count: 1, unread: false,
  created_at: date, due_at: date, task_type: 'manual',
};

beforeEach(() => {
  query.mockReset();
  vi.mocked(requireAuth).mockResolvedValue(viewer);
});

describe('GET /api/notifications', () => {
  it('requires a staff session before querying', async () => {
    vi.mocked(requireAuth).mockRejectedValueOnce({ status: 401, message: 'Unauthorized' });
    expect((await GET(request())).status).toBe(401);
    expect(query).not.toHaveBeenCalled();
  });

  it('uses the session, serves private uncached results, and returns only notification fields', async () => {
    query.mockResolvedValueOnce({ rows: [{
      ...task, email: viewer.email, message: 'body', description: 'details', taj: '123456789',
    }] });
    const res = await GET(request());
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(query).toHaveBeenCalledTimes(1);
    expect(query).toHaveBeenCalledWith(expect.stringContaining('m.recipient_doctor_id'), [viewer.userId, 16, 0, false]);
    await expect(res.json()).resolves.toEqual({
      items: [{
        id: task.id, kind: 'task', title: 'Visszahívás', count: 1, unread: false,
        createdAt: date.toISOString(), dueAt: date.toISOString(), taskType: 'manual',
      }],
      more: { task: false, patient: false, doctor: false, appointment: false },
    });
  });

  it('does not use contact details as display names or expose extra thread fields', async () => {
    const thread = { created_at: date, count: 3, unread: true, message: 'body', sender_email: 'user@example.test' };
    query.mockResolvedValueOnce({ rows: [
      { ...thread, id: 'colleague', kind: 'doctor', title: 'user@example.test' },
      { ...thread, id: 'group:42', kind: 'doctor', title: null },
      { ...thread, id: 'patient', kind: 'patient', title: 'Beteg (123-456-789)' },
      { ...task, title: 'Jóváhagyás user@example.test' },
    ] });
    const { items } = await (await GET(request())).json();
    expect(items.map((item: { title: string }) => item.title))
      .toEqual(['Munkatárs', 'Csoportos beszélgetés', 'Beteg', 'Feladat']);
    expect(items[1]).toEqual({
      id: 'group:42', kind: 'doctor', title: 'Csoportos beszélgetés', count: 3, unread: true,
      createdAt: date.toISOString(), dueAt: null,
    });
  });

  it('returns an empty result without suggesting more notifications', async () => {
    query.mockResolvedValueOnce({ rows: [] });
    await expect((await GET(request())).json()).resolves.toEqual({
      items: [], more: { task: false, patient: false, doctor: false, appointment: false },
    });
  });
});
