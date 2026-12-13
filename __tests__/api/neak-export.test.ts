// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import PizZip from 'pizzip';
import { PDFDocument } from 'pdf-lib';
import { clinicalTemplate } from '@/lib/episode-clinical/model';
import type { NeakSelection } from '@/lib/neak-export';

const mocks = vi.hoisted(() => ({ query: vi.fn(), download: vi.fn(), auth: vi.fn() }));
vi.mock('@/lib/db', () => ({ getDbPool: () => ({ query: mocks.query }) }));
vi.mock('@/lib/auth-server', async original => ({
  ...await original<typeof import('@/lib/auth-server')>(), requireAuth: mocks.auth,
}));
vi.mock('@/lib/legal/patient-data-access-log', () => ({ maybeLogPatientAccess: vi.fn() }));
vi.mock('@/lib/ftp-client', () => ({ downloadFile: mocks.download }));

import { GET, POST } from '@/app/api/patients/[id]/export-neak/route';
import { POST as single } from '@/app/api/patients/[id]/generate-equity-request-pdf/route';

const patientId = crypto.randomUUID(), episodeId = crypto.randomUUID(), reviewId = crypto.randomUUID();
const baseline = crypto.randomUUID(), approved = crypto.randomUUID(), draft = crypto.randomUUID();
const op = { id: crypto.randomUUID(), filename: 'op.jpg', tags: [' OP '], fileSize: '10', filePath: 'op.jpg', links: [] };
const quote = { ...op, id: crypto.randomUUID(), filename: 'ajanlat.pdf', tags: ['Árajánlat'] };
const other = { ...quote, id: crypto.randomUUID(), links: [{ episode: crypto.randomUUID(), plan: approved, quote: true, active: true }] };
const selection = { episodeId, clinicalReviewId: reviewId, planVersionId: approved, documentIds: [op.id] };
const context = { params: { id: patientId } };
let documents: Record<string, unknown>[];
let reviewed: boolean;
let content: ReturnType<typeof clinicalTemplate>;
const run = (action: 'check' | 'preview' | 'download', chosen: NeakSelection = selection, verified?: string, file?: number, standalone = false) =>
  (standalone ? single : POST)(new NextRequest('http://localhost/api/patients/' + patientId + '/export-neak', {
    method: 'POST', body: JSON.stringify({ action, selection: chosen, verified, file }),
  }), context);

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('ENABLE_NEAK_EXPORT', 'true');
  reviewed = true;
  content = clinicalTemplate({
    nev: 'Minta Őzike Tűnde', nem: 'no', taj: '000000000', szuletesiDatum: '1970-01-02',
    email: 'minta@example.invalid', diagnozis: 'Szöveges diagnózis', kortortenetiOsszefoglalo: 'Összefoglaló.',
    szakorvosiVelemény: 'Vélemény.', primerMutetLeirasa: 'Korábbi műtét.',
  }, 'traumás sérülés');
  content.baselineStateId = baseline;
  documents = [{ ...op }, quote, other];
  mocks.auth.mockResolvedValue({ userId: 'doctor', role: 'admin' });
  mocks.download.mockResolvedValue(Buffer.from('image data'));
  mocks.query.mockImplementation(async (sql: string) => {
    if (sql.includes('INSERT INTO clinical_document_packages')) return { rows: [{ id: 'preserved' }] };
    if (sql.includes('SELECT id FROM patients')) return { rows: [{ id: patientId }] };
    if (sql.includes('FROM patient_episodes pe')) return { rows: [{ id: episodeId, title: 'Próbakezelés', status: 'open' }] };
    if (sql.includes('FROM episode_clinical_reviews r')) return { rows: reviewed ? [{
      id: reviewId, episodeId, patientId, version: 1, baseline, effectiveOn: '2026-01-01', recordedAt: '2026-02-01', content,
    }] : [] };
    if (sql.includes('FROM prosthesis_plan_versions p')) return { rows: [
      { id: draft, version: 2, baseline, approved: false, content: { description: 'Piszkozat' } },
      { id: approved, version: 1, baseline, approved: true, content: { description: 'Jóváhagyott terv', devices: [{ jaw: 'felso' }] } },
    ] };
    if (sql.includes('FROM clinical_dental_states')) return { rows: [{
      id: baseline, recorded_at: '2026-01-01', occurred_on: '2026-01-01', mode: 'assessment',
      layers: { implants: {}, prostheses: {}, teeth: { '11': { base: 'missing' }, '13': { base: 'sound' } } },
    }] };
    if (sql.includes('FROM patient_documents')) return { rows: documents };
    if (sql.includes('FROM lab_quote_requests')) return { rows: [] };
    throw new Error('Unexpected query: ' + sql);
  });
});
afterEach(() => vi.unstubAllEnvs());

