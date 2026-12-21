import type { PoolClient } from 'pg';
import { z } from 'zod';
import { isValidTajChecksum } from '@/lib/taj-validation';
import { collectSources, RULE, type Source } from '@/lib/episode-source-ledger/catalog';
import { summarize } from '@/lib/episode-source-ledger/service';

const uuid = z.string().uuid().transform(id => id.toLowerCase());
export const mergeRequest = z.union([
  z.object({ primaryPatientId: uuid, secondaryPatientIds: z.array(uuid).min(1) }).strict(),
  z.object({ primaryPatientId: uuid, secondaryPatientId: uuid }).strict()
    .transform(({ primaryPatientId, secondaryPatientId }) => ({ primaryPatientId, secondaryPatientIds: [secondaryPatientId] })),
]).refine(({ primaryPatientId, secondaryPatientIds }) =>
  new Set([primaryPatientId, ...secondaryPatientIds]).size === secondaryPatientIds.length + 1,
);

type MergeRequest = z.infer<typeof mergeRequest>;
type Profile = Record<string, unknown> & { id: string };
export class MergeConflict extends Error {
  constructor(message: string, readonly status: 403 | 404 | 409 = 409) {
    super(message);
  }
}

const review = 'A másodlagos profilhoz további adatok tartoznak. Ellenőrizd a kartonokat, és az előzményeket tartalmazó profilt válaszd elsődlegesnek. Ha több profilon van előzmény, kézi egyeztetés szükséges.';
const transferFields = ['taj', 'telefonszam', 'szuletesi_datum', 'nem', 'cim', 'varos', 'iranyitoszam'] as const;
const metadata = new Set(['id', 'nev', 'created_at', 'created_by', 'updated_at', 'updated_by', ...transferFields]);
const defaults = new Map<string, unknown>([
  ['intake_status', 'JUST_REGISTERED'],
  ['domain_revision', 1],
  ['legacy_compliance_status', 'LEGACY_UNVERIFIED'],
  ['consent_status', 'unknown'],
  ['portal_display_scale', 'normal'],
  ['kerdoiv_emlekezteto_tiltva', false],
]);

function normalized(key: string, value: unknown): string {
  const text = String(value ?? '').trim().normalize('NFC');
  if (key === 'taj') return text.replace(/[\s-]/g, '');
  if (key === 'nev') return text.toLocaleLowerCase('hu-HU').replace(/\s+/g, ' ');
  return text;
}

// Compare each registration to the ORIGINAL primary, never to a composite
// assembled from earlier donors. Email can grant portal access and stays put.
export function planRegistrationMerge(primary: Profile, sources: Profile[]) {
  if (primary.intake_status === 'DELETED') throw new MergeConflict(review);
  const patch: Record<string, string> = {};
  for (const source of sources) {
    const matches = (key: string) => {
      const expected = normalized(key, primary[key]);
      return !!expected && expected === normalized(key, source[key]);
    };
    const taj = normalized('taj', source.taj);
    if (taj && (!/^\d{9}$/.test(taj) || !isValidTajChecksum(taj))) {
      throw new MergeConflict('A másodlagos profil TAJ-számát ellenőrizni kell.');
    }
    const sameTaj = matches('taj');
    if (!matches('nev') || (!sameTaj && !matches('szuletesi_datum'))) {
      throw new MergeConflict('A neveknek egyezniük kell, és a TAJ-számnak vagy a születési dátumnak is azonosnak kell lennie.');
    }
    if (primary.halal_datum || source.halal_datum) {
      throw new MergeConflict('Elhalálozási adat szerepel a kartonon. Kézi ellenőrzés szükséges.');
    }
    if (source.email && !matches('email')) {
      throw new MergeConflict('Eltérő e-mail-cím esetén ellenőrizni kell a betegportál hozzáférését.');
    }
    for (const [key, value] of Object.entries(source)) {
      if (metadata.has(key) || key === 'email' || value == null || value === '' || defaults.get(key) === value) continue;
      throw new MergeConflict(review);
    }
    for (const key of transferFields) {
      const incoming = normalized(key, source[key]);
      if (!incoming) continue;
      const current = normalized(key, patch[key] ?? primary[key]);
      if (current && current !== incoming) {
        throw new MergeConflict('A megadott személyes adatok eltérnek. Egyeztesd a kartonokat az összevonás előtt.');
      }
      if (!current) patch[key] = String(source[key]);
    }
  }
  return patch;
}

