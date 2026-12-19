// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { POST as createPhase } from '@/app/api/episodes/[id]/work-phases/route';
import { PATCH as updatePhase } from '@/app/api/episodes/[id]/work-phases/[workPhaseId]/route';
import { PATCH } from '@/app/api/episodes/[id]/visits/plan/route';

const connect = vi.hoisted(() => vi.fn());
vi.mock('@/lib/db', () => ({ getDbPool: () => ({ connect }) }));
vi.mock('@/lib/legal/patient-data-access-log', () => ({ maybeLogPatientAccess: vi.fn() }));
vi.mock('@/lib/clinical-write-stop', async original => ({
  ...await original<typeof import('@/lib/clinical-write-stop')>(),
  clinicalWritePaused: async () => false,
}));
vi.mock('@/lib/auth-server', async original => ({
  ...await original<typeof import('@/lib/auth-server')>(),
  requireRole: async () => ({ userId: 'referrer', role: 'beutalo_orvos', restrictedView: false }),
}));

describe('Treatment Flow • referring doctor permissions', () => {
  const id = '11111111-2222-4333-8444-555555555555';
  const visit = '11111111-2222-4333-8444-666666666666';
  const url = 'http://test.local/api/episodes/' + id + '/visits/plan';

  it('applies the same scope permissions to older single-phase routes', async () => {
    const params = {id, workPhaseId: visit};
    const request = (method: string, value: unknown) => new NextRequest(url, {method, body: JSON.stringify(value)});
    expect((await createPhase(request('POST', {planTreatment:{toothNumber:21}}), {params})).status).toBe(403);
    expect((await updatePhase(request('PATCH', {teeth:[]}), {params})).status).toBe(403);
    expect(connect).not.toHaveBeenCalled();
  });

  it.each([
    { id: null, pool: 'work', name: 'Próba', gap: 2, minutes: 30, teeth: ['24'] },
    { id: visit, teeth: [] },
    { id: visit, prosthesisIds: [] },
    { id: visit, prosthesisIds: [id] },
  ])('denies explicit clinical edits before processing other rows %o', async row => {
    const body = { patientId: id, revision: 'a'.repeat(64), rows: [{ id, gap: 3 }, row], remove: [] };
    const response = await PATCH(new NextRequest(url, { method: 'PATCH', body: JSON.stringify(body) }), { params: { id } });
    expect(response.status).toBe(403);
    expect(connect).not.toHaveBeenCalled();
  });
});
