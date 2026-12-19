import { treatmentPlannerHref } from '@/lib/treatment-workspace';

export type FlowDeviceAction = 'register' | 'repair' | 'remake' | 'work' | 'set_goal';

export function isFlowDeviceAction(value?: string): value is FlowDeviceAction {
  return value === 'register' || value === 'repair' || value === 'remake' || value === 'work' || value === 'set_goal';
}

export function canPlanDevices(user?: { role: string; restrictedView?: boolean } | null) {
  return !user?.restrictedView && (user?.role === 'admin' || user?.role === 'fogpótlástanász');
}

export function editablePhase(work: { status?: string; appointment_id?: string | null; visit_booked?: boolean;
  merged_into_episode_work_phase_id?: string | null }) {
  return work.status === 'pending' && !work.appointment_id && !work.visit_booked && !work.merged_into_episode_work_phase_id;
}

/** All entries into the patient planner retain the exact episode and targeted item. */
export function plannerTarget(patientId: string, episodeId: string | null | undefined, target: {
  section?: 'clinical' | 'financing'; action?: FlowDeviceAction; workPhaseId?: string; stepCode?: string;
  prosthesisId?: string; repairCaseId?: string; appointmentId?: string; appointments?: '1'; statusAppointmentId?: string;
}) {
  const base = treatmentPlannerHref(patientId, episodeId);
  const query = new URLSearchParams();
  for (const [field, value] of Object.entries(target)) if (value) query.set(field, value);
  return query.size ? base + (episodeId ? '&' : '?') + query : base;
}
