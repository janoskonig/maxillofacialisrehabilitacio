// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { HttpError } from '@/lib/auth-server';

const mocks = vi.hoisted(() => ({ session: vi.fn(), decide: vi.fn(), query: vi.fn(), connect: vi.fn() }));
vi.mock('@/lib/patient-portal-server', () => ({ getPatientPortalSessionInfo: mocks.session }));
vi.mock('@/lib/appointment-offer-decision', () => ({ decideAppointmentOffer: mocks.decide }));
vi.mock('@/lib/db', () => ({ getDbPool: () => ({ query: mocks.query, connect: mocks.connect }) }));
vi.mock('@/lib/google-calendar', () => ({}));
vi.mock('@/lib/email', () => ({}));
vi.mock('@/lib/email/admin-notification-queue', () => ({}));
vi.mock('@/lib/calendar', () => ({}));
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn() } }));

import { POST as approve } from '@/app/api/patient-portal/appointments/[id]/approve/route';
import { POST as reject } from '@/app/api/patient-portal/appointments/[id]/reject/route';
import { DELETE as cancel } from '@/app/api/patient-portal/appointments/[id]/route';
import { GET as list } from '@/app/api/patient-portal/appointments/route';

const patientId = '51000000-0000-4000-8000-000000000001';
const appointmentId = '51000000-0000-4000-8000-000000000002';
const offerId = '51000000-0000-4000-8000-000000000003';
const ctx = { params: { id: appointmentId } };
const origin = 'https://portal.example.org';

function request(body: unknown, from = origin, method = 'POST') {
  return new NextRequest(origin + '/api/patient-portal/appointments/' + appointmentId, {
    method, headers: { origin: from, 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.session.mockResolvedValue({ patientId });
  mocks.decide.mockResolvedValue({ success: true, message: 'Mentve', hasMoreAlternatives: false });
});

describe('Portal offer decisions', () => {
  it.each([['approve', approve], ['reject', reject]] as const)('uses the verified patient and the displayed offer for %s', async (decision, route) => {
    const res = await route(request({ patientId: 'other', channel: 'chat', offerId }), ctx);
    expect(res.status).toBe(200);
    expect(mocks.decide).toHaveBeenCalledWith({ patientId, appointmentId, offerId, channel: 'chat', decision });
  });

  it('requires an offer ID and prevents impersonated and cross-origin decisions', async () => {
    expect((await approve(request({}), ctx)).status).toBe(400);
    expect((await reject(request({ offerId, channel: 'email' }), ctx)).status).toBe(400);
    expect((await reject(request({ offerId }, 'https://other.example.org'), ctx)).status).toBe(403);
    mocks.session.mockResolvedValue({ patientId, impersonatedBy: 'staff' });
    expect((await approve(request({ offerId }), ctx)).status).toBe(403);
    mocks.session.mockResolvedValue(null);
    expect((await reject(request({ offerId }), ctx)).status).toBe(401);
    expect(mocks.decide).not.toHaveBeenCalled();
  });

  it('returns a stale offer conflict without retrying a different offer', async () => {
    mocks.decide.mockRejectedValue(new HttpError(409, 'Elavult ajánlat', 'STALE_OFFER'));
    const res = await approve(request({ offerId }), ctx);
    expect(res.status).toBe(409);
    expect(mocks.decide).toHaveBeenCalledOnce();
    expect(mocks.decide).toHaveBeenCalledWith(expect.objectContaining({ offerId, channel: 'portal' }));
  });

  it('does not expose email credentials or enable decisions to staff', async () => {
    mocks.session.mockResolvedValue({ patientId, impersonatedBy: 'staff' });
    mocks.query.mockResolvedValue({ rows: [] });
    expect((await list(new NextRequest(origin))).status).toBe(200);
    const [sql, params] = mocks.query.mock.calls[0];
    expect(sql).not.toContain('approval_token');
    expect(sql).toContain('a.offer_id');
    expect(params).toEqual([patientId, false]);
  });

  it.each(['pending', 'rejected'])('blocks cancellation for a %s offer before any slot mutation', async (status) => {
    mocks.query.mockResolvedValue({ rows: [{ approval_status: status }] });
    const res = await cancel(request({ cancellationReason: 'Másik nap' }, origin, 'DELETE'), ctx);
    expect(res.status).toBe(409);
    expect(mocks.connect).not.toHaveBeenCalled();
  });
});
