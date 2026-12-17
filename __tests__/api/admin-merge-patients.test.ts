import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';

const db = { query: vi.fn(), release: vi.fn() };
const connect = vi.fn(async () => db);
vi.mock('@/lib/db', () => ({ getDbPool: () => ({ connect }) }));
vi.mock('@/lib/auth-server', () => ({ requireRole: vi.fn() }));
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn() } }));
vi.mock('@/lib/api-error-handler', () => ({
  handleApiError: (e: { status?: number }) => NextResponse.json({}, { status: e.status ?? 500 }),
}));

import { POST } from '@/app/api/admin/merge-patients/route';
import { requireRole } from '@/lib/auth-server';

const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const other = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const basic = { id, nev: 'Teszt Péter', szuletesi_datum: '1984-05-01' };
function request(second = other) {
  return new NextRequest('http://localhost/api/admin/merge-patients', {
    method: 'POST',
    body: JSON.stringify({ primaryPatientId: id, secondaryPatientIds: [second] }),
  });
}

function setup(sqlToFail?: string, code = '23505') {
  db.query.mockImplementation(async (sql: string) => {
    if (sqlToFail && sql.includes(sqlToFail)) throw { code, detail: 'sensitive detail', message: 'raw database error' };
    if (sql.startsWith('SELECT to_jsonb(p)')) {
      return { rows: [{ registration: basic }, { registration: { ...basic, id: other } }] };
    }
    if (sql.includes('WITH protected_tables')) return { rows: [{ check_sql: 'SELECT 1 WHERE FALSE' }] };
    if (sql.startsWith('SELECT 1 WHERE EXISTS')) return { rowCount: 0 };
    return { rows: [], rowCount: 1 };
  });
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireRole).mockResolvedValue({ userId: id, email: 'admin@example.test', role: 'admin' });
  setup();
});

describe('POST /api/admin/merge-patients', () => {
  it('rejects non-admin and invalid profiles before opening a transaction', async () => {
    vi.mocked(requireRole).mockRejectedValueOnce({ status: 403 });
    expect((await POST(request())).status).toBe(403);
    expect(requireRole).toHaveBeenCalledWith(expect.anything(), ['admin']);
    expect((await POST(request(id))).status).toBe(400);
    expect(connect).not.toHaveBeenCalled();
  });

  it.each([
    ['INSERT INTO patient_merge_archive', '23505', 409],
    ['UPDATE patients SET', '23503', 409],
    ['INSERT INTO patient_changes', 'XX000', 500],
  ] as const)('rolls back on %s and hides raw details', async (step, code, status) => {
    setup(step, code);
    const response = await POST(request());
    expect(response.status).toBe(status);
    expect(await response.text()).not.toMatch(/sensitive detail|raw database error|_errorMeta/);
    const calls = db.query.mock.calls.map(([sql]) => sql);
    expect(calls[0]).toBe('BEGIN');
    expect(calls.at(-1)).toBe('ROLLBACK');
    expect(calls).not.toContain('COMMIT');
    expect(calls.some(sql => /DELETE FROM (patient_episodes|ohip14_responses|patient_anamnesis)/.test(sql))).toBe(false);
    expect(db.release).toHaveBeenCalledOnce();
  });

  it('locks, archives and writes the audit before commit', async () => {
    const response = await POST(request());
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ archivedPatientIds: [other], mergedCount: 1 });
    const sql = db.query.mock.calls.map(([stmt]) => stmt).join('\n');
    expect(sql).toMatch(/ORDER BY id FOR UPDATE[\s\S]+INSERT INTO patient_merge_archive[\s\S]+INSERT INTO patient_changes[\s\S]+COMMIT$/);
    expect(db.release).toHaveBeenCalledOnce();
  });
});