const forms = ['patient_referral', 'patient_anamnesis', 'patient_dental_status', 'patient_treatment_plans'] as const;

// A blank registration can have a nonzero inventory: the ledger hashes each
// blank form field. "empty_or_default" alone is unsafe because it also covers
// negative answers and zeroes. Require every original digest to match today's
// locked, strictly blank forms and every decision to be the original system one.
async function assertBlankInventory(db: PoolClient, ids: string[]) {
  const batches = await db.query<{ patient_id: string; total: number; retained: number; rule_version: string; fingerprint: string }>(
    `SELECT patient_id,total,retained,rule_version,fingerprint FROM episode_inventory_batches
      WHERE patient_id=ANY($1::uuid[]) ORDER BY patient_id,run_id FOR UPDATE`, [ids]);
  for (const id of Array.from(new Set(batches.rows.map(row => row.patient_id)))) {
    const history = batches.rows.filter(row => row.patient_id === id);
    if (history.some(row => row.total !== row.retained || row.rule_version !== RULE)) throw new MergeConflict(review);
    const entries = await db.query<Source & { rule_version: string; initial: boolean }>(
      `SELECT s.*, d.previous_id IS NULL AND d.decision='retained' AND d.decided_by IS NULL AS initial
        FROM episode_source_inventory s
        LEFT JOIN episode_source_decisions d ON d.patient_id=s.patient_id AND d.source_id=s.id
        WHERE s.patient_id=$1 FOR UPDATE OF s`, [id]);
    if (history.some(row => row.total !== entries.rows.length)
      || entries.rows.some(row => !row.initial || row.rule_version !== RULE || row.issue !== 'empty_or_default'
        || row.classification !== 'retained' || row.original_episode_id !== null)) throw new MergeConflict(review);
    if (!entries.rows.length) continue;
    const current = await collectSources(db, id);
    const fingerprint = summarize(current).fingerprint;
    if (current.some(row => row.issue !== 'empty_or_default' || !forms.some(form => row.source_table === form))
      || history.some(row => row.fingerprint !== fingerprint)
      || summarize(entries.rows).fingerprint !== fingerprint) throw new MergeConflict(review);
  }
}

