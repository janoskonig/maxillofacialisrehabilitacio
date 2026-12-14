import type { Pool } from 'pg';
import { OHIP14_TIMEPOINTS, type OHIP14Timepoint } from './types/ohip14';
import {
  getTimepointAvailability,
  isTimepointAllowedForStage as isTimepointAllowedForStagePure,
  OHIP_TIMEPOINT_STAGE_CODES,
  LEGACY_OHIP_TIMEPOINT_STAGES,
} from './ohip14-timepoint-stage';
import { LEGACY_PATIENT_STAGE_TO_CODE } from './legacy-patient-stage-map';
import { HttpError } from './auth-server';
import { isValidUUID } from './validation';

export { OHIP_TIMEPOINT_STAGE_CODES, LEGACY_OHIP_TIMEPOINT_STAGES };

export interface CurrentEpisodeAndStage {
  episodeId: string | null;
  stageCode: string | null;
  stage: string | null;
  useNewModel: boolean;
  deliveryDate: Date | null;
}

export interface OhipInteractionState {
  episodeId: string;
  timepoint: OHIP14Timepoint;
  closesAt?: Date;
}

/** Match the portal's actual submission rules. A historical episode is read-only. */
export async function getOhipInteractionState(
  pool: Pool,
  patientId: string,
): Promise<OhipInteractionState | null> {
  const current = await getCurrentEpisodeAndStage(pool, patientId);
  if (!current.episodeId) return null;
  const { rows } = await pool.query<{ timepoint: string }>(
    'SELECT timepoint FROM ohip14_responses WHERE patient_id = $1 AND episode_id = $2',
    [patientId, current.episodeId],
  );
  return pendingOhipQuestionnaire(current, rows.map(row => row.timepoint));
}

export function pendingOhipQuestionnaire(
  { episodeId, stageCode, deliveryDate }: CurrentEpisodeAndStage,
  completedTimepoints: string[],
  now = new Date(),
): OhipInteractionState | null {
  if (!episodeId) return null;
  const completed = new Set(completedTimepoints);
  for (const timepoint of OHIP14_TIMEPOINTS) {
    if (completed.has(timepoint)) continue;
    const window = getTimepointAvailability(timepoint, stageCode, deliveryDate, now);
    if (window.allowed) return { episodeId, timepoint, closesAt: window.closesAt };
  }
  return null;
}

/**
 * Beteg aktuális epizódja és stádiuma (új modell: stage_events, régi: patient_current_stage).
 * OHIP és betegportál egyaránt ezt használja az epizód + engedélyezett timepoint meghatározásához.
 */
export async function getCurrentEpisodeAndStage(
  pool: Pool,
  patientId: string,
): Promise<CurrentEpisodeAndStage> {
  const hasStageEvents = await pool.query(
    `SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'stage_events'`,
  );

  if (hasStageEvents.rows.length > 0) {
    const openEp = await pool.query(
      `SELECT id FROM patient_episodes WHERE patient_id = $1 AND status = 'open' ORDER BY opened_at DESC LIMIT 1`,
      [patientId],
    );
    const episodeId = openEp.rows[0]?.id ?? null;
    if (episodeId) {
      const row = await pool.query(
        `SELECT stage_code FROM stage_events WHERE patient_id = $1 AND episode_id = $2 ORDER BY at DESC LIMIT 1`,
        [patientId, episodeId],
      );
      const stageCode = row.rows[0]?.stage_code ?? null;
      const deliveryDate = await getDeliveryDate(pool, patientId, episodeId);
      if (stageCode) {
        return { episodeId, stageCode, stage: null, useNewModel: true, deliveryDate };
      }
      return { episodeId, stageCode: null, stage: null, useNewModel: true, deliveryDate };
    }
    return { episodeId: null, stageCode: null, stage: null, useNewModel: true, deliveryDate: null };
  }

  const legacy = await pool.query(`SELECT episode_id, stage FROM patient_current_stage WHERE patient_id = $1`, [
    patientId,
  ]);
  if (legacy.rows.length === 0) {
    return { episodeId: null, stageCode: null, stage: null, useNewModel: false, deliveryDate: null };
  }
  const stage = legacy.rows[0].stage as string;
  const episodeId = legacy.rows[0].episode_id ?? null;
  const stageCode = LEGACY_PATIENT_STAGE_TO_CODE[stage] ?? 'STAGE_0';
  const deliveryDate =
    stage === 'fogpotlas_kesz' || stage === 'gondozas_alatt' ? await getDeliveryDateLegacy(pool, patientId) : null;
  return { episodeId, stageCode, stage, useNewModel: false, deliveryDate };
}

/**
 * OHIP kontextus: nyitott epizód, vagy — ha nincs — utolsó OHIP kitöltés / STAGE_6 epizódja.
 * Staff nézet és zárt epizódú betegek számára is ad értelmes deliveryDate-et.
 */
