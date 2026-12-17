import { createHash } from 'crypto';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { HttpError } from '@/lib/auth-server';
import { getDbPool } from '@/lib/db';
import type { MissingItem } from '@/lib/patient-data-completeness';

const text = z
  .string()
  .trim()
  .max(500)
  .refine((v) => !v.includes('\0'))
  .nullable();
const flag = z.boolean().nullable();
const answersSchema = z
  .object({
    dohanyzasSzam: text,
    alkoholfogyasztas: text,
    felsoFogpotlasElegedett: flag,
    felsoFogpotlasProblema: text,
    alsoFogpotlasElegedett: flag,
    alsoFogpotlasProblema: text,
  })
  .strict();

export const habitsCommand = z
  .object({
    episodeId: z.string().uuid(),
    version: z.number().int().min(0),
    requestKey: z.string().uuid(),
    answers: answersSchema
      .partial()
      .refine((answers) => Object.values(answers).some((v) => v != null && v !== '')),
  })
  .strict();

export type HabitAnswers = z.infer<typeof answersSchema>;
export type HabitSubmission = {
  id: string;
  version: number;
  submittedAt: string;
  answers: HabitAnswers;
};
type Eligibility = {
  felsoFogpotlasVan: boolean | null;
  alsoFogpotlasVan: boolean | null;
};
export type HabitEpisode = Eligibility & {
  episodeId: string;
  openedOn: string;
  editable: boolean;
  version: number;
  submittedAt: string | null;
  answers: HabitAnswers | null;
};
type Context = HabitEpisode & {
  patientId: string;
  optedOut: boolean;
  suppressed: string[];
  smokingKnown: boolean;
  alcoholKnown: boolean;
  upperKnown: boolean;
  lowerKnown: boolean;
};
type Db = Pick<PoolClient, 'query'>;
const conflict = (message: string) => new HttpError(409, message, 'PORTAL_HABITS_CONFLICT');

export function mergeHabits(episode: HabitEpisode, patch: Partial<HabitAnswers>): HabitAnswers {
  const prior = episode.answers;
  const answers: HabitAnswers = {
    dohanyzasSzam: patch.dohanyzasSzam || prior?.dohanyzasSzam || null,
    alkoholfogyasztas: patch.alkoholfogyasztas || prior?.alkoholfogyasztas || null,
    felsoFogpotlasElegedett: null,
    felsoFogpotlasProblema: null,
    alsoFogpotlasElegedett: null,
    alsoFogpotlasProblema: null,
  };
  for (const jaw of ['felso', 'also'] as const) {
    const rating = `${jaw}FogpotlasElegedett` as const;
    const problem = `${jaw}FogpotlasProblema` as const;
    if (episode[`${jaw}FogpotlasVan`] !== true) {
      if (patch[rating] != null || patch[problem])
        throw conflict('A fogpótlás adatai megváltoztak. Frissítse az adatokat.');
      continue;
    }
    answers[rating] = patch[rating] ?? prior?.[rating] ?? null;
    if (answers[rating] === false) answers[problem] = patch[problem] || prior?.[problem] || null;
    else if (patch[problem]) throw new HttpError(400, 'Probléma csak elégedetlenség esetén adható meg.');
  }
  if (!Object.values(answers).some((v) => v != null))
    throw new HttpError(400, 'Adjon meg legalább egy választ.');
  return answers;
}

