// @vitest-environment node
import { beforeEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const db = vi.hoisted(() => ({
  query: vi.fn(), connect: vi.fn(), tx: vi.fn(), closeCare: vi.fn(),
}));
vi.mock('@/lib/api/route-handler', () => ({
  authedHandler: (handler: unknown) => handler, roleHandler: (_roles: unknown, handler: unknown) => handler,
}));
vi.mock('@/lib/db', () => ({ getDbPool: () => db }));
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/email', () => ({}));
vi.mock('@/lib/google-calendar', () => ({}));
vi.mock('@/lib/research-registry/research-consent-service', () => ({}));
vi.mock('@/lib/consent-reminders', () => ({}));
vi.mock('@/lib/patient-death-care', () => ({ closePatientCareOnDeath: db.closeCare }));
vi.mock('@/lib/activity', () => ({ logActivity: vi.fn(), logActivityWithAuth: vi.fn() }));
vi.mock('@/lib/patient-data-completeness', () => ({ getPatientCompletenessRow: vi.fn() }));
vi.mock('@/lib/missing-data-reminders', () => ({ reconcileMissingDataTasksSilent: vi.fn() }));
vi.mock('@/lib/derived-numerics', () => ({ recomputeDerivedNumericsSilent: vi.fn() }));
vi.mock('@/lib/recompute-referrer', () => ({ recomputeReferrerUserIdSilent: vi.fn() }));
vi.mock('@/lib/patient-intake-episode', () => ({ syncAutoCreatedIntakeEpisodeSilent: vi.fn() }));
vi.mock('@/lib/kezeleoorvos-assignment', () => ({ applyKezeleoorvosFromForm: async () => ({ resolved: true }) }));

import { PATCH as delegate } from '@/app/api/patients/[id]/kezeleoorvos/route';
import { PUT } from '@/app/api/patients/[id]/route';
import { GET, POST } from '@/app/api/patients/route';
import { POST as enrich } from '@/app/api/patients/list-enrichment/route';
import { NEXT_APPOINTMENT_PREDICATE } from '@/lib/queries/patient-next-appointment';

const context = (role = 'admin') => ({
  params: { id: 'p' }, auth: { userId: 'u', email: 'test@example.test', role }, correlationId: 'test',
});
const token = '2025-11-02T10:00:00.000Z';
const day = '2025-11-01';
const request = (body: object, source = 'auto', confirm?: string) =>
  new NextRequest('http://localhost/api/patients/p', {
    method: 'PUT', body: JSON.stringify(body),
    headers: { 'if-match': token, 'x-save-source': source, ...(confirm && { 'x-confirmed-death-date': confirm }) },
  });

beforeEach(() => {
  vi.clearAllMocks();
  db.query.mockImplementation(async (sql: string) => ({
    rows: sql.includes('FROM patients_full') ? [{ id: 'p', updated_at: token }] : [],
  }));
  db.connect.mockResolvedValue({ query: db.tx, release: vi.fn() });
  db.tx.mockResolvedValue({ rows: [{ updated_at: token }] });
});

it.each([
  ['auto', undefined, day], ['auto', day, day], ['manual', undefined, day],
  ['manual', '2025-11-02', day], ['manual', '2025-02-31', '2025-02-31'],
])('rejects unconfirmed or invalid care closure before writing (%s, %s)', async (source, header, date) => {
  const result = await PUT(request({ halalDatum: date }, source, header), context());
  expect(result.status).toBe(400);
  expect(db.connect).not.toHaveBeenCalled();
  expect(db.closeCare).not.toHaveBeenCalled();
});

it('does not open a write transaction or close care from intake or a technician edit', async () => {
  expect((await POST(request({ halalDatum: day }), context())).status).toBe(400);
  expect((await PUT(request({ nev: 'Teszt' }), context('technikus'))).status).toBe(403);
  expect(db.query).not.toHaveBeenCalled();
  expect(db.connect).not.toHaveBeenCalled();
});

it('runs care closure only after a confirmed manual write using the chart version', async () => {
  const result = await PUT(request({ halalDatum: day }, 'manual', day), context());
  expect(result.status).toBe(200);
  expect(db.closeCare).toHaveBeenCalledTimes(1);
  const update = db.tx.mock.calls.find(([sql]) => sql.includes('UPDATE patients SET'))!;
  expect(update[1][13]).toBe(day);
  expect(update[1][18]).toEqual(new Date(token));
  expect(update[1][19]).toBe(true);
});

it('preserves an existing death date when a chart update omits it', async () => {
  db.query.mockImplementation(async (sql: string) => ({
    rows: sql.includes('FROM patients_full') ? [{ id: 'p', updated_at: token, halal_datum: day }] : [],
  }));
  const result = await PUT(request({ varos: 'Teszt' }), context());
  expect(result.status).toBe(200);
  const update = db.tx.mock.calls.find(([sql]) => sql.includes('UPDATE patients SET'))!;
  expect(update[1][19]).toBe(false);
  expect(db.closeCare).not.toHaveBeenCalled();
  expect((await PUT(request({ halalDatum: null }), context())).status).toBe(400);
});

it.each(['asc', 'desc'])('sorts the roster before pagination, sharing eligibility with filter and cells (%s)', async direction => {
  const response = await GET(new NextRequest(
    'http://localhost/api/patients?limit=25&offset=0&sort=idopont&filters=no_next_appointment&direction=' + direction,
  ), context());
  expect(response.status).toBe(200);
  const sql = db.query.mock.calls[0][0];
  expect(sql.split(NEXT_APPOINTMENT_PREDICATE)).toHaveLength(3);
  expect(sql).toContain('ORDER BY (SELECT MIN(ats.start_time)');
  expect(sql).toContain(direction.toUpperCase() + ' NULLS LAST, p.id ASC LIMIT');
  expect(NEXT_APPOINTMENT_PREDICATE).toContain('ats.start_time >= NOW()');
  expect(NEXT_APPOINTMENT_PREDICATE).toContain('apt.appointment_status IS NULL');
  expect(NEXT_APPOINTMENT_PREDICATE).toContain("apt.approval_status IS DISTINCT FROM 'rejected'");
  db.query.mockClear();
  await enrich(new NextRequest('http://localhost/api/patients/list-enrichment', {
    method: 'POST', body: JSON.stringify({ patientIds: ['p'] }),
  }), context());
  expect(db.query.mock.calls[0][0]).toContain(NEXT_APPOINTMENT_PREDICATE);
  expect(db.query.mock.calls[0][0]).toContain('apt.previous_start_time AS "previousStartTime"');
});

it('refuses referral edits in restricted view before accessing a patient record', async () => {
  const update = request({ beutaloOrvos: 'Minta' });
  update.headers.set('x-patient-section', 'profile-referral');
  const current = context();
  const restricted = { ...current, auth: { ...current.auth, restrictedView: true } };
  const assigned = await delegate(request({ userId: 'doctor' }), restricted);
  expect(assigned.status).toBe(403);
  const response = await PUT(update, restricted);
  expect(response.status).toBe(403);
  expect(db.query).not.toHaveBeenCalled();
  expect(db.connect).not.toHaveBeenCalled();
});

it('limits the combined profile save to explicitly included referral fields and demographics', async () => {
  const update = request({ varos: 'Minta', beutaloIndokolas: null, primerMutetLeirasa: 'Korábbi leírás' });
  update.headers.set('x-patient-section', 'profile-referral');
  expect((await PUT(update, context())).status).toBe(200);
  const [patientSql] = db.tx.mock.calls.find(([query]) => query.includes('UPDATE patients SET'))!;
  expect(patientSql).toContain('varos=');
  const [sql, args] = db.tx.mock.calls.find(([query]) => query.includes('INSERT INTO patient_referral'))!;
  expect(sql).toContain('beutalo_indokolas=EXCLUDED.beutalo_indokolas');
  expect(sql).not.toMatch(/beutalo_(orvos|intezmeny)|primer_mutet_leirasa/);
  expect(args).toEqual(['p', null]);
  expect(db.tx.mock.calls.some(([query]) => /INSERT INTO patient_(dental_status|anamnesis|treatment_plans)/.test(query))).toBe(false);
});

it('permits a confirmed care change from the profile without changing other chart sections', async () => {
  const update = request({ halalDatum: day, kezeleoorvos: 'Untouched' }, 'manual', day);
  update.headers.set('x-patient-section', 'profile');
  expect((await PUT(update, context())).status).toBe(200);
  const [sql, args] = db.tx.mock.calls.find(([query]) => query.includes('UPDATE patients SET'))!;
  expect(sql).toContain('halal_datum=');
  expect(sql).not.toContain('kezeleoorvos=');
  expect(args[2]).toEqual(new Date(token));
  expect(args).toContain(day);
  expect(db.closeCare).toHaveBeenCalledTimes(1);
});

it.each(['profile', 'documents'])('never clears care status during ordinary %s writes', async section => {
  db.query.mockImplementation(async (sql: string) => ({
    rows: sql.includes('FROM patients_full') ? [{ id: 'p', updated_at: token, halal_datum: day }] : [],
  }));
  const update = request({ nev: 'Teszt', varos: 'Teszt' });
  update.headers.set('x-patient-section', section);
  expect((await PUT(update, context())).status).toBe(200);
  const [sql] = db.tx.mock.calls.find(([query]) => query.includes('UPDATE patients SET'))!;
  expect(sql).not.toContain('halal_datum=');
  expect(sql.includes('varos=')).toBe(section === 'profile');
  expect(db.closeCare).not.toHaveBeenCalled();
});

it('validates a confirmed profile death date against an omitted stored birth date', async () => {
  db.query.mockResolvedValueOnce({ rows: [{ id: 'p', updated_at: token, szuletesi_datum: '2025-11-02' }] });
  const update = request({ halalDatum: day }, 'manual', day);
  update.headers.set('x-patient-section', 'profile');
  expect((await PUT(update, context())).status).toBe(400);
  expect(db.connect).not.toHaveBeenCalled();
});
