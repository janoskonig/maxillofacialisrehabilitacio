import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { PoolClient } from 'pg';
import { inventoryPatient } from '../lib/episode-source-ledger/service';

const base = '128_appointment_notification_retries.sql';
const migrations = [
  '129_rehabilitation_episodes.sql',
  '130_guided_exams.sql',
  '131_ohip_episode_anchor.sql',
  '132_episode_source_ledger.sql',
  '133_portal_habits.sql',
  '134_patient_merge_archive.sql',
  '135_clinical_write_stop.sql',
];
const newTables = [
  'legacy_clinical_review_refs', 'clinical_visits', 'clinical_exams', 'exam_drafts',
  'exam_draft_versions', 'clinical_review_links', 'clinical_interventions',
  'ohip14_episode_anchors', 'episode_inventory_batches', 'episode_source_inventory',
  'episode_source_decisions', 'episode_portal_habits', 'patient_merge_archive',
  'patient_inventory_owners', 'clinical_write_control',
];

function check(condition: unknown, reason: string): asserts condition {
  if (!condition) throw new Error(reason);
}

function sql(file: string) {
  return readFileSync(resolve(__dirname, '../database', file), 'utf8').replace(/\r\n/g, '\n');
}

// Use the checked-in SQL verbatim, but own the single outer transaction here.
export function releasePlan() {
  const steps = migrations.map(name => {
    const source = sql('migrations/' + name);
    const match = /^(?:(?:--[^\n]*)?\n)*BEGIN;\n([\s\S]+)\nCOMMIT;\s*$/.exec(source);
    check(match && !/^\s*(BEGIN|COMMIT|ROLLBACK|END TRANSACTION)\s*;/im.test(match[1]), 'transaction');
    return { name, body: match[1] };
  });
  const report = (name: string) => {
    const stmt = sql(name).match(/^WITH\b[^;]*;/m)?.[0];
    check(stmt && stmt.includes(' AS ') && stmt.includes(' ORDER BY '), 'report');
    return stmt;
  };
  return { steps, pre: report('episode-preflight.sql'), post: report('episode-rehearsal-check.sql') };
}

async function state(db: PoolClient) {
  const { rows } = await db.query<{ name: string }>(
    'SELECT name FROM public.node_migrations WHERE name = ANY($1::text[])', [[base, ...migrations]],
  );
  check(rows.some(r => r.name === base), 'baseline');
  const tables = await db.query(
    "SELECT name FROM unnest($1::text[]) t(name) WHERE to_regclass('public.' || name) IS NOT NULL", [newTables],
  );
  if (rows.length === 1 && tables.rowCount === 0) return 'pending';
  check(rows.length === 1 + migrations.length && tables.rowCount === newTables.length, 'incomplete');
  const control = await db.query('SELECT paused FROM public.clinical_write_control WHERE singleton');
  check(control.rowCount === 1, 'control');
  return 'ready';
}

async function tables(db: PoolClient, parents = false) {
  const result = await db.query<{ name: string }>(
    "SELECT format('ONLY public.%I', c.relname) AS name FROM pg_class c " +
    "WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','p') AND ($1 OR c.relkind='r') AND NOT EXISTS " +
    "(SELECT 1 FROM pg_depend d WHERE d.classid='pg_class'::regclass AND d.objid=c.oid AND d.deptype='e') " +
    'ORDER BY c.oid', [parents],
  );
  return result.rows.map(row => row.name);
}

// Detect any changed row version during the read-only backup without blocking
// other writers during the network transfer. Read leaf partitions once each.
// Only the digests of row identifiers cross the connection, never the values.
async function versions(db: PoolClient, names: string[]) {
  const result = await db.query(names.map((name, i) =>
    'SELECT ' + i + " AS n, sha256(convert_to(string_agg(ctid::text || ':' || xmin::text, ',' ORDER BY ctid), 'UTF8')) AS digest FROM " + name,
  ).join(' UNION ALL ') + ' ORDER BY n');
  return JSON.stringify(result.rows);
}