// Only explicit, non-superseded clinician observations may change which
// satisfaction questions apply. Legacy answers suppress duplicate reminders
// but never become reports in this or any later episode.
export async function habitContexts(db: Db, patientId: string, episodeId?: string) {
  const { rows } = await db.query<Context>(
    `SELECT e.id AS "episodeId", e.patient_id AS "patientId",
       (e.opened_at AT TIME ZONE 'Europe/Budapest')::date::text AS "openedOn",
       e.status='open' AND p.halal_datum IS NULL AND p.intake_status IS DISTINCT FROM 'DELETED' AS editable,
       p.kerdoiv_emlekezteto_tiltva IS TRUE AS "optedOut",
       ARRAY(SELECT field_key FROM patient_field_na WHERE patient_id=e.patient_id
              AND reason_code IS DISTINCT FROM 'meg_nem_kerdeztek') AS suppressed,
       COALESCE(h.version,0) AS version, h.submitted_at AS "submittedAt", h.answers,
       COALESCE(c.upper_present,d.felso_fogpotlas_van) AS "felsoFogpotlasVan",
       COALESCE(c.lower_present,d.also_fogpotlas_van) AS "alsoFogpotlasVan",
       c.smoking IS TRUE OR NULLIF(btrim(a.dohanyzas_szam),'') IS NOT NULL AS "smokingKnown",
       c.alcohol IS TRUE OR NULLIF(btrim(a.alkoholfogyasztas),'') IS NOT NULL AS "alcoholKnown",
       c.upper_known IS TRUE OR (c.upper_present IS NULL AND d.felso_fogpotlas_elegedett IS NOT NULL) AS "upperKnown",
       c.lower_known IS TRUE OR (c.lower_present IS NULL AND d.also_fogpotlas_elegedett IS NOT NULL) AS "lowerKnown"
     FROM patient_episodes e JOIN patients p ON p.id=e.patient_id
     LEFT JOIN patient_anamnesis a ON a.patient_id=e.patient_id
     LEFT JOIN patient_dental_status d ON d.patient_id=e.patient_id
     LEFT JOIN LATERAL (
       SELECT version, submitted_at, answers FROM episode_portal_habits
        WHERE episode_id=e.id AND patient_id=e.patient_id ORDER BY version DESC LIMIT 1
     ) h ON true
     LEFT JOIN LATERAL (
       SELECT bool_or(NULLIF(btrim(content#>>'{anamnesis,dohanyzasSzam}'),'') IS NOT NULL
                      OR content#>>'{guided,missing,smoker}' IN ('refused','na')) AS smoking,
              bool_or(NULLIF(btrim(content#>>'{anamnesis,alkoholfogyasztas}'),'') IS NOT NULL
                      OR content#>>'{guided,missing,alcohol}' IN ('refused','na')) AS alcohol,
              (array_remove(array_agg((content#>>'{dental,felsoFogpotlasVan}')::boolean ORDER BY effective_on DESC,version DESC),NULL))[1] AS upper_present,
              (array_remove(array_agg((content#>>'{dental,alsoFogpotlasVan}')::boolean ORDER BY effective_on DESC,version DESC),NULL))[1] AS lower_present,
              bool_or(content#>>'{dental,felsoFogpotlasElegedett}' IS NOT NULL) AS upper_known,
              bool_or(content#>>'{dental,alsoFogpotlasElegedett}' IS NOT NULL) AS lower_known
       FROM episode_clinical_reviews r WHERE r.patient_id=e.patient_id AND r.episode_id=e.id
        AND NOT EXISTS (SELECT 1 FROM clinical_review_links l WHERE l.supersedes_review_id=r.id)
     ) c ON true
     WHERE e.patient_id=$1 AND ($2::uuid IS NULL OR e.id=$2)
       AND (e.status='open' OR h.version IS NOT NULL)
     ORDER BY e.opened_at DESC, e.id`,
    [patientId, episodeId ?? null],
  );
  return rows;
}

export function missingHabits(c: Context): MissingItem[] {
  const missing: MissingItem[] = [];
  if (!c.editable || c.optedOut) return missing;
  if (!c.smokingKnown && !c.answers?.dohanyzasSzam)
    missing.push({ key: 'dohanyzas', label: 'Dohányzási szokások', group: 'research' });
  if (!c.alcoholKnown && !c.answers?.alkoholfogyasztas)
    missing.push({ key: 'alkohol', label: 'Alkoholfogyasztás', group: 'research' });
  if (c.felsoFogpotlasVan && !c.upperKnown && c.answers?.felsoFogpotlasElegedett == null)
    missing.push({
      key: 'felsoFogpotlasElegedett',
      label: 'Elégedettség a felső fogpótlással',
      group: 'research',
    });
  if (c.alsoFogpotlasVan && !c.lowerKnown && c.answers?.alsoFogpotlasElegedett == null)
    missing.push({
      key: 'alsoFogpotlasElegedett',
      label: 'Elégedettség az alsó fogpótlással',
      group: 'research',
    });
  return missing.filter((m) => !c.suppressed.includes(m.key));
}

function publicEpisode(c: Context): HabitEpisode {
  const {
    episodeId,
    openedOn,
    editable,
    version,
    submittedAt,
    answers,
    felsoFogpotlasVan,
    alsoFogpotlasVan,
  } = c;
  return {
    episodeId,
    openedOn,
    editable,
    version,
    submittedAt,
    answers,
    felsoFogpotlasVan,
    alsoFogpotlasVan,
  };
}

