// @vitest-environment node
import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/patient-portal/appointments/route';
import { NOTIFICATION_OWNER_EMAIL as owner } from '@/lib/notification-window';

const m = vi.hoisted(() => {
  for (const key of ['SMTP_USER', 'SMTP_HOST', 'SMTP_FROM', 'SMTP_PASS']) vi.stubEnv(key, 'test');
  vi.stubEnv('EMAIL_DRY_RUN', 'false');
  return { send: vi.fn(), defer: vi.fn(), query: vi.fn(), task: vi.fn() };
});
vi.mock('nodemailer', () => ({ default: { createTransport: () => ({ sendMail: m.send }) } }));
vi.mock('@/lib/email', () => import('@/lib/email/config'));
vi.mock('@/lib/email/outbound-log', () => ({ logOutboundEmail: vi.fn() }));
vi.mock('@/lib/email/deferred-notifications', () => ({ deferOwnerNotification: m.defer }));
vi.mock('@/lib/patient-portal-server', () => ({ verifyPatientPortalSession: async () => 'patient' }));
vi.mock('@/lib/db', () => ({ getDbPool: () => ({ query: m.query }) }));
vi.mock('@/lib/user-tasks', () => ({ insertUserTask: m.task }));
vi.mock('@/lib/google-calendar', () => ({}));
vi.mock('@/lib/calendar', () => ({}));

const other = 'other@example.org';
const request = () => POST(new NextRequest('https://test.local/api/patient-portal/appointments', {
  method: 'POST', body: '{}',
}));

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ toFake: ['Date'] });
  m.query
    .mockResolvedValueOnce({ rows: [{ id: 'patient', email: 'patient@example.org' }] })
    .mockResolvedValueOnce({ rows: [{ id: 'other', email: other }, { id: 'owner', email: owner }] });
  m.send.mockResolvedValue({ messageId: 'test' });
});
afterEach(() => vi.useRealTimers());
afterAll(() => vi.unstubAllEnvs());

describe('Idősáv nélküli betegportálos kérés', () => {
  it('szünetben csak a némított admin kap feladatot, a többi admin levelet kap', async () => {
    vi.setSystemTime(new Date('2026-12-18T10:00:00+01:00'));
    expect((await request()).status).toBe(200);
    expect(m.task).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      assigneeKind: 'staff', assigneeUserId: 'owner', patientId: 'patient', taskType: 'manual',
    }));
    expect(m.defer).toHaveBeenCalledExactlyOnceWith('mail_appointment_request');
    expect(m.send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      envelope: expect.objectContaining({ to: [other] }),
    }));
  });

  it('nyitás után mindkét admin levelet kap, nem keletkezik külön feladat', async () => {
    vi.setSystemTime(new Date('2027-01-04T08:00:00+01:00'));
    expect((await request()).status).toBe(200);
    expect(m.task).not.toHaveBeenCalled();
    expect(m.defer).not.toHaveBeenCalled();
    expect(m.send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      envelope: expect.objectContaining({ to: [other, owner] }),
    }));
  });
});
