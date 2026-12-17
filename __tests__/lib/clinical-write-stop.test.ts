// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';
import { apiHandler } from '@/lib/api/route-handler';
import { clinicalWritePaused, requiresWriteAccess } from '@/lib/clinical-write-stop';
import { handleApiError } from '@/lib/api-error-handler';
import { GET as health } from '@/app/api/health/route';

vi.unmock('@/lib/clinical-write-state');
const query = vi.hoisted(() => vi.fn());
vi.mock('@/lib/db', () => ({ getDbPool: () => ({ query }) }));
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn() } }));

const call = (path: string, method: string) => new NextRequest('https://test.local/api/' + path, { method });

beforeEach(() => {
  vi.stubEnv('PATIENT_CHART_READ_ONLY', 'false');
  query.mockReset().mockResolvedValue({ rows: [{ paused: true }] });
});
afterEach(() => vi.unstubAllEnvs());

describe('clinical write stop', () => {
  it.each([
    ['POST', 'patients'], ['DELETE', 'patients/p'], ['PATCH', 'patients/p/chart'],
    ['PUT', 'patients/p'], ['POST', 'patients/p/episodes/e/clinical'],
    ['POST', 'patient-portal/auth/register'], ['PUT', 'patient-portal/health-habits'],
    ['POST', 'admin/merge-patients'], ['PATCH', 'auth/login'],
    ['GET', 'google-calendar/sync/cron'], ['HEAD', 'appointments/approve/'],
    ['GET', 'patients/self-fill-reminders'], ['GET', 'patients/p/export-neak'],
    ['GET', 'patients/p/generate-allergy-referral-docx'], ['GET', 'push/%72eminders'],
  ])('stops %s %s before the handler', async (method, path) => {
    const handler = vi.fn(async () => NextResponse.json({}));
    const response = await apiHandler(handler)(call(path, method));
    expect(response.status).toBe(423);
    expect((await response.json())._errorMeta.code).toBe('CLINICAL_READ_ONLY');
    expect(response.headers.get('x-correlation-id')).toBeTruthy();
    expect(handler).not.toHaveBeenCalled();
  });

  it.each([
    ['POST', 'auth/login'], ['POST', 'auth/logout'], ['POST', 'patient-portal/auth/verify'],
    ['GET', 'patients/p/chart'], ['HEAD', 'patients/p/chart/export'],
    ['GET', 'patient-portal/my-data/export'], ['GET', 'patients/p/episodes/e/clinical'],
  ])('allows %s %s without a control read', async (method, path) => {
    const response = await apiHandler(async () => NextResponse.json({ ok: true }))(call(path, method));
    expect(response.status).toBe(200);
    expect(query).not.toHaveBeenCalled();
  });

  it('does not cache an open state and treats absent or invalid rows as closed', async () => {
    query.mockResolvedValueOnce({ rows: [{ paused: false }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{}] });
    expect(await clinicalWritePaused()).toBe(false);
    expect(await clinicalWritePaused()).toBe(true);
    expect(await clinicalWritePaused()).toBe(true);
    expect(query).toHaveBeenCalledTimes(3);
  });

  it('cannot be overridden by database state when the process switch is on', async () => {
    vi.stubEnv('PATIENT_CHART_READ_ONLY', 'true');
    expect(await clinicalWritePaused()).toBe(true);
    expect(query).not.toHaveBeenCalled();
  });

  it('does not call the writer when the switch probe fails', async () => {
    query.mockRejectedValueOnce(new Error('unavailable'));
    const handler = vi.fn(async () => NextResponse.json({}));
    const response = await apiHandler(handler)(call('patients/p', 'PUT'));
    expect(response.status).toBeGreaterThanOrEqual(500);
    expect(handler).not.toHaveBeenCalled();
    expect(requiresWriteAccess('GET', '/api/%ZZ')).toBe(true);
  });

  it('reports the effective switch without exposing database control details', async () => {
    const paused = await health();
    expect(paused.status).toBe(200);
    expect(await paused.json()).toMatchObject({ db: true, readOnly: true });
    query.mockResolvedValue({ rows: [{ paused: false }] });
    expect(await (await health()).json()).toMatchObject({ readOnly: false });
    vi.stubEnv('PATIENT_CHART_READ_ONLY', 'true');
    expect(await (await health()).json()).toMatchObject({ readOnly: true });
    query.mockRejectedValueOnce(new Error('unavailable'));
    const degraded = await health();
    expect(degraded.status).toBe(503);
    expect(await degraded.json()).toMatchObject({ db: false, readOnly: true });
  });

  it('maps a concurrent stop at the PostgreSQL trigger to the same response', async () => {
    const response = handleApiError({ code: 'PCL01', detail: 'private' });
    expect(response.status).toBe(423);
    expect(await response.text()).not.toContain('private');
  });
});
