import type { Pool } from 'pg';
import { HttpError } from './auth-server';
import type { OHIP14Response, OHIP14Timepoint } from './types';
import { calculateOHIP14Scores } from './ohip14-questions';
import { withOhipEpisode } from './ohip14-stage';
import { getTimepointAvailability } from './ohip14-timepoint-stage';

const questionFields = [
  'q1_functional_limitation',
  'q2_functional_limitation',
  'q3_physical_pain',
  'q4_physical_pain',
  'q5_psychological_discomfort',
  'q6_psychological_discomfort',
  'q7_physical_disability',
  'q8_physical_disability',
  'q9_psychological_disability',
  'q10_psychological_disability',
  'q11_social_disability',
  'q12_social_disability',
  'q13_handicap',
  'q14_handicap',
] as const;

/** A completed timepoint cannot be overwritten by a competing form, even
 * between staff and portal. The unique constraint is the last line of defence. */
export async function saveOhipResponse(
  pool: Pool,
  patientId: string,
  timepoint: OHIP14Timepoint,
  body: Partial<OHIP14Response> & { episodeId: string },
  staffEmail?: string,
) {
  if (
    !body?.episodeId ||
    (body.timepoint !== undefined && body.timepoint !== timepoint) ||
    (body.patientId !== undefined && body.patientId !== patientId)
  ) {
    throw new HttpError(409, 'A kérdőívhez tartozó beteg vagy epizód nem egyezik.');
  }
  return withOhipEpisode(pool, patientId, body.episodeId, async (db, ctx) => {
    if (ctx.completed.includes(timepoint)) throw new HttpError(409, 'Ezt a kérdőívet már kitöltötték.');
    const available = getTimepointAvailability(timepoint, ctx.stageCode, ctx.deliveryDate, new Date(), ctx);
    if (!available.allowed) throw new HttpError(403, available.reason ?? 'A kérdőív már nem aktuális.');
    const answers = questionFields.map((key) => body[key]);
    if (answers.some((a) => typeof a !== 'number' || !Number.isInteger(a) || a < 0 || a > 4)) {
      throw new HttpError(400, 'Mind a 14 kérdésre válaszoljon 0 és 4 közötti egész számmal.');
    }
    const scores = calculateOHIP14Scores(body);
    const { rows } = await db.query(
      `INSERT INTO ohip14_responses (
        patient_id, episode_id, timepoint, stage_code, completed_by_patient,
        ${questionFields.join(', ')},
        total_score, functional_limitation_score, physical_pain_score, psychological_discomfort_score,
        physical_disability_score, psychological_disability_score, social_disability_score, handicap_score,
        notes, created_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29)
      ON CONFLICT (patient_id, episode_id, timepoint) DO NOTHING RETURNING *`,
      [
        patientId,
        ctx.episodeId,
        timepoint,
        ctx.stageCode,
        !staffEmail,
        ...answers,
        scores.totalScore,
        scores.functionalLimitationScore,
        scores.physicalPainScore,
        scores.psychologicalDiscomfortScore,
        scores.physicalDisabilityScore,
        scores.psychologicalDisabilityScore,
        scores.socialDisabilityScore,
        scores.handicapScore,
        typeof body.notes === 'string' ? body.notes : null,
        staffEmail ?? 'patient_portal',
      ],
    );
    if (!rows[0]) throw new HttpError(409, 'Ezt a kérdőívet már kitöltötték.');
    await db.query(
      `UPDATE user_tasks SET status='done', completed_at=now()
        WHERE patient_id=$1 AND status='open' AND metadata->>'episodeId'=$2 AND metadata->>'timepoint'=$3
          AND ((task_type='ohip14' AND assignee_kind='patient' AND assignee_patient_id=$1)
           OR (task_type='missing_data' AND metadata->>'source'='ohip_escalation'))`,
      [patientId, ctx.episodeId, timepoint],
    );
    return mapRowToResponse(rows[0]);
  });
}

export function mapRowToResponse(row: any): OHIP14Response {
  return {
    id: row.id,
    patientId: row.patient_id,
    episodeId: row.episode_id,
    timepoint: row.timepoint,
    stageCode: row.stage_code ?? row.stageCode ?? null,
    completedAt: row.completed_at?.toISOString(),
    completedByPatient: row.completed_by_patient,
    q1_functional_limitation: row.q1_functional_limitation,
    q2_functional_limitation: row.q2_functional_limitation,
    q3_physical_pain: row.q3_physical_pain,
    q4_physical_pain: row.q4_physical_pain,
    q5_psychological_discomfort: row.q5_psychological_discomfort,
    q6_psychological_discomfort: row.q6_psychological_discomfort,
    q7_physical_disability: row.q7_physical_disability,
    q8_physical_disability: row.q8_physical_disability,
    q9_psychological_disability: row.q9_psychological_disability,
    q10_psychological_disability: row.q10_psychological_disability,
    q11_social_disability: row.q11_social_disability,
    q12_social_disability: row.q12_social_disability,
    q13_handicap: row.q13_handicap,
    q14_handicap: row.q14_handicap,
    totalScore: row.total_score,
    functionalLimitationScore: row.functional_limitation_score,
    physicalPainScore: row.physical_pain_score,
    psychologicalDiscomfortScore: row.psychological_discomfort_score,
    physicalDisabilityScore: row.physical_disability_score,
    psychologicalDisabilityScore: row.psychological_disability_score,
    socialDisabilityScore: row.social_disability_score,
    handicapScore: row.handicap_score,
    notes: row.notes,
    lockedAt: row.locked_at?.toISOString(),
    createdAt: row.created_at?.toISOString(),
    updatedAt: row.updated_at?.toISOString(),
    createdBy: row.created_by,
    updatedBy: row.updated_by,
  };
}
