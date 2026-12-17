import { createHash, randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { HttpError } from '../auth-server';
import { collectSources, RULE, type Source } from './catalog';

const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
type SourceSignature = Pick<Source, 'source_table' | 'source_key' | 'field_path' | 'classification' | 'fingerprint'>;
const key = (s: SourceSignature) => JSON.stringify([s.source_table, s.source_key, s.field_path]);

export function summarize(rows: SourceSignature[]) {
  const counts = { proven: 0, retained: 0, review: 0, invalid: 0 };
  const groups = new Map<string, string[]>();
  const seen = new Set<string>();
  for (const row of rows) {
    const k = key(row);
    if (seen.has(k)) throw new Error('Ismétlődő forráskulcs.');
    seen.add(k);
    counts[row.classification]++;
    const list = groups.get(row.source_table) ?? [];
    list.push(hash([k, row.fingerprint]));
    groups.set(row.source_table, list);
  }
  const bySource = Object.fromEntries(
    Array.from(
      groups,
      ([name, list]) => [name, { count: list.length, fingerprint: hash(list.sort()) }] as const,
    ).sort(),
  );
  if (Object.values(counts).reduce((a, b) => a + b, 0) !== rows.length)
    throw new Error('Hibás forrásösszesítés.');
  return { total: rows.length, ...counts, bySource, fingerprint: hash(bySource) };
}

export async function inLedgerTransaction<T>(
  pool: Pool,
  write: boolean,
  work: (db: PoolClient) => Promise<T>,
) {
  const db = await pool.connect();
  try {
    await db.query(write ? 'BEGIN' : 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await db.query("SET LOCAL lock_timeout='3s'");
    const result = await work(db);
    await db.query(write ? 'COMMIT' : 'ROLLBACK');
    return result;
  } catch (e) {
    await db.query('ROLLBACK');
    throw e;
  } finally {
    db.release();
  }
}

async function lockPatient(db: PoolClient, patientId: string) {
  const patient = await db.query('SELECT id FROM patients WHERE id=$1 FOR UPDATE', [patientId]);
  if (!patient.rowCount) throw new HttpError(404, 'A beteg nem található.');
}

/** Called inside one transaction per patient. No clinical INSERT, UPDATE or DELETE. */
export async function inventoryPatient(db: PoolClient, patientId: string, runId?: string) {
  if (runId) await lockPatient(db, patientId);
  const rows = await collectSources(db, patientId);
  const s = summarize(rows);
  if (!runId) return { ...s, created: 0 };
  await db.query(
    `INSERT INTO episode_inventory_batches
      (run_id,patient_id,rule_version,fingerprint,total,proven,retained,review,invalid,by_source)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [runId, patientId, RULE, s.fingerprint, s.total, s.proven, s.retained, s.review, s.invalid, s.bySource],
  );
  const result = await db.query(
    `WITH added AS (
      INSERT INTO episode_source_inventory(run_id,patient_id,rule_version,source_table,source_key,field_path,
          source_version,source_time,document_id,original_episode_id,classification,issue,fingerprint)
      SELECT $1,$2,$3,source_table,source_key,field_path,source_version,source_time,document_id,
        original_episode_id,classification,issue,fingerprint
      FROM jsonb_to_recordset($4::jsonb) AS x(source_table text, source_key text, field_path text,
        source_version text,source_time text,document_id uuid,original_episode_id uuid,
        classification text,issue text,fingerprint text)
      ON CONFLICT (patient_id,source_table,source_key,field_path,fingerprint,rule_version) DO NOTHING
      RETURNING *
    )
    INSERT INTO episode_source_decisions(patient_id,source_id,decision,episode_id,reason)
      SELECT patient_id,id,classification,CASE WHEN classification='proven' THEN original_episode_id END,issue FROM added`,
    [runId, patientId, RULE, JSON.stringify(rows.map(({ preview, review_episode_id, ...entry }) => entry))],
  );
  if (summarize(await collectSources(db, patientId)).fingerprint !== s.fingerprint) {
    throw new HttpError(409, 'A forrás megváltozott, ismételje meg a beteg egyeztetését.');
  }
  return { ...s, created: result.rowCount ?? 0 };
}

type DecisionRow = Source & {
  id: string;
  decisionId: string;
  decision: string;
  episodeId: string | null;
  reason: string;
};
async function currentItems(db: PoolClient, patientId: string) {
  const current = new Map((await collectSources(db, patientId)).map((s) => [key(s), s]));
  const { rows } = await db.query<DecisionRow>(
    `SELECT s.*, d.id AS "decisionId", d.decision, d.episode_id AS "episodeId", d.reason
       FROM episode_source_inventory s JOIN episode_source_decisions d ON d.source_id=s.id AND d.patient_id=s.patient_id
      WHERE s.patient_id=$1 AND s.rule_version=$2 AND s.classification IN ('review','retained')
        AND s.issue<>'empty_or_default'
        AND NOT EXISTS(SELECT 1 FROM episode_source_decisions n WHERE n.previous_id=d.id)
      ORDER BY s.classification DESC,s.source_table,s.source_time DESC,s.field_path`,
    [patientId, RULE],
  );
  return rows.flatMap((row) => {
    const src = current.get(key(row));
    if (!src || src.fingerprint !== row.fingerprint || src.classification !== row.classification) return [];
    return [
      {
        ...src,
        id: row.id,
        decisionId: row.decisionId,
        decision: row.decision,
        episodeId: row.episodeId,
        reason: row.decision === 'retained' || row.decision === 'review' ? null : row.reason,
      },
    ];
  });
}

// A same-patient UUID alone is insufficient if its ancestry crosses patients
// or loops. The picker and write path use the very same eligibility check.
const eligibleTargets = `WITH RECURSIVE eligible AS (
  SELECT id FROM patient_episodes WHERE patient_id=$1 AND parent_episode_id IS NULL
  UNION SELECT p.id FROM patient_episodes p JOIN eligible x ON p.parent_episode_id=x.id
    WHERE p.patient_id=$1
) `;

export async function listSourceReviews(db: PoolClient, patientId: string) {
  const items = await currentItems(db, patientId);
  const episodes = await db.query<{ id: string; title: string; day: string }>(
    `${eligibleTargets}SELECT id,coalesce(nullif(case_title,''),nullif(chief_complaint,''),'Kezelés') AS title,
      (opened_at AT TIME ZONE 'Europe/Budapest')::date::text AS day
      FROM patient_episodes WHERE patient_id=$1 AND id IN (SELECT id FROM eligible) ORDER BY opened_at DESC,id`,
    [patientId],
  );
  return { items, episodes: episodes.rows };
}

export const choiceSchema = z
  .object({
    requestKey: z.string().uuid(),
    sourceId: z.string().uuid(),
    expectedDecisionId: z.string().uuid(),
    decision: z.enum(['linked', 'separate', 'deferred']),
    reason: z.string().trim().min(1).max(1000),
    episodeId: z.string().uuid().nullable(),
  })
  .strict()
  .refine((c) => (c.decision === 'linked') === !!c.episodeId);
type Choice = z.infer<typeof choiceSchema>;

export async function recordSourceChoice(db: PoolClient, patientId: string, actorId: string, c: Choice) {
  await lockPatient(db, patientId);
  const actor = await db.query(
    "SELECT 1 FROM users WHERE id=$1 AND active IS TRUE AND role IN ('admin','fogpótlástanász')",
    [actorId],
  );
  if (!actor.rowCount) throw new HttpError(403, 'Nincs jogosultság.');
  const retry = (
    await db.query(`SELECT * FROM episode_source_decisions WHERE request_key=$1`, [c.requestKey])
  ).rows[0];
  if (retry) {
    if (
      retry.patient_id !== patientId ||
      retry.source_id !== c.sourceId ||
      retry.previous_id !== c.expectedDecisionId ||
      retry.decided_by !== actorId ||
      retry.decision !== c.decision ||
      retry.episode_id !== c.episodeId ||
      retry.reason !== c.reason
    )
      throw new HttpError(409, 'Az ismétlési kulcs másik döntéshez tartozik.');
    return retry.id;
  }
  const source = (await currentItems(db, patientId)).find((item) => item.id === c.sourceId);
  if (!source || source.decisionId !== c.expectedDecisionId)
    throw new HttpError(409, 'A forrás vagy a döntés megváltozott. Frissítse a jegyzéket.');
  if (c.episodeId) {
    if (source.issue === 'appointment_phase_unassigned' && source.review_episode_id !== c.episodeId)
      throw new HttpError(409, 'Az időpont munkafázisa másik epizódhoz tartozik.');
    if (source.original_episode_id && source.original_episode_id !== c.episodeId)
      throw new HttpError(409, 'A megadott epizód eltér a dokumentált eredettől.');
    const ep = await db.query('SELECT id FROM patient_episodes WHERE patient_id=$1 AND id=$2 FOR UPDATE', [
      patientId,
      c.episodeId,
    ]);
    if (!ep.rowCount) throw new HttpError(404, 'A beteg epizódja nem található.');
  }
  const id = randomUUID();
  await db.query(
    `INSERT INTO episode_source_decisions(id,patient_id,source_id,previous_id,decision,episode_id,reason,decided_by,request_key)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [
      id,
      patientId,
      c.sourceId,
      c.expectedDecisionId,
      c.decision,
      c.episodeId,
      c.reason,
      actorId,
      c.requestKey,
    ],
  );
  const after = await currentItems(db, patientId);
  if (!after.some((s) => s.id === source.id && s.decisionId === id))
    throw new HttpError(409, 'Időközben változott a forrás.');
  return id;
}
