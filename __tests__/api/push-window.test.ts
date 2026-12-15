// @vitest-environment node
import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as criticalSummary } from '@/app/api/feedback/summary/cron/route';
import { POST as feedback } from '@/app/api/feedback/route';
import { NOTIFICATION_OWNER_EMAIL } from '@/lib/notification-window';
import { sendPushNotification, sendPushNotificationToMultiple } from '@/lib/push-notifications';

const m = vi.hoisted(() => {
  vi.stubEnv('VAPID_PUBLIC_KEY', 'test');
  vi.stubEnv('VAPID_PRIVATE_KEY', 'test');
  vi.stubEnv('GOOGLE_CALENDAR_SYNC_API_KEY', 'test');
  return {
    query: vi.fn(), send: vi.fn(), defer: vi.fn(), error: vi.fn(), info: vi.fn(),
  };
});
vi.mock('web-push', () => ({ default: { setVapidDetails: vi.fn(), sendNotification: m.send } }));
vi.mock('@/lib/db', () => ({
  getDbPool: () => ({ query: m.query, connect: async () => ({ query: m.query, release: vi.fn() }) }),
}));
vi.mock('@/lib/email/deferred-notifications', () => ({ deferOwnerNotification: m.defer }));
vi.mock('@/lib/logger', () => ({ logger: { error: m.error, info: m.info } }));

const payload = { title: 'Private', body: 'Private', tag: 'message-123', data: { type: 'message' as const } };
const cronUrl = 'https://test.local/api/feedback/summary/cron';
const cron = (query = '') => criticalSummary(new NextRequest(cronUrl + query, { headers: { 'x-api-key': 'test' } }));

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-18T10:00:00+01:00'));
  let processed = false;
  m.query.mockImplementation(async (sql: string, values: string[]) => {
    if (sql.includes('FROM push_subscriptions')) {
      if (values[0] === 'unsubscribed') return { rows: [] };
      const owner = values[0] === 'owner';
      const email = owner ? NOTIFICATION_OWNER_EMAIL : 'staff@example.test';
      return { rows: (owner ? ['phone', 'desktop'] : ['staff']).map(endpoint => ({ endpoint, email })) };
    }
    if (sql.includes('INSERT INTO feedback_critical_digest_state')) processed = true;
    if (sql.includes('AS already_sent')) return { rows: [{ already_sent: processed }] };
    if (sql.includes('AS critical_count')) return { rows: [{ critical_count: 2, new_24h: 1 }] };
    if (sql.includes('INSERT INTO feedback (')) return { rows: [{ id: 'ticket' }] };
    if (sql.includes('FROM users WHERE role')) return { rows: [{ id: 'owner' }] };
    return { rows: [] };
  });
});
afterEach(() => vi.useRealTimers());
afterAll(() => vi.unstubAllEnvs());

describe('push értesítési időablak', () => {
  it('16 órától csak az érintett címzett pushát gyűjti, több eszköznél is egyszer', async () => {
    vi.setSystemTime(new Date('2026-12-17T16:00:00+01:00'));
    const result = await sendPushNotificationToMultiple(['owner', 'staff', 'owner'], payload);
    expect(result).toMatchObject({ attempted: 1, sent: 1, deferred: 1, failed: 0 });
    expect(m.send).toHaveBeenCalledOnce();
    expect(m.send.mock.calls[0][0].endpoint).toBe('staff');
    expect(JSON.parse(m.send.mock.calls[0][1])).toEqual(payload);
    expect(m.send.mock.calls[0][2]).toEqual({ timeout: 10_000 });
    expect(m.defer).toHaveBeenCalledExactlyOnceWith('push_message', expect.stringMatching(/^[a-f0-9]{64}$/));
  });

  it('a küldéskor a szolgáltató és a böngésző ugyanazt a zárási időt kapja', async () => {
    vi.setSystemTime(new Date('2027-01-04T15:59:55.500+01:00'));
    const result = await sendPushNotification('owner', payload);
    expect(result).toMatchObject({ attempted: 2, sent: 2, deferred: 0 });
    for (const [, body, options] of m.send.mock.calls) {
      expect(JSON.parse(body)).toEqual({ ...payload, expiresAt: Date.parse('2027-01-04T16:00:00+01:00') });
      expect(options).toEqual({ timeout: 10_000, TTL: 4 });
    }
    expect(m.defer).not.toHaveBeenCalled();
  });

  it('feliratkozás nélkül nem gyűjt eseményt', async () => {
    expect(await sendPushNotification('unsubscribed', payload)).toMatchObject({ skipped: 1, deferred: 0 });
    expect(m.defer).not.toHaveBeenCalled();
    expect(m.send).not.toHaveBeenCalled();
  });

  it('az ünnepi szünet alatt az új ticket sorba állítása nem kézbesítési hiba', async () => {
    const response = await feedback(new NextRequest('https://test.local/api/feedback', {
      method: 'POST', body: JSON.stringify({ type: 'bug', description: 'Private' }),
    }));
    expect(response.status).toBe(201);
    expect(m.defer).toHaveBeenCalledExactlyOnceWith('push_feedback', expect.any(String));
    expect(m.send).not.toHaveBeenCalled();
    expect(m.error).not.toHaveBeenCalled();
  });

  it('a kritikus összesítő force módban is csak sorba kerül és a következő futás kihagyja', async () => {
    expect(await (await cron('?force=1')).json()).toMatchObject({
      success: true, sent: false, deferredRecipients: 1, deliveredSubscriptions: 0,
    });
    expect(await (await cron()).json()).toMatchObject({ reason: 'already_sent_today' });
    expect(m.defer).toHaveBeenCalledExactlyOnceWith('push_critical_feedback', expect.any(String));
    expect(m.send).not.toHaveBeenCalled();
    expect(m.error).not.toHaveBeenCalled();
  });

  it('sorba állítási hiba után újra próbálkozik, közvetlenül sosem küld', async () => {
    m.defer.mockRejectedValueOnce(new Error('queue unavailable'));
    expect(await (await cron()).json()).toMatchObject({ sent: false, reason: 'no_push_delivery' });
    expect(await (await cron()).json()).toMatchObject({ deferredRecipients: 1 });
    expect(m.send).not.toHaveBeenCalled();
  });
});
