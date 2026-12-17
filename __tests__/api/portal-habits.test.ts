// @vitest-environment node
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET, PUT } from '@/app/api/patient-portal/health-habits/route';

const m = vi.hoisted(() => ({ session: vi.fn(), load: vi.fn(), save: vi.fn() }));
vi.mock('@/lib/patient-portal-server', () => ({ getPatientPortalSessionInfo: m.session }));
vi.mock('@/lib/api/route-handler', () => ({ apiHandler: (fn: unknown) => fn }));
vi.mock('@/lib/portal-habits', () => ({ loadPortalHabits: m.load, savePortalHabits: m.save }));

const request = (method: 'GET' | 'PUT') =>
  new NextRequest('https://example.test/api/patient-portal/health-habits?patientId=other', {
    method,
    body: method === 'PUT' ? JSON.stringify({ episodeId: 'target' }) : undefined,
  });

describe('Portal self-report boundary', () => {
  beforeEach(() => vi.resetAllMocks());
  it('prevents anonymous reads and writes', async () => {
    m.session.mockResolvedValue(null);
    expect((await GET(request('GET'))).status).toBe(401);
    expect((await PUT(request('PUT'))).status).toBe(401);
    expect(m.load).not.toHaveBeenCalled();
    expect(m.save).not.toHaveBeenCalled();
  });
  it('prevents staff impersonation from creating patient reports', async () => {
    m.session.mockResolvedValue({ patientId: 'own', impersonatedBy: 'admin' });
    m.load.mockResolvedValue({ episodes: [] });
    const response = await GET(request('GET'));
    expect(await response.json()).toMatchObject({ readOnly: true });
    expect(response.headers.get('Cache-Control')).toContain('no-store');
    expect((await PUT(request('PUT'))).status).toBe(403);
    expect(m.load).toHaveBeenCalledWith('own');
    expect(m.save).not.toHaveBeenCalled();
  });
  it('passes only the session patient ID to the transactional writer', async () => {
    m.session.mockResolvedValue({ patientId: 'own' });
    m.save.mockResolvedValue({ success: true });
    expect((await PUT(request('PUT'))).status).toBe(200);
    expect(m.save).toHaveBeenCalledWith('own', { episodeId: 'target' });
  });
});
