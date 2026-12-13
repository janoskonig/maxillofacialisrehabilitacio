import { afterEach, expect, it, vi } from 'vitest';

const { sendNotification, query } = vi.hoisted(() => ({ sendNotification: vi.fn(), query: vi.fn() }));
vi.mock('web-push', () => ({ default: { setVapidDetails: vi.fn(), sendNotification } }));
vi.mock('@/lib/db', () => ({ getDbPool: () => ({ query }) }));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it('limits chat push waits and reports a provider timeout to the retry worker', async () => {
  vi.stubEnv('VAPID_PRIVATE_KEY', 'test');
  vi.stubEnv('VAPID_PUBLIC_KEY', 'test');
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
  const { sendPushNotification } = await import('@/lib/push-notifications');
  query.mockResolvedValueOnce({ rows: [{ endpoint: 'https://example.invalid/', p256dh: 'key', auth: 'test' }] });
  sendNotification.mockRejectedValueOnce(new Error('timeout'));
  const payload = { title: 'test', body: 'test', data: { type: 'message' as const } };
  const result = await sendPushNotification('staff', payload);
  expect(sendNotification).toHaveBeenCalledWith(expect.anything(), JSON.stringify(payload), { timeout: 10000 });
  expect(result).toMatchObject({ attempted: 1, failed: 1, sent: 0 });
});
