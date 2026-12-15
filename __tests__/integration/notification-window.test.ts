import { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ensureAdminNotificationQueueSchema } from '@/lib/email/notification-queue-schema';
import { queueAdminNotification, sendAdminDailySummary } from '@/lib/email/admin-notification-queue';
import { deferOwnerNotification } from '@/lib/email/deferred-notifications';
import { NOTIFICATION_OWNER_EMAIL as owner } from '@/lib/notification-window';

const send = vi.hoisted(() => vi.fn());
vi.mock('@/lib/email/config', () => ({ sendEmail: send }));
vi.mock('@/lib/db', () => ({ getDbPool: () => pool }));

// Separate search path: a test delivery must never drain another suite's queue.
const schema = 'quiet_' + process.pid;
const pool = new Pool({ connectionString: process.env.DATABASE_URL, options: '-c search_path=' + schema });
const other = 'other@example.org';
const at = (time: string) => vi.setSystemTime(new Date(time + '+01:00'));
const pending = async () => (await pool.query(
  'SELECT pending_for FROM admin_notification_queue WHERE processed = FALSE ORDER BY id'
)).rows.map(row => row.pending_for);

beforeAll(async () => {
  await pool.query(`CREATE SCHEMA ${schema}`);
  await pool.query("CREATE TABLE users (email text, role text DEFAULT 'admin', active boolean DEFAULT true)");
  await ensureAdminNotificationQueueSchema();
});
afterAll(async () => {
  await pool.query(`DROP SCHEMA ${schema} CASCADE`);
});
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  at('2026-12-18T10:00:00');
  vi.stubEnv('SMTP_REPLY_TO', 'Admin <' + owner.toUpperCase() + '>');
  vi.stubEnv('ADMIN_NOTIFICATION_IMMEDIATE', 'false');
  vi.stubEnv('ADMIN_NOTIFICATION_IMMEDIATE_EXTRA', '');
  vi.stubEnv('ADMIN_NOTIFICATION_BATCH_INTERVAL_HOURS', '3');
  send.mockReset();
  await pool.query('TRUNCATE users, admin_notification_queue');
  await pool.query('UPDATE admin_notification_batch_state SET last_sent_at = NULL, last_owner_sent_at = NULL');
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe('személyes értesítések összegyűjtése', () => {
  it('az azonnali és kézi küldés is vár, a nyitás utáni első futás mindent egyszer összesít', async () => {
    vi.stubEnv('ADMIN_NOTIFICATION_IMMEDIATE', 'true');
    await queueAdminNotification('register', 'Új kolléga');
    await deferOwnerNotification('mail_message');
    await deferOwnerNotification('push_critical_feedback', 'daily');
    await deferOwnerNotification('push_critical_feedback', 'daily');
    expect((await sendAdminDailySummary({ bypassMinInterval: true })).reason).toBe('quiet_hours');
    expect(await pending()).toEqual(['all', 'personal', 'personal']);
    expect(send).not.toHaveBeenCalled();
    await pool.query("UPDATE admin_notification_queue SET created_at = '2026-12-18T10:00+01'");
    await pool.query("UPDATE admin_notification_batch_state SET last_owner_sent_at = '2026-12-17T15:40+01'");
    vi.stubEnv('ADMIN_NOTIFICATION_BATCH_INTERVAL_HOURS', '999');
    at('2027-01-04T08:03:00');
    await Promise.all([sendAdminDailySummary(), sendAdminDailySummary()]);
    expect(send).toHaveBeenCalledOnce();
    const mail = send.mock.calls[0][0];
    expect(mail.to).toEqual([owner]);
    expect(mail.text).toContain('Új kolléga');
    expect(mail.text).toContain('Üzenet érkezett × 1');
    expect(mail.text).toContain('Lezáratlan kritikus visszajelzések × 1');
    expect(mail.html).toContain('Személyes értesítések');
    expect(mail.html).toContain('/messages"');
    expect(mail.html).toContain('/admin#feedback-log"');
    expect(await pending()).toEqual([]);
    expect((await sendAdminDailySummary()).sent).toBe(false);
  });

  it('a hétvége után egyetlen e-mail készül a csak pushból álló sorról adminjog nélkül is', async () => {
    vi.stubEnv('SMTP_REPLY_TO', '');
    await pool.query('INSERT INTO users (email) VALUES ($1)', [other]);
    at('2027-01-08T16:00:00');
    await deferOwnerNotification('push_task');
    at('2027-01-09T10:00:00');
    await sendAdminDailySummary({ bypassMinInterval: true });
    at('2027-01-11T07:59:59');
    await sendAdminDailySummary();
    expect(send).not.toHaveBeenCalled();
    at('2027-01-11T08:00:00');
    await sendAdminDailySummary();
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0][0].to).toEqual([owner]);
    expect(send.mock.calls[0][0].html).toContain('/tasks"');
    expect(await pending()).toEqual([]);
  });

  it('a többi admin külön megkapja a közös tételeket, a személyes értesítések nélkül', async () => {
    await pool.query('INSERT INTO users (email) VALUES ($1), ($2)', [owner, other]);
    vi.stubEnv('ADMIN_NOTIFICATION_IMMEDIATE_EXTRA', 'register');
    await queueAdminNotification('register', 'Új kolléga');
    await queueAdminNotification('login', 'Belépés');
    await deferOwnerNotification('push_task');
    await sendAdminDailySummary();
    expect(send.mock.calls.map(([mail]) => mail.to)).toEqual([[other], [other]]);
    expect(send.mock.calls[1][0].text).not.toContain('Teendő');
    expect(await pending()).toEqual(['owner', 'owner', 'personal']);
    at('2027-01-04T08:00:00');
    expect(await sendAdminDailySummary()).toMatchObject({ sent: true, count: 3 });
    expect(send.mock.calls[2][0].to).toEqual([owner]);
    expect(send.mock.calls[2][0].text).toContain('Teendő');
    expect(await pending()).toEqual([]);
  });

  it('SMTP-hiba esetén csak a sikertelen címzettnek próbálkozik újra', async () => {
    await pool.query('INSERT INTO users (email) VALUES ($1)', [other]);
    await queueAdminNotification('register', 'Új kolléga');
    at('2027-01-04T08:00:00');
    send.mockRejectedValueOnce(new Error('SMTP failure'));
    await expect(sendAdminDailySummary()).rejects.toThrow('SMTP failure');
    expect(await pending()).toEqual(['owner']);
    await sendAdminDailySummary();
    expect(send.mock.calls.map(([mail]) => mail.to)).toEqual([[owner], [other], [owner]]);
    expect(await pending()).toEqual([]);
  });

  it('munkaidőben is megmarad a gyakorisági korlát, tesztüzemben nem ürül ki a sor', async () => {
    at('2027-01-04T10:00:00');
    await queueAdminNotification('login', 'Belépés');
    await pool.query("UPDATE admin_notification_queue SET created_at = '2027-01-04T09:00+01'");
    await pool.query("UPDATE admin_notification_batch_state SET last_owner_sent_at = '2027-01-04T08:00+01'");
    expect((await sendAdminDailySummary()).reason).toBe('throttled');
    expect(send).not.toHaveBeenCalled();
    send.mockImplementationOnce(async ({ onSkipped }) => onSkipped('dry_run'));
    expect((await sendAdminDailySummary({ bypassMinInterval: true })).reason).toBe('dry_run');
    expect(await pending()).toEqual(['all']);
    at('2027-01-04T11:00:00');
    expect((await sendAdminDailySummary()).sent).toBe(true);
    expect(await pending()).toEqual([]);
  });
});
