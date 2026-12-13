import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { POST as patientPost } from '@/app/api/messages/route';
import { POST as doctorPost } from '@/app/api/doctor-messages/route';

const { save, emit, email, push, auth } = vi.hoisted(() => ({
  save: vi.fn(), emit: vi.fn(), email: vi.fn(), push: vi.fn(),
  auth: { userId: 'doctor', role: 'admin', email: 'doctor@example.invalid' },
}));
vi.mock('@/lib/db', () => ({
  getDbPool: () => ({ query: async () => ({ rows: [{ id: 'target', email: 'target@example.invalid', active: true }] }) }),
}));
vi.mock('@/lib/auth-server', () => ({ verifyAuth: async () => auth, requireAuth: async () => auth }));
vi.mock('@/lib/patient-portal-server', () => ({ verifyPatientPortalSession: async () => null }));
vi.mock('@/lib/api/rate-limit', () => ({ checkRateLimitAsync: async () => ({ allowed: true }) }));
vi.mock('@/lib/legal/patient-data-access-log', () => ({ maybeLogPatientAccess: vi.fn() }));
vi.mock('@/lib/activity', () => ({ logActivityWithAuth: vi.fn() }));
vi.mock('@/lib/communication', () => ({
  sendMessage: save, getPatientForNotification: async () => ({ email: 'target@example.invalid' }),
}));
vi.mock('@/lib/doctor-communication', () => ({
  sendDoctorMessage: save,
  getGroupParticipants: async () => ['doctor', 'a', 'b', 'c'].map(userId => ({ userId })),
}));
vi.mock('@/lib/socket-server', () => ({ emitNewDoctorMessage: emit, emitNewMessage: emit }));
vi.mock('@/lib/email', () => ({ sendNewMessageNotification: email, sendDoctorMessageNotification: email }));
vi.mock('@/lib/push-notifications', () => ({ sendPushNotification: push }));

let now: number;
beforeEach(() => {
  vi.resetAllMocks();
  now = 1;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  save.mockImplementation(async () => { now += 10; return { id: 'message' }; });
  email.mockImplementation(async () => { now += 80; });
  push.mockImplementation(async () => { now += 40; });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe.each([
  { name: 'patient', target: { patientId: '11111111-2222-4333-8444-555555555555' }, post: patientPost, count: 1 },
  { name: 'doctor', target: { recipientId: 'a' }, post: doctorPost, count: 1 },
  { name: 'group', target: { groupId: 'group' }, post: doctorPost, count: 3 },
])('chat POST $name', ({ name, target, post, count }) => {
  const request = () => new NextRequest('http://localhost/api/messages', {
    method: 'POST', body: JSON.stringify({ ...target, message: 'Hello' }),
  });

  it.each(['false', 'true'])('emits before notifications and measures only synchronous transport (queue=%s)', async (mode) => {
    vi.stubEnv('CHAT_NOTIFICATION_OUTBOX', mode);
    const queued = mode === 'true';
    const calls = queued ? 0 : count;
    const response = await post(request());
    expect(response.status).toBe(200);
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ queueNotifications: queued }));
    expect(emit).toHaveBeenCalledTimes(1);
    if (name === 'group') {
      expect(emit).toHaveBeenCalledWith(expect.objectContaining({ recipientUserIds: ['doctor', 'a', 'b', 'c'] }));
    }
    expect(email).toHaveBeenCalledTimes(calls);
    // A tesztadatbázis azonos e-maillel aktív munkatársat is visszaad.
    const staffPushes = name === 'patient' ? 0 : calls;
    expect(push).toHaveBeenCalledTimes(staffPushes);
    if (!queued) expect(emit).toHaveBeenCalledBefore(email);
    expect(response.headers.get('Server-Timing')).toBe(
      'save;dur=10.0, socket;dur=0.0, notifications;dur=' + (80 * calls + 40 * staffPushes).toFixed(1),
    );
  });

  it('does not repeat socket delivery or fallback notifications on idempotent retries', async () => {
    vi.stubEnv('CHAT_NOTIFICATION_OUTBOX', 'false');
    save.mockResolvedValueOnce({ id: 'message', replayed: true });
    expect((await post(request())).status).toBe(200);
    expect(emit).not.toHaveBeenCalled();
    expect(email).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
  });
});
