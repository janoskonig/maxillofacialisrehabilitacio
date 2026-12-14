// @vitest-environment node
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { HttpError } from '@/lib/auth-server';
import * as approve from '@/app/api/appointments/approve/route';
import * as reject from '@/app/api/appointments/reject/route';
import { notifyOfferDecision } from '@/lib/appointment-offer-notifications';
import type { OfferAppointment } from '@/lib/appointment-offer-decision';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  decision: vi.fn(),
  booked: vi.fn(),
  alternative: vi.fn(),
  queue: vi.fn(),
  recompute: vi.fn(),
}));
vi.mock('@/lib/db', () => ({ getDbPool: () => ({ query: mocks.query }) }));
vi.mock('@/lib/appointment-offer-decision', () => ({ decideAppointmentOffer: mocks.decision }));
vi.mock('@/lib/appointment-service', () => ({ sendAppointmentNotifications: mocks.booked }));
vi.mock('@/lib/email', () => ({ sendConditionalAppointmentRequestToPatient: mocks.alternative }));
vi.mock('@/lib/email/admin-notification-queue', () => ({ queueAdminNotification: mocks.queue }));
vi.mock('@/lib/recompute-kezeleoorvos', () => ({ recomputeKezeleoorvosSilent: mocks.recompute }));
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn() } }));

const origin = 'https://test.local';
const token = 'a'.repeat(64);
const offerId = 'cda9c9b9-e511-454c-9e91-274f068a37e1';
const start = new Date('2099-01-21T09:30:00Z');

beforeEach(() => {
  vi.resetAllMocks();
  mocks.query.mockResolvedValue({ rows: [{ offer_id: offerId, start_time: start }] });
  mocks.decision.mockResolvedValue({ success: true, hasMoreAlternatives: false });
});

describe.each([['approve', approve], ['reject', reject]] as const)('email %s', (decision, route) => {
  const url = `${origin}/api/appointments/${decision}`;
  function submit(fields: Record<string, string>, headers?: Record<string, string>) {
    return route.POST(new NextRequest(url, { method: 'POST', body: new URLSearchParams(fields), headers }));
  }

  it('only previews a Budapest date and a same-path POST form on GET', async () => {
    const response = await route.GET(new NextRequest(url + '?token=' + token));
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toContain('no-store');
    expect(response.headers.get('referrer-policy')).toBe('no-referrer');
    const page = await response.text();
    expect(page).toContain('2099. 01. 21. 10:30');
    expect(page).toContain(`<form method="post" action="/api/appointments/${decision}">`);
    expect(page).toContain(`name="offerId" value="${offerId}"`);
    expect(page).toContain(`name="token" value="${token}"`);
    expect(mocks.decision).not.toHaveBeenCalled();
    expect(mocks.query).toHaveBeenCalledTimes(1);
    expect(mocks.query).toHaveBeenCalledWith(expect.stringMatching(/^SELECT /), [token]);
  });

  it('does not expose the token or show a form for an inactive offer', async () => {
    mocks.query.mockResolvedValue({ rows: [] });
    const response = await route.GET(new NextRequest(url + '?token=' + token));
    expect(response.status).toBe(404);
    const page = await response.text();
    expect(page).not.toContain(token);
    expect(page).not.toContain('<form');
    expect(page).toContain('/patient-portal');
  });

  it('rejects invalid identifiers, cross-site forms and query-only POSTs', async () => {
    const invalid = await route.GET(new NextRequest(url + '?token=%22%3E%3Cscript%3E'));
    expect(invalid.status).toBe(400);
    expect(await invalid.text()).not.toContain('<script>');
    expect(mocks.query).not.toHaveBeenCalled();
    expect((await submit({ token })).status).toBe(400);
    expect((await submit({ offerId })).status).toBe(400);
    expect((await submit({ offerId, token }, { origin: 'https://other.local' })).status).toBe(403);
    expect((await submit({ offerId, token }, { 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    expect((await route.POST(new NextRequest(url + '?token=' + token, { method: 'POST' }))).status).toBe(400);
    expect(mocks.decision).not.toHaveBeenCalled();
  });

  it('submits exactly the displayed offer version and action, without credentials in the response', async () => {
    const response = await submit({ token, offerId }, { origin: 'null', 'sec-fetch-site': 'same-origin' });
    expect(response.status).toBe(200);
    expect(mocks.decision).toHaveBeenCalledExactlyOnceWith({ channel: 'email', token, offerId, decision });
    expect(await response.text()).not.toContain(token);
  });

  it('returns a patient-facing portal link if the offer changed before POST', async () => {
    mocks.decision.mockRejectedValue(new HttpError(409, 'Internal detail'));
    const response = await submit({ token, offerId });
    expect(response.status).toBe(409);
    const page = await response.text();
    expect(page).toContain('/patient-portal');
    expect(page).not.toContain('Internal detail');
    expect(page).not.toContain('<form');
  });
});

describe('offer notification delivery after commit', () => {
  const appointment: OfferAppointment = {
    id: 'appointment', start_time: start, patient_id: 'patient',
    patient_name: 'Teszt', patient_email: 'patient@example.test', patient_nem: null,
    duration_minutes: 60, dentist_user_id: 'doctor', dentist_email: 'doctor@example.test',
    time_slot_source: 'google_calendar', time_slot_google_calendar_event_id: 'source',
    patient_taj: null, created_by: 'admin@example.test', time_slot_id: 'slot', dentist_name: null,
    cim: null, teremszam: null, alternative_time_slot_ids: [], current_alternative_index: null,
    episode_id: null, step_code: null, work_phase_id: null,
  };

  it('uses the original duration and source calendar when booking', async () => {
    await notifyOfferDecision(appointment, 'approve');
    expect(mocks.booked).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      offerApproved: true, durationMinutes: 60,
      timeSlot: expect.objectContaining({ source: 'google_calendar', google_calendar_event_id: 'source' }),
    }));
    expect(mocks.recompute).toHaveBeenCalledWith('patient');
    expect(mocks.queue).toHaveBeenCalledWith('appointment_approved', expect.any(String), expect.any(Object));
    expect(mocks.alternative).not.toHaveBeenCalled();
  });

  it('sends only the fresh token on rejection, even if email delivery fails', async () => {
    const freshToken = 'b'.repeat(64);
    mocks.alternative.mockRejectedValue(new Error('SMTP offline'));
    await notifyOfferDecision(appointment, 'reject', {
      id: 'next', token: freshToken, startTime: start, dentistName: 'Dr. Példa', cim: null, teremszam: null, remaining: [],
    });
    expect(mocks.queue).toHaveBeenCalledWith('appointment_rejected', expect.any(String), expect.any(Object));
    expect(mocks.alternative).toHaveBeenCalledTimes(1);
    expect(mocks.alternative.mock.calls[0][5]).toBe(freshToken);
    expect(mocks.booked).not.toHaveBeenCalled();
  });
});
