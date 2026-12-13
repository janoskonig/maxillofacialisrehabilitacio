import { afterEach, expect, it, vi } from 'vitest';
import PizZip from 'pizzip';
import * as db from '@/lib/db';
import { POST } from '@/app/api/patients/[id]/export-neak/route';
import { clinicalTemplate } from '@/lib/episode-clinical/model';
import { withRollback } from './helpers/db';
import { createTestUser, createTestPatient, createTestEpisode } from './helpers/factories';
import { authedRequest } from './helpers/auth';

vi.mock('@/lib/ftp-client', () => ({
  downloadFile: async (name: string) => Buffer.from('synthetic original ' + name),
}));
vi.mock('@/lib/legal/patient-data-access-log', () => ({ maybeLogPatientAccess: vi.fn() }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it('issues the previewed NEAK ZIP while keeping raw sources in a separate PostgreSQL archive', async () => {
  vi.stubEnv('ENABLE_NEAK_EXPORT', 'true');
  await withRollback(async client => {
    // All reads and the archive INSERT use the same test transaction.
    vi.spyOn(db, 'getDbPool').mockReturnValue(client as unknown as ReturnType<typeof db.getDbPool>);
    const user = await createTestUser(client, { role: 'admin' });
    const { id } = await createTestPatient(client);
    const episode = await createTestEpisode(client, id);
    const content = clinicalTemplate({
      nev: 'NEAK Próba Őzike Tűnde', nem: 'no', taj: '000000000', szuletesiDatum: '1970-01-02',
      diagnozis: 'Szöveges diagnózis', kortortenetiOsszefoglalo: 'Összefoglaló.',
      szakorvosiVelemény: 'Vélemény.', primerMutetLeirasa: 'Korábbi műtét.',
    }, 'traumás sérülés');
    const insertId = async (sql: string, values: unknown[]) => (await client.query(sql + ' RETURNING id', values)).rows[0].id as string;
    const event = async (kind: string) => insertId(`INSERT INTO prosthesis_clinical_events
      (patient_id,episode_id,kind,occurred_on,time_precision,source,recorded_by,request_key)
      VALUES($1,$2,$3,'2025-01-15','day','Teszt',$4,gen_random_uuid())`, [id, episode.id, kind, user.id]);
    const intake = await event('episode_clinical_reviewed');
    const baseline = await insertId(`INSERT INTO clinical_dental_states(patient_id,event_id,mode,layers)
      VALUES ($1,$2,'assessment',$3::jsonb)`, [id, intake, { teeth: { 11: { base: 'sound' }, 12: { base: 'missing' } }, implants: {}, prostheses: {} }]);
    content.baselineStateId = baseline;
    const clinicalReviewId = await insertId(`INSERT INTO episode_clinical_reviews
      (patient_id,episode_id,version,event_id,effective_on,source,content,recorded_by)
      VALUES($1,$2,1,$3,'2025-01-15','Teszt',$4::jsonb,$5)`, [id, episode.id, intake, content, user.id]);
    const planVersionId = await insertId(`INSERT INTO prosthesis_plan_versions
      (patient_id,episode_id,baseline_state_id,version,event_id,content,approved)
      VALUES ($1,$2,$3,1,$4,$5::jsonb,TRUE)`, [id, episode.id, baseline, await event('plan_approved'),
      { description: 'Minta kezelési terv', devices: [], treatments: [] }]);
    const attach = (name: string, tag: string) => insertId(`INSERT INTO patient_documents
      (patient_id,filename,file_path,file_size,uploaded_by,tags) VALUES($1,$2,$2,500,$3,$4::jsonb)`,
      [id, name, user.email, JSON.stringify([tag])]);
    const op = await attach('op.jpg', 'OP');
    const linked = await attach('elso.pdf', 'Árajánlat');
    await attach('ujabb.pdf', 'Árajánlat');
    await client.query(`INSERT INTO episode_financing_events
      (event_id,patient_id,episode_id,plan_version_id,version,effective_on,mode,status,currency,reason,document_ids,cost_breakdown)
      VALUES ($1,$2,$3,$4,1,'2025-01-15','equity','pending','HUF','Próba',$5::uuid[],$6::jsonb)`,
      [await event('financing_changed'), id, episode.id, planVersionId, [linked], { laboratory: { enabled: true, quoteDocumentIds: [linked] } }]);
    const selection = { episodeId: episode.id, clinicalReviewId, planVersionId, documentIds: [op, linked] };
    const call = async (action: string, verified?: string) => POST(await authedRequest(`http://test.local/api/patients/${id}/export-neak`, {
      user: { ...user, role: 'admin' }, method: 'POST', body: { action, selection, verified },
    }), { params: { id } });

    const preview = await call('preview');
    expect(preview.status).toBe(200);
    const { request } = await preview.json();
    expect(request.available.find((d: { id: string }) => d.id === linked)).toMatchObject({ linked: true, quote: true });
    const result = await call('download', request.verified);
    expect(result.status).toBe(200);
    const saved = (await client.query('SELECT archive FROM clinical_document_packages WHERE patient_id=$1', [id])).rows;
    expect(saved).toHaveLength(1);
    type ZipReader = { files: Record<string, { asNodeBuffer(): Buffer }> };
    const zip = new PizZip(Buffer.from(await result.arrayBuffer())) as unknown as ZipReader;
    const internal = new PizZip(saved[0].archive) as unknown as ZipReader;
    expect(internal.files['episode_clinical_review.json']).toBeTruthy();
    expect(Object.keys(zip.files)).toHaveLength(8);
    expect(Object.keys(zip.files).join(' ')).not.toMatch(/\.json|\.txt|ujabb/);
    expect(Object.keys(zip.files).join(' ')).toContain('elso.pdf');
    for (const item of request.previews) expect(zip.files[item.name].asNodeBuffer().toString('base64')).toBe(item.data);
    expect((await client.query('SELECT id FROM patient_documents WHERE patient_id=$1', [id])).rows).toHaveLength(3);
  });
});