export async function getOhipPatientContext(
  pool: Pool,
  patientId: string,
  requestedEpisodeId?:string|null,
): Promise<CurrentEpisodeAndStage> {
  if(requestedEpisodeId){
    if(!isValidUUID(requestedEpisodeId))throw new HttpError(400,'Érvénytelen epizódazonosító.');
    if(!(await pool.query('SELECT id FROM patient_episodes WHERE id=$1 AND patient_id=$2',[requestedEpisodeId,patientId])).rows.length)throw new HttpError(404,'Az epizód nem a beteghez tartozik.');
    return {episodeId:requestedEpisodeId,stageCode:await getCurrentStageCodeForOhip(pool,patientId,requestedEpisodeId),stage:null,useNewModel:true,deliveryDate:await getDeliveryDate(pool,patientId,requestedEpisodeId)};
  }
  const current = await getCurrentEpisodeAndStage(pool, patientId);
  if (current.episodeId) {
    return current;
  }

  const ohipEp = await pool.query(
    `SELECT episode_id
     FROM ohip14_responses
     WHERE patient_id = $1 AND episode_id IS NOT NULL
     ORDER BY completed_at DESC NULLS LAST, created_at DESC
     LIMIT 1`,
    [patientId],
  );
  const fromOhip = ohipEp.rows[0]?.episode_id as string | undefined;
  if (fromOhip) {
    const stageCode = await getCurrentStageCodeForOhip(pool, patientId, fromOhip);
    const deliveryDate = await getDeliveryDate(pool, patientId, fromOhip);
    return {
      episodeId: fromOhip,
      stageCode,
      stage: null,
      useNewModel: current.useNewModel,
      deliveryDate,
    };
  }

  try {
    // Az utolsó átadás-vagy-későbbi (STAGE_6/STAGE_7) esemény epizódja — a
    // pontos átadás-dátumot ezután a getDeliveryDate priorizálja (STAGE_6
    // előnyben, különben legkorábbi STAGE_7).
    const delivered = await pool.query(
      `SELECT episode_id
       FROM stage_events
       WHERE patient_id = $1 AND stage_code IN ('STAGE_6', 'STAGE_7')
       ORDER BY at DESC
       LIMIT 1`,
      [patientId],
    );
    const episodeId = delivered.rows[0]?.episode_id as string | undefined;
    if (episodeId) {
      const stageCode = await getCurrentStageCodeForOhip(pool, patientId, episodeId);
      const deliveryDate = await getDeliveryDate(pool, patientId, episodeId);
      return {
        episodeId,
        stageCode,
        stage: null,
        useNewModel: true,
        deliveryDate,
      };
    }
  } catch {
    // stage_events may not exist on legacy installs
  }

  return current;
}

/** Szerver oldali wrapper a tiszta függvényre */
export function isTimepointAllowedForStage(
  timepoint: OHIP14Timepoint,
  stageCodeOrLegacyStage: string | null,
  useNewModel: boolean,
  deliveryDate: Date | null = null,
): boolean {
  return isTimepointAllowedForStagePure(timepoint, stageCodeOrLegacyStage, useNewModel, deliveryDate);
}

/**
 * Visszaadja a beteg aktuális stádium kódját (STAGE_0..STAGE_7).
 */
export async function getCurrentStageCodeForOhip(
  pool: Pool,
  patientId: string,
  episodeId: string | null,
): Promise<string | null> {
  const hasStageEvents = await pool.query(
    `SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'stage_events'`,
  );

  if (hasStageEvents.rows.length > 0) {
    let targetEpisodeId = episodeId;
    if (!targetEpisodeId) {
      const openEp = await pool.query(
        `SELECT id FROM patient_episodes WHERE patient_id = $1 AND status = 'open' ORDER BY opened_at DESC LIMIT 1`,
        [patientId],
      );
      targetEpisodeId = openEp.rows[0]?.id ?? null;
    }
    if (!targetEpisodeId) return null;
    const row = await pool.query(
      `SELECT stage_code FROM stage_events WHERE patient_id = $1 AND episode_id = $2 ORDER BY at DESC LIMIT 1`,
      [patientId, targetEpisodeId],
    );
    return row.rows[0]?.stage_code ?? null;
  }

  const legacy = await pool.query(`SELECT stage FROM patient_current_stage WHERE patient_id = $1`, [patientId]);
  const legacyStage = legacy.rows[0]?.stage as string | undefined;
  if (!legacyStage) return null;
  return LEGACY_PATIENT_STAGE_TO_CODE[legacyStage] ?? 'STAGE_0';
}

/**
 * Return the delivery date for a patient episode.
 * New model: the latest STAGE_6 ('Átadás megtörtént') stage event; if the
 * episode was moved past the delivery stage without STAGE_6 ever being
 * recorded (e.g. straight to STAGE_7 'Gondozás'), the earliest such
 * beyond-delivery event approximates the delivery date, so the T1..T5
 * questionnaire windows still open.
 */
export async function getDeliveryDate(
  pool: Pool,
  patientId: string,
  episodeId: string | null,
): Promise<Date | null> {
  if (!episodeId) return null;
  try {
    const row = await pool.query(
      `SELECT COALESCE(
         (SELECT at FROM stage_events
           WHERE patient_id = $1 AND episode_id = $2 AND stage_code = 'STAGE_6'
           ORDER BY at DESC LIMIT 1),
         (SELECT at FROM stage_events
           WHERE patient_id = $1 AND episode_id = $2 AND stage_code = 'STAGE_7'
           ORDER BY at ASC LIMIT 1)
       ) AS at`,
      [patientId, episodeId],
    );
    return row.rows[0]?.at ?? null;
  } catch {
    return null;
  }
}

/**
 * Legacy fallback: try to approximate delivery date from patient_current_stage
 * when stage is fogpotlas_kesz or gondozas_alatt.
 */
async function getDeliveryDateLegacy(pool: Pool, patientId: string): Promise<Date | null> {
  try {
    const row = await pool.query(`SELECT stage_date FROM patient_current_stage WHERE patient_id = $1`, [patientId]);
    return row.rows[0]?.stage_date ?? null;
  } catch {
    return null;
  }
}
