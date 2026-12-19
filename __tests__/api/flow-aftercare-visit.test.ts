import { NextRequest } from 'next/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/patients/[id]/aftercare/route';

const { query } = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock('@/lib/api/route-handler', () => ({ roleHandler: (_roles: unknown, handler: unknown) => handler }));
vi.mock('@/lib/db', () => ({ getDbPool: () => ({ connect: async () => ({ query, release: vi.fn() }) }) }));
vi.mock('@/lib/prosthesis-lifecycle/service', () => ({ recordLegacyRepairEpisodes: vi.fn() }));

const patient = crypto.randomUUID();
const appointmentId = crypto.randomUUID();
const link = { prosthesisId: crypto.randomUUID(), problems: [], interventions: ['advice'], result: null, nextAction: 'routine_review' };
const visit = {
  action: 'record_visit', appointmentId, phase: 'aftercare', note: 'Javított lelet',
  expectedVersion: 1, returnAfterDays: 14, links: [link], preserveScheduling: true,
};

function save(changes: Record<string, unknown> = {}) {
  const request = new NextRequest(`http://localhost/api/patients/${patient}/aftercare`, {
    method: 'POST', body: JSON.stringify({ ...visit, ...changes }),
  });
  const context = { params: { id: patient }, auth: { userId: 'doctor', email: 'doctor@example.test', role: 'admin' } };
  return POST(request, context);
}

let isNew = false;
beforeEach(() => {
  isNew = false;
  query.mockReset().mockImplementation(async (sql: string) => {
    if (sql.includes('FROM patients')) return { rows: [{ id: patient }] };
    if (sql.includes('FROM appointments a')) return { rows: [{
      id: appointmentId, occurredOn: '2025-01-30', appointmentStatus: 'completed', clinician: 'doctor',
    }] };
    if (sql.includes('FROM prostheses pr')) return { rows: [{ id: link.prosthesisId, episodeId: 'ep', deliveryDate: '2025-01-01' }] };
    if (sql.includes('FROM prosthesis_care_encounters')) return { rows: isNew ? [] : [{ version: 1, returnAfterDays: 14, links: [link] }] };
    if (sql.includes('INSERT INTO prosthesis_care_encounters')) return { rows: [{ id: 'visit', version: isNew ? 1 : 2 }] };
    return { rows: [], rowCount: 0 };
  });
});

it.each([true, false])('saves clinical data without touching the scheduling queue, new visit = %s', async (fresh) => {
  isNew = fresh;
  const response = await save(fresh ? { expectedVersion: 0, returnAfterDays: null, links: [{ ...link, nextAction: null }] } : {});
  expect(response.status).toBe(201);
  expect(query).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO prosthesis_care_encounters'), expect.arrayContaining([visit.note]));
  expect(query.mock.calls.some(([sql]) => sql.includes('aftercare_requests'))).toBe(false);
  expect(query).toHaveBeenCalledWith('COMMIT');
});

it.each([
  { expectedVersion: 0 },
  { returnAfterDays: null, links: [{ ...link, nextAction: null }] },
  { returnAfterDays: 21 },
  { links: [{ ...link, nextAction: 'laboratory' }] },
  { links: [{ ...link, prosthesisId: crypto.randomUUID() }] },
])('blocks a scheduling change before the clinical write', async (changes) => {
  isNew = 'expectedVersion' in changes && changes.expectedVersion === 0;
  await expect(save(changes)).rejects.toMatchObject({ status: 409 });
  expect(query.mock.calls.some(([sql]) => /INSERT INTO|UPDATE [a-z]|DELETE FROM/.test(sql))).toBe(false);
  expect(query).toHaveBeenCalledWith('ROLLBACK');
});

it('preserves the scheduling behavior of integrations that omit the flag', async () => {
  const response = await save({ preserveScheduling: undefined });
  expect(response.status).toBe(201);
  expect(query).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO aftercare_requests'), expect.any(Array));
});