describe('NEAK submission', () => {
  it('keeps the flag and clinical access guard ahead of data lookup', async () => {
    vi.stubEnv('ENABLE_NEAK_EXPORT', 'false');
    expect((await run('check')).status).toBe(404);
    vi.stubEnv('ENABLE_NEAK_EXPORT', 'true');
    mocks.auth.mockResolvedValueOnce({ role: 'technikus' });
    expect((await run('check')).status).toBe(403);
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it('does not use a patient-level alternative when review, tooth baseline or opinion is missing', async () => {
    reviewed = false;
    expect((await run('preview', { episodeId })).status).toBe(409);
    reviewed = true;
    content.anamnesis.szakorvosiVelemény = null;
    content.baselineStateId = null;
    content.basics.nev = null;
    const plan = await (await run('check')).json();
    expect(plan.isReady).toBe(false);
    expect(plan.missingFields).toContainEqual({ key: 'nev', label: 'Név' });
    expect(plan.request.issues.map((i: { message: string }) => i.message).join(' ')).toContain('szakorvosi vélemény');
    expect(plan.dentalContent.rows.every((row: { code: string }) => row.code === '?')).toBe(true);
    expect(mocks.download).not.toHaveBeenCalled();
  });

  it('allows inspection without fetching attachments and warns about a later draft', async () => {
    const response = await GET(new NextRequest('http://localhost/api/patients/' + patientId + '/export-neak?dryRun=1'), context);
    const plan = await response.json();
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(plan.request.selection.planVersionId).toBe(approved);
    expect(plan.request.available.map((d: { id: string }) => d.id)).toEqual([op.id, quote.id]);
    expect(plan.includedDocuments).toEqual([]);
    expect(plan.warnings.join(' ')).toContain('Újabb piszkozat');
    expect(plan.treatmentContent.sections[0].lines).toEqual(['Jóváhagyott terv']);
    expect(plan.isReady).toBe(false);
    expect(mocks.download).not.toHaveBeenCalled();
  });

  it('rejects stale targets, drafts and files of other treatments', async () => {
    for (const change of [{ clinicalReviewId: crypto.randomUUID() }, { planVersionId: draft }, { documentIds: [op.id, other.id] }]) {
      expect((await run('preview', { ...selection, ...change })).status).toBe(409);
    }
    expect(mocks.download).not.toHaveBeenCalled();
  });

  it('rechecks clinical completeness and metadata size before generating any files', async () => {
    expect((await run('download')).status).toBe(409);
    documents[0].fileSize = 51 * 1024 * 1024;
    expect((await run('preview')).status).toBe(413);
    documents[0].fileSize = 100;
    content.basics.nev = '';
    expect((await run('download')).status).toBe(422);
    expect(mocks.download).not.toHaveBeenCalled();
  });

  it('aborts on absent paths, failed, empty and oversized actual downloads', async () => {
    delete documents[0].filePath;
    expect((await (await run('preview')).json()).code).toBe('DOCUMENT_UNAVAILABLE');
    documents[0].filePath = op.filePath;
    mocks.download.mockRejectedValueOnce(new Error('Unavailable'));
    expect((await (await run('preview')).json()).code).toBe('DOCUMENT_DOWNLOAD_FAILED');
    mocks.download.mockResolvedValueOnce(Buffer.alloc(0));
    expect((await (await run('preview')).json()).code).toBe('DOCUMENT_EMPTY');
    mocks.download.mockResolvedValueOnce(Buffer.alloc(51 * 1024 * 1024));
    expect((await run('preview')).status).toBe(413);
  }, 30000);

  it('compares real PDF and attachment bytes, holds evidence internally and issues only the reviewed files', async () => {
    const chosen = { ...selection, doctor: { name: 'Dr. Ősz Űrlap', stamp: '12345' } };
    const plan = await (await run('preview', chosen)).json();
    expect(plan.request.previews).toHaveLength(6);
    const { verified, previews } = plan.request;
    expect(mocks.query.mock.calls.some(([sql]) => sql.includes('INSERT'))).toBe(false);
    const response = await run('download', chosen, verified);
    expect(response.status).toBe(200);
    expect(response.headers.get('x-clinical-package-id')).toBe('preserved');
    type Reader = { file(name: string): { asText(): string; asNodeBuffer(): Buffer } | null };
    const zip = new PizZip(Buffer.from(await response.arrayBuffer())) as unknown as Reader;
    expect(zip.file('Mellekletek/01_op.jpg')?.asText()).toBe('image data');
    for (const f of previews) {
      const expected = Buffer.from(f.data, 'base64');
      expect(zip.file(f.name)?.asNodeBuffer().equals(expected)).toBe(true);
      expect((await PDFDocument.load(expected)).getPageCount()).toBeGreaterThan(0);
    }
    const saved = mocks.query.mock.calls.find(([sql]) => sql.includes('INSERT INTO clinical_document_packages'))!;
    const internal = new PizZip(saved[1][3]) as unknown as Reader;
    for (const name of ['episode_clinical_review.json', 'README.txt', 'treatment_plan.txt', 'quote_requests.txt']) {
      expect(zip.file(name)).toBeNull();
      expect(internal.file(name)).not.toBeNull();
    }
    const individual = await run('download', chosen, verified, 5);
    expect(Buffer.from(await individual.arrayBuffer()).toString('base64')).toBe(previews[5].data);
    const singleForm = await (await run('preview', chosen, undefined, undefined, true)).json();
    expect(singleForm.request.previews[0].data).toBe(previews[5].data);
    mocks.download.mockResolvedValueOnce(Buffer.from('changed'));
    expect((await run('download', chosen, verified)).status).toBe(409);
    content.anamnesis.diagnozis = 'Módosult diagnózis';
    expect((await run('download', chosen, verified)).status).toBe(409);
  }, 30000);
});
