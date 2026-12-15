// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { POST as requestLink } from '@/app/api/patient-portal/auth/request-link/route';
import { POST as register } from '@/app/api/patient-portal/auth/register/route';
import { DELETE as closeAccount } from '@/app/api/patient-portal/my-account/route';

const m = vi.hoisted(() => ({
  query: vi.fn(), transaction: vi.fn(), release: vi.fn(), session: vi.fn(), clear: vi.fn(),
  token: vi.fn(), verification: vi.fn(), send: vi.fn(), verifyMail: vi.fn(), audit: vi.fn(), disconnect: vi.fn(),
}));
vi.mock('@/lib/socket-server', () => ({ disconnectUserSockets: m.disconnect }));
vi.mock('@/lib/db', () => ({
  getDbPool: () => ({ query: m.query, connect: async () => ({ query: m.transaction, release: m.release }) }),
}));
vi.mock('@/lib/patient-portal-auth', () => ({
  createMagicLinkToken: m.token, createEmailVerificationToken: m.verification, checkRegistrationRateLimit: async () => true,
}));
vi.mock('@/lib/patient-portal-email', () => ({ sendPatientMagicLink: m.send, sendPatientVerificationEmail: m.verifyMail }));
vi.mock('@/lib/patient-portal-server', () => ({ getPatientPortalSessionInfo: m.session, clearPatientPortalSession: m.clear }));
vi.mock('@/lib/research-registry/audit-events', () => ({ writeAuditEvent: m.audit }));
vi.mock('@/lib/research-registry/research-consent-service', () => ({ markConsentPending: vi.fn() }));
vi.mock('@/lib/consent-reminders', () => ({ triggerConsentRequest: vi.fn() }));
vi.mock('@/lib/email', () => ({ sendPatientRegistrationNotificationToAdmins: vi.fn() }));
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn(), info: vi.fn() } }));
vi.mock('@/lib/api/route-handler', () => ({ apiHandler: (fn: (req: NextRequest, ctx: object) => unknown) =>
  (req: NextRequest) => fn(req, { correlationId: 'test' }) }));

const patient = { id: 'synthetic', nev: 'Synthetic', email: 'Stored@example.test', taj: '123456789' };
const request = (body: object, method = 'POST') =>
  new NextRequest('https://example.test/api/patient-portal/', { method, body: JSON.stringify(body) });

beforeEach(() => {
  vi.resetAllMocks();
  m.query.mockResolvedValue({ rows: [patient] });
  m.token.mockResolvedValue('test-token');
  m.session.mockResolvedValue({ patientId: patient.id });
  m.clear.mockResolvedValue(undefined);
  m.transaction.mockResolvedValue({ rows: [] });
});

describe('Portal sign-in and registration', () => {
  it('only uses the stored contact address, including its original spelling', async () => {
    const response = await requestLink(request({ ...patient, email: patient.email.toLowerCase(), nev: 'ignore' }));
    expect(response.status).toBe(200);
    expect(m.query).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^SELECT /), [patient.taj]);
    expect(m.send).toHaveBeenCalledExactlyOnceWith(patient.email, patient.nev, 'test-token', patient.id, expect.any(String));
  });

  it.each([
    [], [{ ...patient, email: 'other@example.test' }], [{ ...patient, email: null }],
    [{ ...patient, halal_datum: '2000-01-01' }], [{ ...patient, intake_status: 'DELETED' }], [patient, patient],
  ].map(rows => ({ rows })))('does not edit, issue a token or send to an unconfirmed address %#', async ({ rows }) => {
    m.query.mockResolvedValue({ rows });
    expect((await requestLink(request(patient))).status).toBe(200);
    expect(m.query).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^SELECT /), [patient.taj]);
    expect(m.token).not.toHaveBeenCalled();
    expect(m.send).not.toHaveBeenCalled();
  });

  it('requires a guardian before saving a minor, then stores the name on the registration', async () => {
    const body = { ...patient, szuletesiDatum: new Date().getFullYear() - 3 + '-02-02', nem: 'no', privacyConsent: true };
    expect((await register(request(body))).status).toBe(400);
    expect(m.query).not.toHaveBeenCalled();
    m.query.mockResolvedValue({ rows: [] }).mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [patient] });
    expect((await register(request({ ...body, torvenyesKepviseloNev: 'Guardian' }))).status).toBe(200);
    expect(m.query).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO patients'), expect.arrayContaining(['Guardian']));
    expect(m.verifyMail).toHaveBeenCalledOnce();
  });

  it.each(['', '2020-02-31', '2099-01-01'])('rejects invalid or future birth dates (%s) before registration', async (szuletesiDatum) => {
    const body = { ...patient, szuletesiDatum, nem: 'no', privacyConsent: true, torvenyesKepviseloNev: 'Guardian' };
    expect((await register(request(body))).status).toBe(400);
    expect(m.query).not.toHaveBeenCalled();
  });
});

describe('Account deletion transaction with a synthetic session', () => {
  const close = () => closeAccount(request({ confirmDeletion: true }, 'DELETE'));

  it('blocks staff impersonation', async () => {
    m.session.mockResolvedValue({ patientId: 'patient', impersonatedBy: 'staff' });
    expect((await close()).status).toBe(403);
    expect(m.transaction).not.toHaveBeenCalled();
  });

  it('only reports success after cancelling active visits and committing', async () => {
    m.transaction.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [{ id: 'visit', time_slot_id: 'slot' }] });
    const response = await close();
    expect(response.status).toBe(200);
    expect(m.transaction).toHaveBeenCalledWith(expect.stringContaining("appointment_status = 'cancelled_by_patient'"), ['visit']);
    expect(m.transaction).toHaveBeenCalledWith(expect.stringContaining("intake_status = 'DELETED'"), [patient.id]);
    expect(m.transaction).toHaveBeenLastCalledWith('COMMIT');
    expect(m.disconnect).toHaveBeenCalledExactlyOnceWith(patient.id);
    expect(m.clear).toHaveBeenCalledOnce();
  });

  it('returns a retryable failure and keeps the session if the transaction rolls back', async () => {
    m.audit.mockRejectedValue(new Error('simulated write error'));
    const response = await close();
    expect(response.status).toBe(500);
    expect((await response.json()).error).toMatch(/Próbálja újra/);
    expect(m.transaction).toHaveBeenLastCalledWith('ROLLBACK');
    expect(m.disconnect).not.toHaveBeenCalled();
    expect(m.clear).not.toHaveBeenCalled();
    expect(m.release).toHaveBeenCalledOnce();
  });
});