// Protect every incoming FK (including future tables and nonstandard FK names)
// plus legacy patient_id references without an FK. Only the four locked blank
// forms can cascade. Even one populated FK on a form must block the operation.
async function assertNoDependents(db: PoolClient, ids: string[]) {
  const { rows } = await db.query<{ check_sql: string | null }>(`
    WITH protected_tables AS (
      SELECT 'public.patients'::regclass AS rel, 'id' AS key
      UNION ALL SELECT ('public.' || name)::regclass, 'patient_id' FROM unnest($1::text[]) name
    ), incoming AS (
      SELECT c.conrelid AS rel, c.conkey[1] AS col,
        cardinality(c.conkey)=1 AND parent.attname=p.key AS supported,
        c.confrelid='public.patients'::regclass AS patient_fk
      FROM pg_constraint c
      JOIN protected_tables p ON c.confrelid=p.rel
      JOIN pg_attribute parent ON parent.attrelid=p.rel AND parent.attnum=c.confkey[1]
      WHERE c.contype='f'
    ), refs AS (
      SELECT * FROM incoming
      UNION SELECT a.attrelid,a.attnum,true,false FROM pg_attribute a
        JOIN pg_class t ON a.attrelid=t.oid
        WHERE t.relnamespace='public'::regnamespace AND t.relkind IN ('r','p')
          AND a.attname IN ('patient_id','assignee_patient_id','entity_id') AND NOT a.attisdropped
    )
    SELECT DISTINCT CASE
      -- Only the V2 mirror of this exact FK belongs to the source registration.
      -- NULL and false flags remain protected. The deletion guard checks for
      -- independent normalized history under the registration lock.
      WHEN r.supported AND r.patient_fk AND a.atttypid='uuid'::regtype
        AND n.nspname='registry' AND t.relname='patients' AND a.attname='source_uuid'
        AND current_database() ~ '^maxrehab_v2(_[a-z0-9]+_test)?$'
        AND pg_catalog.to_regnamespace('v2_sync') IS NOT NULL
        AND EXISTS (SELECT FROM pg_attribute flag WHERE flag.attrelid=r.rel
          AND flag.attname='app_managed' AND flag.atttypid='boolean'::regtype AND NOT flag.attisdropped)
      THEN 'SELECT 1 FROM registry.patients WHERE source_uuid=ANY($1::uuid[]) AND app_managed IS NOT TRUE'
      WHEN r.supported AND a.atttypid='uuid'::regtype
      THEN format('SELECT 1 FROM %I.%I WHERE %I=ANY($1::uuid[])',n.nspname,t.relname,a.attname)
      WHEN r.supported AND a.atttypid IN ('text'::regtype, 'varchar'::regtype)
      THEN format('SELECT 1 FROM %I.%I WHERE lower(%I)=ANY($1::uuid[]::text[])',n.nspname,t.relname,a.attname)
      END AS check_sql
    FROM refs r JOIN pg_class t ON t.oid=r.rel JOIN pg_namespace n ON n.oid=t.relnamespace
    JOIN pg_attribute a ON a.attrelid=t.oid AND a.attnum=r.col
    WHERE NOT (r.supported AND n.nspname='public' AND (
      (t.relname=ANY($1::text[]) AND a.attname='patient_id')
      OR (t.relname='patient_inventory_owners' AND a.attname IN ('active_id','patient_id'))
      OR (t.relname IN ('episode_inventory_batches','episode_source_inventory','episode_source_decisions') AND a.attname='patient_id')
    ))`, [forms]);
  if (!rows.length || rows.some(r => !r.check_sql)) throw new MergeConflict(review);

  // The SQL fragment contains only server-quoted catalogue identifiers. Never
  // substitute request data. Access logs and UUID mentions are not reassigned.
  const checks = rows.map(r => r.check_sql).join(' UNION ALL ');
  const blocked = await db.query(`SELECT 1 WHERE EXISTS (${checks})
    OR EXISTS (SELECT 1 FROM doctor_messages WHERE mentioned_patient_ids ?| $1::uuid[]::text[])`, [ids]);
  if (blocked.rowCount) throw new MergeConflict(review);
}

