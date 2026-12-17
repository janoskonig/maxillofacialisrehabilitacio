import type { Pool, PoolClient } from 'pg';
import { OHIP14_TIMEPOINTS, type OHIP14Timepoint } from './types';
import { getTimepointAvailability, type OhipEligibility } from './ohip14-timepoint-stage';
import { HttpError } from './auth-server';
import { isValidUUID } from './validation';

export { isTimepointAllowedForStage, OHIP_TIMEPOINT_STAGE_CODES, LEGACY_OHIP_TIMEPOINT_STAGES } from './ohip14-timepoint-stage';

type Db = Pool | PoolClient;
export interface CurrentEpisodeAndStage extends OhipEligibility {
  episodeId: string | null;
  stageCode: string | null;
  stage: null;
  useNewModel: true;
  deliveryDate: Date | null;
  openedOn: string | null;
  reminderOptOut: boolean;
  completed: OHIP14Timepoint[];
}

const noSelection: CurrentEpisodeAndStage = {
  episodeId: null, stageCode: null, stage: null, useNewModel: true, deliveryDate: null,
  openedOn: null, reminderOptOut: false, episodeStatus: null, isRepair: false, deceased: false, completed: [],
};

/** Read the episode and delivery from the same snapshot. No fallback to a stage,
 * another episode or an unmatched legacy questionnaire. */
export async function listOhipContexts(db: Db, patientId: string, requestedEpisodeId?: string | null) {
  if (requestedEpisodeId != null && !isValidUUID(requestedEpisodeId)) {
    throw new HttpError(400, 'Érvénytelen epizódazonosító.');
  }
  const { rows } = await db.query<CurrentEpisodeAndStage>(
    `SELECT pe.id AS "episodeId", pe.status AS "episodeStatus",
            (pe.opened_at AT TIME ZONE 'Europe/Budapest')::date::text AS "openedOn",
            p.halal_datum IS NOT NULL AS deceased,
            p.kerdoiv_emlekezteto_tiltva IS TRUE AS "reminderOptOut",
            (a.episode_id IS NULL AND EXISTS (SELECT 1 FROM prosthesis_episode_links l
              WHERE l.episode_id=pe.id AND l.purpose='repair') AND NOT EXISTS (
              SELECT 1 FROM prosthesis_episode_links l WHERE l.episode_id=pe.id AND l.purpose='construction'
            )) AS "isRepair",
            (SELECT s.stage_code FROM stage_events s WHERE s.episode_id=pe.id AND s.patient_id=pe.patient_id
             ORDER BY s.at DESC, s.id DESC LIMIT 1) AS "stageCode",
            a.delivery_date::timestamp AT TIME ZONE 'Europe/Budapest' AS "deliveryDate",
            ARRAY(SELECT r.timepoint FROM ohip14_responses r WHERE r.episode_id=pe.id AND r.patient_id=pe.patient_id
                  ORDER BY r.timepoint) AS completed,
            NULL AS stage, true AS "useNewModel"
       FROM patient_episodes pe
       JOIN patients p ON p.id=pe.patient_id
       LEFT JOIN ohip14_episode_anchors a ON a.episode_id=pe.id
      WHERE pe.patient_id=$1 AND ($2::uuid IS NULL OR pe.id=$2)
      ORDER BY pe.opened_at DESC, pe.id`,
    [patientId, requestedEpisodeId ?? null],
  );
  if (requestedEpisodeId != null && !rows.length) throw new HttpError(404, 'Az epizód nem a beteghez tartozik.');
  return rows;
}

export function pendingOhipTimepoint(ctx: CurrentEpisodeAndStage, now = new Date()): OHIP14Timepoint | null {
  if (!ctx.episodeId) return null;
  return OHIP14_TIMEPOINTS.find(tp => !ctx.completed.includes(tp)
    && getTimepointAvailability(tp, ctx.stageCode, ctx.deliveryDate, now, ctx).allowed) ?? null;
}

export async function getCurrentEpisodeAndStage(db: Db, patientId: string): Promise<CurrentEpisodeAndStage> {
  const open = (await listOhipContexts(db, patientId)).filter(c => c.episodeStatus === 'open');
  return open.length === 1 ? open[0] : noSelection;
}

export async function getOhipPatientContext(
  db: Db, patientId: string, requestedEpisodeId?: string | null,
): Promise<CurrentEpisodeAndStage> {
  const contexts = await listOhipContexts(db, patientId, requestedEpisodeId);
  if (contexts.length === 1) return contexts[0];
  const open = contexts.filter(c => c.episodeStatus === 'open');
  return open.length === 1 ? open[0] : noSelection;
}

export async function getCurrentStageCodeForOhip(db: Db, patientId: string, episodeId: string | null) {
  return (await getOhipPatientContext(db, patientId, episodeId)).stageCode;
}

export async function getDeliveryDate(db: Db, patientId: string, episodeId: string | null) {
  if (!episodeId) return null;
  return (await getOhipPatientContext(db, patientId, episodeId)).deliveryDate;
}

/** Serialize with clinical commands, plan edits, closure and competing portal writes. */
export async function withOhipEpisode<T>(
  pool: Pool, patientId: string, episodeId: string,
  work: (db: PoolClient, ctx: CurrentEpisodeAndStage) => Promise<T>,
): Promise<T> {
  if (!isValidUUID(episodeId)) throw new HttpError(400, 'Válasszon kezelési epizódot.');
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    await db.query('SELECT id FROM patients WHERE id=$1 FOR UPDATE', [patientId]);
    await db.query('SELECT id FROM patient_episodes WHERE patient_id=$1 AND id=$2 FOR UPDATE', [patientId, episodeId]);
    const ctx = await getOhipPatientContext(db, patientId, episodeId);
    const result = await work(db, ctx);
    await db.query('COMMIT');
    return result;
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally {
    db.release();
  }
}
