// @vitest-environment node
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NOTIFICATION_OWNER_EMAIL as owner } from '@/lib/notification-window';
import { sendEmail } from '@/lib/email/config';
import { trackNotification } from '@/lib/appointment-notifications';

const m = vi.hoisted(() => {
  for (const key of ['SMTP_USER', 'SMTP_HOST', 'SMTP_FROM', 'SMTP_PASS']) vi.stubEnv(key, 'test');
  vi.stubEnv('EMAIL_DRY_RUN', 'false');
  return { send: vi.fn(), defer: vi.fn(), log: vi.fn() };
});
vi.mock('nodemailer', () => ({ default: { createTransport: () => ({ sendMail: m.send }) } }));
vi.mock('@/lib/email/deferred-notifications', () => ({ deferOwnerNotification: m.defer }));
vi.mock('@/lib/email/outbound-log', () => ({ logOutboundEmail: m.log }));

const message = { to: owner, subject: 'Secret subject', html: '<a href="secret">restricted</a>' };
const other = 'other@example.org';
const patient = 'patient@example.org';

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-28T10:00:00+01:00'));
  m.send.mockResolvedValue({ messageId: 'test' });
});
afterEach(() => vi.useRealTimers());
afterAll(() => vi.unstubAllEnvs());

describe('személyes e-mail időkorlát', () => {
  it('csak a kategóriát tárolja, az időpont értesítése nem minősül elküldöttnek', async () => {
    const status = await trackNotification(onSkipped => sendEmail({
      ...message, emailType: 'appointment', onSkipped,
    }));
    expect(status).toBe('deferred');
    expect(m.defer).toHaveBeenCalledExactlyOnceWith('mail_appointment');
    expect(m.send).not.toHaveBeenCalled();
    expect(m.log).not.toHaveBeenCalled();
  });

  it('a betegnek és a többi címzettnek küld, a másolatokat és az SMTP borítékot is szűri', async () => {
    await sendEmail({
      ...message, to: [patient, owner.toUpperCase()], cc: 'Name <' + owner + '>, ' + other,
      bcc: [owner, 'staff@example.org'],
    });
    expect(m.defer).toHaveBeenCalledOnce();
    expect(m.send).toHaveBeenCalledOnce();
    expect(m.send.mock.calls[0][0]).toMatchObject({
      to: patient, cc: [other], bcc: ['staff@example.org'],
      envelope: { to: [patient, 'staff@example.org', other] },
    });
    expect(m.log.mock.calls[0][0].metadata).toEqual({ cc: other, bcc: 'staff@example.org' });
  });

  it('a látható címzett kihagyásakor sem fedi fel a titkos másolat címzettjét', async () => {
    await sendEmail({ ...message, bcc: other });
    expect(m.send.mock.calls[0][0]).toMatchObject({
      to: 'undisclosed-recipients:;', bcc: [other], envelope: { to: [other] },
    });
  });

  it('08:00-kor a szokásos címzetteknek küld', async () => {
    vi.setSystemTime(new Date('2027-01-04T08:00:00+01:00'));
    await sendEmail({ ...message, to: [owner, other] });
    expect(m.defer).not.toHaveBeenCalled();
    expect(m.send.mock.calls[0][0]).toMatchObject({
      to: owner, bcc: [other], envelope: { to: [owner, other] },
    });
  });

  it('az időközben bezárult ablakban az összefoglalót sem küldi, nem sokszorozza meg', async () => {
    const onSkipped = vi.fn();
    await sendEmail({ ...message, emailType: 'admin_notification_queue', onSkipped });
    expect(onSkipped).toHaveBeenCalledWith('deferred');
    expect(m.send).not.toHaveBeenCalled();
    expect(m.defer).not.toHaveBeenCalled();
  });

  it('16 óra után a korábban foglalt SMTP-kapcsolatra váró levél is az összesítőbe kerül', async () => {
    vi.setSystemTime(new Date('2027-01-04T15:59:59+01:00'));
    let finish!: () => void;
    m.send.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({ messageId: 'patient' });
    }));
    const previous = sendEmail({ ...message, to: patient });
    const delayed = sendEmail(message);
    vi.setSystemTime(new Date('2027-01-04T16:00:00+01:00'));
    finish();
    await Promise.all([previous, delayed]);
    expect(m.send).toHaveBeenCalledOnce();
    expect(m.defer).toHaveBeenCalledOnce();
  });

  it('hiba esetén sem enged közvetlen kézbesítést', async () => {
    m.defer.mockRejectedValueOnce(new Error('storage error'));
    await expect(sendEmail(message)).rejects.toThrow('storage error');
    expect(m.send).not.toHaveBeenCalled();
  });
});