export async function loadPortalHabits(patientId: string, db: Db = getDbPool()) {
  const legacy = await db.query<HabitAnswers>(
    `SELECT a.alkoholfogyasztas, a.dohanyzas_szam AS "dohanyzasSzam",
       d.felso_fogpotlas_elegedett AS "felsoFogpotlasElegedett", d.felso_fogpotlas_problema AS "felsoFogpotlasProblema",
       d.also_fogpotlas_elegedett AS "alsoFogpotlasElegedett", d.also_fogpotlas_problema AS "alsoFogpotlasProblema"
     FROM patients p
     LEFT JOIN patient_anamnesis a ON a.patient_id=p.id
     LEFT JOIN patient_dental_status d ON d.patient_id=p.id WHERE p.id=$1`,
    [patientId],
  );
  if (!legacy.rows.length) throw new HttpError(404, 'Beteg nem található.');
  return { legacy: legacy.rows[0], episodes: (await habitContexts(db, patientId)).map(publicEpisode) };
}

export async function savePortalHabits(patientId: string, input: unknown) {
  const parsed = habitsCommand.safeParse(input);
  if (!parsed.success)
    throw new HttpError(400, 'Érvénytelen epizód vagy válasz. Egy szöveg legfeljebb 500 karakter lehet.');
  const db = await getDbPool().connect();
  try {
    await db.query('BEGIN');
    const result = await submitPortalHabits(db, patientId, parsed.data);
    await db.query('COMMIT');
    return result;
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally {
    db.release();
  }
}

// Caller owns the transaction. Acquire locks in the same order as the clinician.
export async function submitPortalHabits(
  db: PoolClient,
  patientId: string,
  c: z.infer<typeof habitsCommand>,
) {
  const hash = createHash('sha256').update(JSON.stringify(c)).digest('hex');
  const patient = await db.query('SELECT halal_datum, intake_status FROM patients WHERE id=$1 FOR UPDATE', [
    patientId,
  ]);
  const ep = await db.query('SELECT status FROM patient_episodes WHERE patient_id=$1 AND id=$2 FOR UPDATE', [
    patientId,
    c.episodeId,
  ]);
  if (!patient.rowCount || !ep.rowCount) throw new HttpError(404, 'A megadott epizód nem található.');
  if (
    patient.rows[0].halal_datum ||
    patient.rows[0].intake_status === 'DELETED' ||
    ep.rows[0].status !== 'open'
  )
    throw conflict('Az epizód már nem aktív. Az adatok nem menthetők másik epizódba.');
  const [context] = await habitContexts(db, patientId, c.episodeId);
  if (!context?.editable) throw conflict('Az epizód már nem aktív.');
  const previous = (
    await db.query(
      'SELECT version,request_hash FROM episode_portal_habits WHERE patient_id=$1 AND request_key=$2',
      [patientId, c.requestKey],
    )
  ).rows[0];
  if (previous && previous.request_hash !== hash)
    throw conflict('Ez a mentési azonosító már másik válaszhoz tartozik.');
  if (context.version !== (previous?.version ?? c.version))
    throw conflict('Időközben újabb válasz érkezett. Frissítse az adatokat.');
  if (!previous) {
    const answers = mergeHabits(context, c.answers);
    const inserted = await db.query(
      `INSERT INTO episode_portal_habits(patient_id,episode_id,version,answers,request_key,request_hash)
         VALUES($1,$2,$3,$4,$5,$6) RETURNING submitted_at`,
      [patientId, c.episodeId, c.version + 1, JSON.stringify(answers), c.requestKey, hash],
    );
    context.version += 1;
    context.submittedAt = inserted.rows[0].submitted_at;
    context.answers = answers;
    await refreshHabitTasks(db, context);
  }
  return { success: true, episode: publicEpisode(context) };
}

export function habitTaskFields(missing: MissingItem[]) {
  return {
    missingKeys: missing.map((m) => m.key),
    description:
      'Kérjük, egészítse ki a következő adatokat a betegportálon. ' +
      missing.map((m) => m.label).join(', ') +
      '.',
  };
}

export async function refreshHabitTasks(db: Db, context: Context) {
  const { missingKeys, description } = habitTaskFields(missingHabits(context));
  const result = await db.query(
    `UPDATE user_tasks SET
       status=CASE WHEN $3 THEN 'done' ELSE 'open' END,
       completed_at=CASE WHEN $3 THEN now() ELSE NULL END,
       description=CASE WHEN $3 THEN description ELSE $4 END,
       metadata=CASE WHEN $3 THEN metadata ELSE jsonb_set(metadata,'{missingKeys}',$5::jsonb) END
     WHERE task_type='missing_data' AND assignee_kind='patient' AND assignee_patient_id=$1
       AND status='open' AND metadata->>'source'='patient_selffill' AND metadata->>'episodeId'=$2
       AND ($3 OR metadata->'missingKeys' IS DISTINCT FROM $5::jsonb)`,
    [
      context.patientId,
      context.episodeId,
      missingKeys.length === 0,
      description,
      JSON.stringify(missingKeys),
    ],
  );
  return missingKeys.length ? 0 : (result.rowCount ?? 0);
}
