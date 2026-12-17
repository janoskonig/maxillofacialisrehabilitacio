import { afterEach, describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { GET } from '@/app/api/patients/[id]/chart/export/route';
import { getDbPool } from '@/lib/db';
import { collectRecords } from '@/lib/patient-chart/export-source';
import { patientExportRow } from '@/lib/patient-chart/patient-export';
import { withRollback } from './helpers/db';
import { authedRequest } from './helpers/auth';
import { cleanupCreated, createTestEpisode, createTestPatient, createTestUser } from './helpers/factories';

afterEach(cleanupCreated);
describe('patient workbook authorization and source', () => {
  it('keeps every self-report in its original episode and out of the research dataset', async () => {
    await withRollback(async (db) => {
      const { id } = await createTestPatient(db);
      const episode = await createTestEpisode(db, id);
      for (const version of [1, 2]) {
        await db.query(
          `INSERT INTO episode_portal_habits(patient_id,episode_id,version,answers,request_key,request_hash)
           VALUES($1,$2,$3,$4,gen_random_uuid(),'internal-hash')`,
          [id, episode.id, version, { dohanyzasSzam: String(version), felsoFogpotlasElegedett: false }],
        );
      }
      const chart = (await collectRecords(db, [id], 'patient')).get(id)!;
      const row = patientExportRow(chart);
      expect(row).toMatchObject({
        e01_portal01_source: 'patient_portal',
        e01_portal01_answers_dohanyzas_szam: '1',
        e01_portal02_answers_dohanyzas_szam: '2',
        e01_portal02_answers_felso_fogpotlas_elegedett: false,
        e01_portal02_episode_id: episode.id,
      });
      expect(JSON.stringify(chart.portal)).not.toMatch(/request_key|request_hash|internal-hash/);
      expect((await collectRecords(db, [id], 'research')).get(id)?.portal).toBeUndefined();
    });
  });

  it('reads every episode of just one patient and leaves the lock unchanged', async () => {
    const user = { ...(await createTestUser()), role: 'fogpótlástanász' as const };
    const patient = await createTestPatient();
    const other = await createTestPatient();
    const first = await createTestEpisode(undefined, patient.id, { status: 'closed' });
    const second = await createTestEpisode(undefined, patient.id, { status: 'paused' });
    await createTestEpisode(undefined, other.id);
    const db = getDbPool();
    const lock = async () =>
      (await db.query('SELECT updated_at FROM patients WHERE id=$1', [patient.id])).rows[0];
    const before = await lock();
    const url = 'http://test.local/api/patients/' + patient.id + '/chart/export?episodeId=' + first.id;
    const context = { params: { id: patient.id } };
    const res = await GET(await authedRequest(url, { user }), context);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('no-store');
    const book = XLSX.read(Buffer.from(await res.arrayBuffer()), { type: 'buffer' });
    const sheet = book.Sheets[book.SheetNames[0]];
    const [row] = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet);
    expect(row.beteg_azon).toEqual(patient.id);
    expect(row.epizod_db).toEqual(2);
    expect([row.e01_azon, row.e02_azon].sort()).toEqual([first.id, second.id].sort());
    expect(JSON.stringify(row)).not.toContain(other.id);
    expect(await lock()).toEqual(before);
    const source = await collectRecords(db, [patient.id], 'research');
    expect(source.get(patient.id)?.epizod).toHaveLength(2);
    expect(source.get(patient.id)?.beteg).toBeUndefined();
    for (const denied of [
      { ...user, role: 'technikus' as const },
      { ...user, restrictedView: true },
    ]) {
      expect((await GET(await authedRequest(url, { user: denied }), context)).status).toBe(403);
    }
  });
});
