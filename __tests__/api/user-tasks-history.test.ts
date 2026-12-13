import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from '@/app/api/user-tasks/route';
import { requireAuth } from '@/lib/auth-server';
import { listOpenTasksForStaff, listRecentlyCompletedTasksForStaff, type UserTaskRow } from '@/lib/user-tasks';

vi.mock('@/lib/auth-server', () => ({ requireAuth: vi.fn() }));
vi.mock('@/lib/legal/patient-data-access-log', () => ({ maybeLogPatientAccess: vi.fn() }));
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn() } }));
vi.mock('@/lib/consilium', () => ({}));
vi.mock('@/lib/db', () => ({}));
vi.mock('@/lib/user-tasks', () => ({
  listOpenTasksForStaff: vi.fn(),
  listRecentlyCompletedTasksForStaff: vi.fn(),
}));

const viewer = {
  userId: '00000000-0000-4000-8000-000000000001',
  email: 'admin@example.test',
  role: 'admin' as const,
};
const other = '00000000-0000-4000-8000-000000000002';
const request = (query = '') => new NextRequest('http://localhost/api/user-tasks' + query);

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(requireAuth).mockResolvedValue(viewer);
  vi.mocked(listOpenTasksForStaff).mockResolvedValue([]);
});

describe('GET /api/user-tasks', () => {
  it.each(['', '?status=open'])('keeps the personal open list by default (%s)', async query => {
    const response = await GET(request(query));
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.json()).toEqual({ success: true, tasks: [] });
    expect(listOpenTasksForStaff).toHaveBeenCalledWith(viewer.userId);
    expect(listRecentlyCompletedTasksForStaff).not.toHaveBeenCalled();
  });

  it('only reads the signed-in assignee’s history even for admins and returns the completion time', async () => {
    const task: UserTaskRow = {
      id: '00000000-0000-4000-8000-000000000003',
      title: 'Teendő',
      taskType: 'manual',
      assigneeKind: 'staff',
      assigneeUserId: viewer.userId,
      assigneePatientId: null,
      createdByUserId: other,
      patientId: null,
      patientName: null,
      sourceMessageId: null,
      sourceDoctorMessageId: null,
      status: 'done',
      description: null,
      metadata: { source: 'manual' },
      dueAt: null,
      viewedAt: null,
      createdAt: new Date('2026-03-01T10:00:00Z'),
      completedAt: new Date('2026-03-02T10:00:00Z'),
    };
    vi.mocked(listRecentlyCompletedTasksForStaff).mockResolvedValue([task]);
    const response = await GET(request(`?status=done&userId=${other}&assigneeUserId=${other}`));
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(listRecentlyCompletedTasksForStaff).toHaveBeenCalledWith(viewer.userId);
    expect(listOpenTasksForStaff).not.toHaveBeenCalled();
    const { tasks } = await response.json();
    expect(tasks).toMatchObject([{
      id: task.id, status: 'done', metadata: task.metadata, completedAt: '2026-03-02T10:00:00.000Z',
    }]);
    expect(tasks[0]).not.toHaveProperty('createdByUserId');
    expect(tasks[0]).not.toHaveProperty('assigneeUserId');
    expect(tasks[0]).not.toHaveProperty('assigneePatientId');
  });

  it('requires authentication before reading any history', async () => {
    vi.mocked(requireAuth).mockRejectedValue({ status: 401, message: 'Nincs jogosultság' });
    expect((await GET(request('?status=done'))).status).toBe(401);
    expect(listRecentlyCompletedTasksForStaff).not.toHaveBeenCalled();
    expect(listOpenTasksForStaff).not.toHaveBeenCalled();
  });
});