async function preflight(db: PoolClient, query: string) {
  const { rows } = await db.query(query);
  const errors = rows.filter(r => r.kategoria === 'Hiba');
  check(errors.length === 9 && errors.every(r => Number(r.darab) === 0), 'preflight');
  check(rows.filter(r => r.kategoria === 'Leltár').length === 12, 'counts');
  return JSON.stringify(rows);
}

type Backup = () => Promise<{ status: string; id?: string }>;
type Report = (message: string) => void;

// Use a dedicated connection. No patient data, raw driver errors or credentials
// may be passed to the deployment log. The caller destroys the connection.
export async function release(db: PoolClient, backup: Backup, log: Report) {
  await db.query('BEGIN ISOLATION LEVEL READ COMMITTED');
  try {
    await db.query("SET LOCAL lock_timeout='3s'; SET LOCAL statement_timeout='60s'; SET LOCAL idle_in_transaction_session_timeout='300s'");
    const { rows } = await db.query("SELECT pg_try_advisory_xact_lock(hashtext('maxrehab.episode.129-135')) AS ok");
    check(rows[0].ok, 'busy');
    if (await state(db) === 'ready') {
      await db.query('COMMIT');
      log('schema ready');
      return;
    }
    const plan = releasePlan();
    log('preflight');
    const before = await preflight(db, plan.pre);
    const names = await tables(db);
    const old = await versions(db, names);
    log('starting backup');
    const saved = await backup();
    check(saved.status === 'verified' && saved.id && /^pre-episode-[0-9T:.\-]+Z$/.test(saved.id), 'backup');
    log('verified ' + saved.id);
    // NOWAIT refuses to cut across an existing write. Readers may continue
    // until the relevant DDL. Keep the write barrier only through COMMIT.
    const all = await tables(db, true);
    const started = Date.now();
    const inTime = () => check(Date.now() - started < 45000, 'maintenance timeout');
    await db.query("SET LOCAL jit=off; SET LOCAL statement_timeout='10s'");
    await db.query('LOCK TABLE ' + all.join(', ') + ' IN SHARE ROW EXCLUSIVE MODE NOWAIT');
    check(JSON.stringify(names) === JSON.stringify(await tables(db)) && old === await versions(db, names), 'write during backup');
    check(before === await preflight(db, plan.pre), 'preflight changed');
    check(await state(db) === 'pending', 'schema changed');
    for (const step of plan.steps) {
      log('applying ' + step.name);
      await db.query(step.body);
      await db.query('INSERT INTO public.node_migrations(name) VALUES($1)', [step.name]);
    }
    await db.query("SET LOCAL TIME ZONE 'UTC'");
    log('inventory');
    const patients = (await db.query<{ id: string }>('SELECT id FROM patients ORDER BY id')).rows;
    const first = randomUUID();
    const second = randomUUID();
    for (const { id } of patients) {
      inTime();
      const expected = await inventoryPatient(db, id);
      check(expected.invalid === 0, 'invalid');
      const added = await inventoryPatient(db, id, first);
      check(added.fingerprint === expected.fingerprint && added.created === expected.total, 'inventory');
    }
    for (const { id } of patients) {
      inTime();
      const repeat = await inventoryPatient(db, id, second);
      check(repeat.invalid === 0 && repeat.created === 0, 'duplicate');
    }
    log('validating');
    await db.query('SET CONSTRAINTS ALL IMMEDIATE');
    check(await state(db) === 'ready', 'migration');
    const validation = await db.query(plan.post);
    check(validation.rowCount === 9 && validation.rows.every(r => Number(r.hibak) === 0), 'checks');
    check(before === await preflight(db, plan.pre), 'drift');
    inTime();
    const result = await db.query('COMMIT');
    check(result.command === 'COMMIT', 'commit');
    log('committed 129-135 verified');
  } catch (error) {
    await db.query('ROLLBACK').catch(() => {});
    throw error;
  }
}
