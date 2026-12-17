import type { PoolClient } from 'pg';
import { HttpError } from '@/lib/auth-server';
import { getDbPool } from '@/lib/db';
import { clinicalWritePaused } from '@/lib/clinical-write-stop';
import type { Patient } from '@/lib/types';
import { PATIENT_SELECT_FIELDS } from '@/lib/queries/patient-fields';
import { bumpPatientLockToken, lockPatientForWrite } from '@/lib/patient-lock-token';
import { canonical } from '@/lib/prosthesis-lifecycle/model';
import type { EpisodeClinicalReview } from '@/lib/episode-clinical/model';
import { activeReviews } from '@/lib/episode-clinical/guide';
import { episodeRequired, requiresEpisode } from './legacy-writes';
import { composePatientChart } from './compose';
import type { ChartCommand, ChartEpisode, ChartRevision, ChartResult, PatientChart } from './model';

const chartPatientFields = PATIENT_SELECT_FIELDS
  .replace('mutet_ideje as','mutet_ideje::text as')
  .replace('szuletesi_datum as','szuletesi_datum::text as')
  .replace('baleset_idopont as','baleset_idopont::text as');

export async function readChartInTransaction(db: PoolClient, patientId: string): Promise<ChartResult> {
  const patient: Patient = (await db.query(
    `SELECT ${chartPatientFields} FROM patients_full WHERE id=$1`, [patientId])).rows[0];
  if (!patient) throw new HttpError(404,'A beteg nem található.');
  const episodes = await db.query<ChartEpisode>(`
    SELECT id, reason, COALESCE(NULLIF(case_title,''), NULLIF(chief_complaint,''), 'Kezelés') AS title,
      status, (opened_at AT TIME ZONE 'Europe/Budapest')::date::text AS "openedOn", auto_created AS "autoCreated"
    FROM patient_episodes WHERE patient_id=$1 ORDER BY opened_at DESC, id`,[patientId]);
  const reviews = await db.query<EpisodeClinicalReview>(`
    SELECT r.id, r.episode_id AS "episodeId", r.version, r.effective_on::text AS "effectiveOn",
      r.recorded_at AS "recordedAt", coalesce(u.doktor_neve,u.email) AS recorder, r.source, r.content
    FROM episode_clinical_reviews r JOIN users u ON u.id=r.recorded_by
    WHERE r.patient_id=$1 ORDER BY r.effective_on DESC,r.recorded_at DESC,r.version DESC,r.id DESC`,[patientId]);
  // Existing data remains visible during a rolling deployment, but writes require the ledger.
  const ready = !!(await db.query("SELECT to_regclass('patient_chart_revisions') AS ledger")).rows[0].ledger;
  const changes = ready ? (await db.query<ChartRevision>(`
      SELECT c.command,c.previous,c.recorded_at AS "recordedAt",coalesce(u.doktor_neve,u.email) AS recorder
      FROM patient_chart_revisions c JOIN users u ON u.id=c.recorded_by
      WHERE c.patient_id=$1 ORDER BY c.revision DESC`,[patientId])).rows : [];
  const timestamp = <T extends {recordedAt:string}>(row:T) => ({...row,recordedAt:new Date(row.recordedAt).toISOString()});
  const episodeOnly = await requiresEpisode(db);
  const versions = reviews.rows.map(timestamp);
  const active = activeReviews(versions);
  const chart = composePatientChart(patient,episodes.rows,active,changes.map(timestamp),
    ready && !episodeOnly && !(await clinicalWritePaused(db)));
  if (episodeOnly) {
    chart.episodeOnly = true;
    const ids = new Set(active.map(review=>review.id));
    const prior = versions.filter(review=>!ids.has(review.id));
    if (prior.length) chart.priorExams = composePatientChart(patient,[],prior,[],false).exams;
  }
  // The overview can be rolled back separately from the API write lock. Keep all revisions readable.
  chart.legacyView = process.env.PATIENT_CHART_LEGACY_VIEW === 'true';
  return {patient,chart};
}

export async function getPatientChart(patientId:string):Promise<PatientChart> {
  const db = await getDbPool().connect();
  try {
    await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const {chart} = await readChartInTransaction(db,patientId);
    await db.query('COMMIT');
    return chart;
  } catch(e) { await db.query('ROLLBACK'); throw e; }
  finally { db.release(); }
}

/** No dental state, episode, booking, approval or legacy surgery text is changed by a chart edit. */
export async function saveChartEntry(patientId:string, actor:string, command:ChartCommand):Promise<ChartResult> {
  const db = await getDbPool().connect();
  try {
    await db.query('BEGIN');
    const result = await saveChartInTransaction(db, patientId, actor, command);
    await db.query('COMMIT');
    return result;
  } catch(e) { await db.query('ROLLBACK'); throw e; }
  finally { db.release(); }
}

export async function saveChartInTransaction(db:PoolClient,patientId:string,actor:string,command:ChartCommand):Promise<ChartResult> {
    if (!await lockPatientForWrite(db,patientId)) throw new HttpError(404,'A beteg nem található.');
    const current = await readChartInTransaction(db,patientId);
    const {chart} = current;
    if (chart.episodeOnly) throw new HttpError(409,episodeRequired.error,episodeRequired.code);
    if (!chart.editable) throw new HttpError(503,'A karton most csak olvasható.');
    const prior = (await db.query(
      'SELECT command,recorded_by FROM patient_chart_revisions WHERE patient_id=$1 AND request_key=$2',
      [patientId,command.requestKey])).rows[0];
    if (prior) {
      if (prior.recorded_by!==actor || canonical(prior.command)!==canonical(command))
        throw new HttpError(409,'Ez a mentési azonosító már másik bejegyzéshez tartozik.');
      return current;
    }
    if (chart.expected!==command.expected)
      throw new HttpError(409,'A karton közben változott. Hasonlítsd össze a két változatot.', 'CHART_CONFLICT');

    let previous: ChartRevision['previous'] = null;
    if (command.kind==='reason') {
      previous=chart.reason;
      await db.query(`INSERT INTO patient_anamnesis (patient_id,kezelesre_erkezes_indoka) VALUES ($1,$2)
        ON CONFLICT (patient_id) DO UPDATE SET kezelesre_erkezes_indoka=EXCLUDED.kezelesre_erkezes_indoka`,
        [patientId,command.reason]);
    } else if (command.kind==='history') {
      previous=chart.summary;
      await db.query(`INSERT INTO patient_treatment_plans (patient_id,kortorteneti_osszefoglalo) VALUES ($1,$2)
        ON CONFLICT (patient_id) DO UPDATE SET kortorteneti_osszefoglalo=EXCLUDED.kortorteneti_osszefoglalo`,
        [patientId,command.summary]);
    } else if (command.kind==='surgery') {
      previous=chart.surgeries.find(s=>s.surgery.id===command.surgery.id)?.surgery??null;
      if (command.isNew===!!previous)
        throw new HttpError(409,'A kiválasztott műtét nem azonosítható egyértelműen ezen a kartonon.');
    }
    await db.query(`INSERT INTO patient_chart_revisions
      (patient_id,request_key,kind,command,previous,recorded_by) VALUES ($1,$2,$3,$4::jsonb,$5::jsonb,$6)`,
      [patientId,command.requestKey,command.kind,JSON.stringify(command),JSON.stringify(previous),actor]);
    await bumpPatientLockToken(db,patientId);
    return readChartInTransaction(db,patientId);
}
