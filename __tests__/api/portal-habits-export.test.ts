// @vitest-environment node
import { NextRequest } from 'next/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { GET } from '@/app/api/patient-portal/my-data/export/route';

const mocks = vi.hoisted(() => ({ verify: vi.fn(), query: vi.fn() }));
vi.mock('@/lib/patient-portal-server', () => ({ verifyPatientPortalSession: mocks.verify }));
vi.mock('@/lib/db', () => ({ getDbPool: () => ({ query: mocks.query }) }));
vi.mock('@/lib/api/route-handler', () => ({ apiHandler: (fn: unknown) => fn }));

const request = () =>
  new NextRequest('https://example.test/api/patient-portal/my-data/export?patientId=other');

beforeEach(() => vi.resetAllMocks());

it('does not export an anonymous request', async () => {
  mocks.verify.mockResolvedValue(null);
  expect((await GET(request())).status).toBe(401);
  expect(mocks.query).not.toHaveBeenCalled();
});

it('includes the signed-in patient’s report history without request credentials', async () => {
  const entries = [
    { episode_id: 'episode', version: 1 },
    { episode_id: 'episode', version: 2 },
  ];
  mocks.verify.mockResolvedValue('own');
  mocks.query.mockImplementation(async (sql: string) => ({
    rows: sql.includes('episode_portal_habits')
      ? entries
      : sql.includes('FROM patients ')
        ? [{ id: 'own' }]
        : [],
  }));
  const result = await GET(request());
  expect(result.headers.get('cache-control')).toContain('no-store');
  expect((await result.json()).portalHabitReports).toEqual(entries);
  const [sql, params] = mocks.query.mock.calls.find(([query]) => query.includes('episode_portal_habits'))!;
  expect(params).toEqual(['own']);
  expect(sql).toContain('WHERE h.patient_id=$1');
  expect(sql).not.toMatch(/\*|request_key|request_hash/i);
});
