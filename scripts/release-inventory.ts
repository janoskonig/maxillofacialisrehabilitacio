import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { releaseCatalog, RULE, type Source } from '../lib/episode-source-ledger/catalog';
import { summarize } from '../lib/episode-source-ledger/service';

type Item = Pick<Source, 'source_table' | 'source_key' | 'field_path' | 'classification' | 'fingerprint'> & {
  patient_id: string;
};

// For use only inside the release's transaction, after all application tables
// have been locked against writes. No clinical values or previews in staging.
export async function releaseInventory(db: PoolClient, inTime: () => void, log: (msg: string) => void) {
  const patients = (await db.query<{ id: string }>('SELECT id FROM patients ORDER BY id')).rows;
  const expected = new Map<string, string>();
  await db.query('CREATE TEMP TABLE release_entries ON COMMIT DROP AS ' + releaseCatalog + ' WITH NO DATA');
  for (const phase of ['dry', 'initial', 'repeat']) {
    inTime();
    log('inventory ' + phase);
    await db.query('TRUNCATE pg_temp.release_entries');
    await db.query('INSERT INTO pg_temp.release_entries ' + releaseCatalog);
    inTime();
    const groups = new Map<string, Item[]>(patients.map(p => [p.id, []]));
    const signatures = await db.query<Item>(
      'SELECT patient_id, source_table, source_key, field_path, classification, fingerprint FROM pg_temp.release_entries',
    );
    for (const row of signatures.rows) {
      const group = groups.get(row.patient_id);
      if (!group) throw new Error('unexpected owner');
      group.push(row);
    }
    const summaries = Array.from(groups, ([patient_id, rows]) => {
      const summary = summarize(rows);
      if (summary.invalid !== 0) throw new Error('invalid source');
      if (phase === 'dry') expected.set(patient_id, summary.fingerprint);
      if (expected.get(patient_id) !== summary.fingerprint) throw new Error('source drift');
      return { patient_id, ...summary };
    });
    if (phase === 'dry') continue;
    inTime();
    const run = randomUUID();
    const batches = await db.query(
      `INSERT INTO episode_inventory_batches
        (run_id,patient_id,rule_version,fingerprint,total,proven,retained,review,invalid,by_source)
       SELECT $1,patient_id,$2,fingerprint,total,proven,retained,review,invalid,"bySource"
       FROM jsonb_to_recordset($3::jsonb) AS b(patient_id uuid,fingerprint text,total int,
          proven int,retained int,review int,invalid int,"bySource" jsonb)`,
      [run, RULE, JSON.stringify(summaries)],
    );
    if (batches.rowCount !== patients.length) throw new Error('missing batch');
    inTime();
    // Bound the row-trigger work per statement, even for wide histories.
    let created = 0;
    for (let i = 0; i < patients.length; i += 25) {
      inTime();
      const owners = patients.slice(i, i + 25).map(p => p.id);
      const result = await db.query(
        `WITH added AS (
          INSERT INTO episode_source_inventory(run_id,patient_id,rule_version,source_table,source_key,field_path,
            source_version,source_time,document_id,original_episode_id,classification,issue,fingerprint)
          SELECT $1,patient_id,$2,source_table,source_key,field_path,source_version,source_time,document_id,
            original_episode_id,classification,issue,fingerprint FROM pg_temp.release_entries
          WHERE patient_id = ANY($3::uuid[])
          ON CONFLICT (patient_id,source_table,source_key,field_path,fingerprint,rule_version) DO NOTHING
          RETURNING id,patient_id,classification,original_episode_id,issue
        )
        INSERT INTO episode_source_decisions(patient_id,source_id,decision,episode_id,reason)
          SELECT patient_id,id,classification,CASE WHEN classification='proven' THEN original_episode_id END,issue FROM added`,
        [run, RULE, owners],
      );
      created += result.rowCount ?? 0;
    }
    if (created !== (phase === 'initial' ? signatures.rows.length : 0)) throw new Error('inventory count');
    inTime();
  }
}
