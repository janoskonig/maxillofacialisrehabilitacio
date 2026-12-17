// @vitest-environment node
import { beforeEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import * as XLSX from 'xlsx';

const mocks = vi.hoisted(() => ({
  feature: vi.fn(),
  query: vi.fn(),
  eligible: vi.fn(),
  guard: vi.fn(),
  save: vi.fn(),
}));
vi.mock('@/lib/db', () => ({ getDbPool: () => ({ query: mocks.query }) }));
vi.mock('@/lib/api/route-handler', () => ({ roleHandler: (_: unknown, h: unknown) => h }));
vi.mock('@/lib/research-registry/feature-flags', () => ({ getComplianceFeatureFlag: mocks.feature }));
vi.mock('@/lib/research-registry/research-export-gate', () => ({
  filterPatientsEligibleForResearchExport: mocks.eligible,
  assertResearchExportModeAllowsCohortExport: mocks.guard,
  ResearchExportBlockedError: class extends Error {},
}));
vi.mock('@/lib/research-registry/export-service', () => ({
  createAnalysisExport: mocks.save,
  CURRENT_EXPORT_SCHEMA_VERSION: '1.1',
}));
import { POST } from '@/app/api/admin/research-registry/research-export/route';
import { ResearchExportBlockedError } from '@/lib/research-registry/research-export-gate';

function execute(unit = 'wide', extra: object = {}, restrictedView = false) {
  const request = new NextRequest('https://test.local/api/admin/research-registry/research-export', {
    method: 'POST',
    body: JSON.stringify({ source: 'patients', observationUnit: unit, download: true, ...extra }),
  });
  return POST(request, { auth: { email: 'test@example.test', restrictedView } } as never);
}
beforeEach(() => {
  vi.resetAllMocks();
  mocks.feature.mockResolvedValue(true);
  mocks.eligible.mockResolvedValue({ eligible: ['p1'], excluded: [] });
  mocks.save.mockResolvedValue({ id: 'artifact' });
  mocks.query.mockResolvedValueOnce({ rows: [{ id: 'p1' }, { id: 'p2' }] }).mockResolvedValue({
    rows: [
      { section: 'epizod', patient_id: 'p1', data: { id: 'e1' } },
      { section: 'epizod', patient_id: 'p2', data: { id: 'e2' } },
    ],
  });
});
it.each(['wide', 'long'])('downloads only authorized, registered %s rows', async (unit) => {
  const response = await execute(unit);
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toContain('no-store');
  expect(mocks.save.mock.calls[0][0]).toMatchObject({ patientIds: ['p1'], schemaVersion: '1.4' });
  const book = XLSX.read(Buffer.from(await response.arrayBuffer()), { type: 'buffer' });
  expect(XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]])).toHaveLength(1);
});
it('rejects custom rows, restricted users, disabled flags, missing approvals and consent withdrawal', async () => {
  expect((await execute('wide', { rows: [{ id: 'tampered' }] })).status).toBe(400);
  expect((await execute('wide', {}, true)).status).toBe(403);
  mocks.feature.mockResolvedValueOnce(false);
  expect((await execute()).status).toBe(403);
  mocks.guard.mockRejectedValueOnce(new ResearchExportBlockedError('tiltva'));
  expect((await execute()).status).toBe(403);
  expect(mocks.query).not.toHaveBeenCalled();
  mocks.eligible
    .mockResolvedValueOnce({ eligible: ['p1'], excluded: ['p2'] })
    .mockResolvedValueOnce({ eligible: [], excluded: ['p1'] });
  expect((await execute()).status).toBe(403);
  expect(mocks.save).not.toHaveBeenCalled();
});
