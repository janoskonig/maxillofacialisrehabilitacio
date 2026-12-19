import type { Pool } from 'pg';
import { probeColumnExists } from './schema-probe';

/** SQL column list for episode_work_phases rows (API camelCase aliases). */
export const EPISODE_WORK_PHASE_SELECT_COLUMNS = `ewp.id, ewp.episode_id as "episodeId", ewp.work_phase_code as "workPhaseCode",
    ewp.pathway_order_index as "pathwayOrderIndex", ewp.pool,
    ewp.duration_minutes as "durationMinutes",
    ewp.default_days_offset as "defaultDaysOffset", ewp.status,
    ewp.appointment_id as "appointmentId", ewp.created_at as "createdAt",
    ewp.completed_at as "completedAt",
    ewp.source_episode_pathway_id as "sourceEpisodePathwayId", ewp.seq,
    ewp.custom_label as "customLabel",
    ewp.tooth_treatment_id as "toothTreatmentId",
    ewp.merged_into_episode_work_phase_id as "mergedIntoWorkPhaseId",
    ewp.visit_id as "visitId", ewp.jaw,
    COALESCE((SELECT json_agg(ewpt.tooth_number ORDER BY ewpt.tooth_number)
              FROM episode_work_phase_teeth ewpt
              WHERE ewpt.episode_work_phase_id = ewp.id), '[]'::json) as "teeth"`;

export function getToothTreatmentJoin(): string {
  return `LEFT JOIN tooth_treatments tt ON ewp.tooth_treatment_id = tt.id
    LEFT JOIN tooth_treatment_catalog ttc ON tt.treatment_code = ttc.code`;
}

export function getToothTreatmentSelectCols(): string {
  return `, tt.tooth_number as "toothNumber", ttc.label_hu as "treatmentLabel"`;
}

export async function getFullWorkPhaseQuery(pool: Pick<Pool, 'query'>, episodeId: string) {
  const ttJoin = getToothTreatmentJoin();
  const ttCols = getToothTreatmentSelectCols();
  // Migration 105 introduced the scope, repair link and device bindings
  // together. The complete rows also feed visitPlanRevision on GET and PATCH.
  const scopeCols = await probeColumnExists(pool, 'episode_work_phases', 'clinical_scope')
    ? `, ewp.clinical_scope AS "clinicalScope", ewp.repair_case_id AS "repairCaseId",
         COALESCE((SELECT json_agg(wp.prosthesis_id ORDER BY wp.prosthesis_id)
                   FROM work_phase_prostheses wp WHERE wp.work_phase_id=ewp.id), '[]'::json) AS "prosthesisIds"`
    : '';

  return pool.query(
    `SELECT ${EPISODE_WORK_PHASE_SELECT_COLUMNS}${ttCols}${scopeCols}
     FROM episode_work_phases ewp
     ${ttJoin}
     WHERE ewp.episode_id = $1
     ORDER BY COALESCE(ewp.seq, ewp.pathway_order_index)`,
    [episodeId]
  );
}
