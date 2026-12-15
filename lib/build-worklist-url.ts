import { treatmentPlannerHref } from './treatment-workspace';

/** Virtual slots can predate stable phase IDs. The planner resolves a code only
 * when it identifies a single pending visit within this patient and episode. */
export function buildWorklistUrl(
  patientId: string, episodeId: string, stepCode: string, pool: string, workPhaseId?: string | null,
) {
  const planner = treatmentPlannerHref(patientId, episodeId, workPhaseId);
  if (workPhaseId) return planner;
  return planner + '&' + new URLSearchParams({ stepCode, pool });
}
