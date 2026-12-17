import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { processChatNotification, startChatNotifications } from '@/lib/messaging/chat-notification-worker';
import { chatNotificationOutboxEnabled } from '@/lib/messaging/chat-notifications';

const { query, dryRun, patientEmail, doctorEmail, push } = vi.hoisted(() => ({
  query: vi.fn(), dryRun: vi.fn(), patientEmail: vi.fn(), doctorEmail: vi.fn(), push: vi.fn(),
}));
vi.mock('@/lib/db', () => ({ getDbPool: () => ({ query }) }));
vi.mock('@/lib/email', () => ({
  getBaseUrlForEmail: () => 'https://example.invalid',
  isEmailDryRun: dryRun,
  sendDoctorMessageNotification: doctorEmail,
  sendNewMessageNotification: patientEmail,
}));
vi.mock('@/lib/push-notifications', () => ({ sendPushNotification: push }));

const job = {
  id: 'job', lease_token: 'lease', channel: 'patient', medium: 'push',
  message_id: 'message', recipient_id: 'patient', attempts: 1,
};
const delivery = {
  sender_id: 'doctor', sender: 'Dr. K', sender_type: 'doctor',
  patient_id: 'patient', group_id: null, push_user: 'user',
  email: 'user@example.invalid', recipient: 'User', nem: null,
  message: 'Hello', subject: null,
};
const rows = (...rows: unknown[]) => ({ rows });
function claim(overrides = {}, target = {}) {
  query.mockResolvedValueOnce(rows({ ...job, ...overrides }))
    .mockResolvedValueOnce(rows({ ...delivery, ...target }));
}
function expectOutcome(status: string, delay = 0) {
  expect(query).toHaveBeenLastCalledWith(expect.stringContaining('WHERE id = $1 AND lease_token = $2'),
    ['job', 'lease', status, delay]);
}

beforeEach(() => {
  vi.resetAllMocks();
  dryRun.mockReturnValue(false);
  push.mockResolvedValue({ sent: 1, failed: 0 });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('chat notification outbox', () => {
  it('only enqueues new jobs with explicit opt-in, including during rollback', () => {
    for (const mode of [undefined, 'false', 'drain', 'true']) {
      vi.stubEnv('CHAT_NOTIFICATION_OUTBOX', mode);
      expect(chatNotificationOutboxEnabled()).toBe(mode === 'true');
    }
  });

  it('leaves queued notifications untouched during a clinical write stop', async () => {
    vi.stubEnv('PATIENT_CHART_READ_ONLY', 'true');
    expect(await processChatNotification()).toBe(false);
    expect(query).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
    expect(patientEmail).not.toHaveBeenCalled();
  });

  it('claims due jobs atomically and stops when the queue is empty', async () => {
    query.mockResolvedValueOnce(rows());
    expect(await processChatNotification()).toBe(false);
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0][0]).toContain('FOR UPDATE SKIP LOCKED');
    expect(query.mock.calls[0][0]).toContain('available_at <= now()');
  });

  it('refuses to start if a queue trigger is missing', async () => {
    query.mockResolvedValueOnce({ rowCount: 1 });
    await expect(startChatNotifications()).rejects.toThrow('sémája hiányos');
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('checks patient contact on email and never pushes a patient message to a staff device', async () => {
    claim({ medium: 'email' });
    await processChatNotification();
    expect(patientEmail).toHaveBeenCalledWith(
      delivery.email, 'User', null, 'Dr. K', 'doctor', null, 'Hello', 'https://example.invalid', 'patient',
    );
    expectOutcome('sent');
    claim();
    await processChatNotification();
    expect(push).not.toHaveBeenCalled();
    expectOutcome('skipped');
  });

  it.each([
    ['doctor', 'doctor', null, '/messages?tab=doctor-doctor&doctorId=doctor'],
    ['doctor', 'doctor', 'group', '/messages?tab=doctor-doctor&groupId=group'],
    ['patient', 'patient', null, '/messages?tab=doctor-patient&patientId=patient'],
  ])('links to the correct staff thread for %s / %s / %s', async (channel, sender_type, group_id, url) => {
    claim({ channel, recipient_id: 'user' }, { sender_type, group_id });
    await processChatNotification();
    expect(push).toHaveBeenCalledWith('user', expect.objectContaining({
      data: { type: 'message', id: 'message', url },
    }));
    expectOutcome('sent');
  });

  it('never sends after access was revoked, or in dry-run mode', async () => {
    query.mockResolvedValueOnce(rows(job)).mockResolvedValueOnce(rows());
    await processChatNotification();
    expectOutcome('skipped');
    dryRun.mockReturnValue(true);
    query.mockResolvedValueOnce(rows(job));
    await processChatNotification();
    expectOutcome('skipped');
    expect(push).not.toHaveBeenCalled();
  });

  it('backs off after SMTP errors and terminates on the fifth failure', async () => {
    doctorEmail.mockRejectedValue(new Error('SMTP'));
    for (const attempts of [1, 2, 5]) {
      claim({ channel: 'doctor', medium: 'email', attempts });
      await processChatNotification();
      if (attempts === 5) expectOutcome('failed');
      else expectOutcome('queued', attempts * 30);
    }
    expect(doctorEmail).toHaveBeenCalledTimes(3);
  });

  it.each([
    [0, 0, 'skipped', 0],
    [0, 1, 'queued', 30],
    [1, 1, 'partial', 0],
  ] as const)('handles push sent=%s failed=%s as %s', async (sent, failed, status, delay) => {
    claim({ channel: 'doctor' });
    push.mockResolvedValue({ sent, failed });
    await processChatNotification();
    expectOutcome(status, delay);
  });
});
