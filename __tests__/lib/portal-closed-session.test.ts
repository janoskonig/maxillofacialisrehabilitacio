// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { createPatientPortalSession } from '@/lib/patient-portal-session';
import { getPatientPortalSessionInfo, verifyPatientPortalSession } from '@/lib/patient-portal-server';
import { verifySocketAuth } from '@/lib/socket-auth';

const state = vi.hoisted(() => ({ token: '', query: vi.fn() }));
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => ({ value: state.token }) }) }));
vi.mock('@/lib/db', () => ({ getDbPool: () => ({ query: state.query }) }));

const request = new NextRequest('https://example.test/api/patient-portal/patient');
const patientId = 'synthetic';
const handshake = () => verifySocketAuth({ patient_portal_session: state.token });

beforeEach(async () => {
  state.token = await createPatientPortalSession(patientId);
  state.query.mockReset();
});

describe('Portal sessions on other devices', () => {
  it('invalidates an otherwise valid cookie on the next HTTP request or socket connection', async () => {
    state.query.mockResolvedValue({ rows: [{ intake_status: 'IN_CARE' }] });
    expect(await verifyPatientPortalSession(request)).toBe(patientId);
    expect(await handshake()).toMatchObject({ patientId, userType: 'patient' });
    state.query.mockResolvedValue({ rows: [{ intake_status: 'DELETED' }] });
    expect(await verifyPatientPortalSession(request)).toBeNull();
    expect(await getPatientPortalSessionInfo(request)).toBeNull();
    expect(await handshake()).toBeNull();
  });

  it('preserves the staff identity on a valid preview and rejects missing accounts', async () => {
    state.token = await createPatientPortalSession(patientId, 'staff');
    state.query.mockResolvedValue({ rows: [{ intake_status: null }] });
    expect(await getPatientPortalSessionInfo(request)).toEqual({ patientId, impersonatedBy: 'staff' });
    state.query.mockResolvedValue({ rows: [] });
    expect(await getPatientPortalSessionInfo(request)).toBeNull();
    expect(await handshake()).toBeNull();
  });
});
