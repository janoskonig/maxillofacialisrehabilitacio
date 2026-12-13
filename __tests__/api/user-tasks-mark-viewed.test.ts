import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/user-tasks/mark-viewed/route';
import { requireAuth } from '@/lib/auth-server';
import { markOpenStaffTasksViewed } from '@/lib/user-tasks';

vi.mock('@/lib/auth-server', () => ({ requireAuth: vi.fn() }));
vi.mock('@/lib/legal/patient-data-access-log', () => ({ maybeLogPatientAccess: vi.fn() }));
vi.mock('@/lib/user-tasks', () => ({ markOpenStaffTasksViewed: vi.fn() }));

const viewer = {
  userId: '00000000-0000-4000-8000-000000000001',
  email: 'doctor@example.test',
  role: 'fogpótlástanász' as const,
};
const taskId = '00000000-0000-4000-8000-000000000002';
const request = (query = '') => new NextRequest(
  `http://localhost/api/user-tasks/mark-viewed${query}`, { method: 'POST' },
);

beforeEach(() => {
  vi.mocked(markOpenStaffTasksViewed).mockReset();
  vi.mocked(requireAuth).mockResolvedValue(viewer);
});

describe('POST /api/user-tasks/mark-viewed', () => {
  it('keeps the existing full-list behavior when taskId is absent', async () => {
    vi.mocked(markOpenStaffTasksViewed).mockResolvedValueOnce(3);
    const res = await POST(request());
    expect(res.status).toBe(200);
    expect(markOpenStaffTasksViewed).toHaveBeenCalledWith(viewer.userId, undefined);
    await expect(res.json()).resolves.toEqual({ success: true, updated: 3 });
  });

  it('restricts a linked task to the signed-in user', async () => {
    vi.mocked(markOpenStaffTasksViewed).mockResolvedValueOnce(1);
    const res = await POST(request(`?taskId=${taskId}&userId=other`));
    expect(res.status).toBe(200);
    expect(markOpenStaffTasksViewed).toHaveBeenCalledWith(viewer.userId, taskId);
    await expect(res.json()).resolves.toEqual({ success: true, updated: 1 });
  });

  it.each(['?taskId', '?taskId=', '?taskId=%20', '?taskId=bad', `?taskId=${taskId}&taskId=${taskId}`])(
    'rejects %s without marking any tasks', async (query) => {
      expect((await POST(request(query))).status).toBe(400);
      expect(markOpenStaffTasksViewed).not.toHaveBeenCalled();
    },
  );
});