// Call inside a single transaction. Lock all registrations in UUID order before
// checking any of them. FK inserts (including episode creation) must wait.
export async function mergeRegistrations(db: PoolClient, input: MergeRequest, actor: { userId: string; email: string }) {
  const { primaryPatientId: primaryId, secondaryPatientIds: ids } = input;
  await db.query("SET LOCAL lock_timeout='3s'");
  await db.query("SET LOCAL row_security=off"); // error instead of silently checking a partial view
  const authorized = await db.query(
    "SELECT 1 FROM users WHERE id=$1 AND active IS TRUE AND role='admin' FOR SHARE", [actor.userId],
  );
  if (!authorized.rowCount) throw new MergeConflict('Az összevonáshoz aktív adminisztrátori jogosultság szükséges.', 403);
  const { rows } = await db.query<{ registration: Profile }>(
    'SELECT to_jsonb(p) AS registration FROM public.patients p WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE',
    [[primaryId, ...ids]],
  );
  const records = new Map(rows.map(({ registration }) => [registration.id, registration]));
  if (records.size !== ids.length + 1) throw new MergeConflict('Az egyik profil már nem elérhető. Frissítsd a listát.', 404);
  const primary = records.get(primaryId)!;
  const patch = planRegistrationMerge(primary, ids.map(id => records.get(id)!));

  for (const table of forms) {
    // False, 0, text, rasters and new columns are meaningful until reviewed.
    const result = await db.query<{ populated: boolean }>(`SELECT EXISTS (
        SELECT 1 FROM jsonb_each(to_jsonb(f)-'patient_id') e
        WHERE e.value NOT IN ('null'::jsonb,'""'::jsonb,'[]'::jsonb,'{}'::jsonb)
      ) AS populated FROM public.${table} f WHERE patient_id=ANY($1::uuid[]) ORDER BY patient_id FOR UPDATE`, [ids]);
    if (result.rows.some(row => row.populated)) throw new MergeConflict(review);
  }
  await assertNoDependents(db, ids);
  await assertBlankInventory(db, ids);
  const fields = Object.keys(patch);
  const archived = await db.query(`
    INSERT INTO patient_merge_archive(original_id,primary_patient_id,original_registration,empty_forms,transferred_fields,merged_by)
    SELECT p.id,$1,to_jsonb(p),jsonb_build_object(
      'patient_referral',to_jsonb(r),'patient_anamnesis',to_jsonb(a),
      'patient_dental_status',to_jsonb(d),'patient_treatment_plans',to_jsonb(t)),
      ARRAY(SELECT field FROM unnest($3::text[]) field WHERE NULLIF(to_jsonb(p)->>field,'') IS NOT NULL),$4
    FROM patients p
    LEFT JOIN patient_referral r ON r.patient_id=p.id
    LEFT JOIN patient_anamnesis a ON a.patient_id=p.id
    LEFT JOIN patient_dental_status d ON d.patient_id=p.id
    LEFT JOIN patient_treatment_plans t ON t.patient_id=p.id
    WHERE p.id=ANY($2::uuid[])`, [primaryId, ids, fields, actor.userId]);
  if (archived.rowCount !== ids.length) throw new MergeConflict(review);
  await db.query(`UPDATE patient_inventory_owners SET active_id=NULL, archived_id=patient_id
    WHERE active_id=ANY($1::uuid[])`, [ids]);
  const retired = await db.query(`DELETE FROM patients p USING patient_merge_archive a
    WHERE p.id=a.original_id AND p.id=ANY($1::uuid[]) AND a.primary_patient_id=$2
      AND a.original_registration=to_jsonb(p)`, [ids, primaryId]).catch((error: unknown) => {
    // Let the caller roll back the archive and the entire merge batch.
    if ((error as { code?: string })?.code === '23503') throw new MergeConflict(review);
    throw error;
  });
  if (retired.rowCount !== ids.length) throw new MergeConflict(review);

  // Only names from transferFields reach the SET list. Copy in one update to
  // invalidate stale editors, even when no empty demographic fields were filled.
  const assignments = fields.map((f, i) => `${f}=$${i + 3}`);
  const changed = await db.query(`UPDATE patients SET ${[...assignments, 'updated_at=now()', 'updated_by=$2',
    'domain_revision=domain_revision+1'].join(', ')} WHERE id=$1`, [primaryId, actor.email, ...Object.values(patch)]);
  if (changed.rowCount !== 1) throw new MergeConflict(review);
  const audit = await db.query(`INSERT INTO patient_changes
      (patient_id,field_name,field_display_name,old_value,new_value,changed_by,changed_at)
    SELECT $1::uuid,'merge','Üres regisztráció összevonása',original_id::text,$1::uuid::text,$3,now()
    FROM unnest($2::uuid[]) original_id`, [primaryId, ids, actor.email]);
  if (audit.rowCount !== ids.length) throw new MergeConflict(review);
}
