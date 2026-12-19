import type { TimelineEpisode } from '@/components/TreatmentPlanGantt/types';
import { validateSnapshot } from '@/lib/treatment-flow/engine';
import type { FlowAppointment, FlowSnapshot } from '@/lib/treatment-flow/types';
import { deriveWorklistRowState, getWorklistItemKey, type WorklistItemBackend } from '@/lib/worklist-types';
import { buildVisitGroups, effectiveStatus, mapUnattachedAppointments, mapVisitsResponse, mapWorkPhasesResponse, type EpisodeStep } from '../../visit-plan-types';
import { fetchMorePlannerSlots, fetchPlannerSlots, plannerGroups, toPlannerVisit } from '../live';
import type { PlannerVisit } from '../model';
import { loadFlowSnapshot, mergeAppointment } from './snapshot';

async function worklist(query: string, signal: AbortSignal): Promise<WorklistItemBackend[]> {
  signal.throwIfAborted();
  const response = await fetch('/api/worklists/wip-next-appointments?' + query + '&readOnly=1', {
    credentials: 'include', cache: 'no-store', signal,
  });
  const result = response.ok && await response.json();
  if (!Array.isArray(result?.items)) throw new Error('Nem sikerült betölteni a foglalható munkafázisokat.');
  return result.items;
}

async function readVisits(patientId: string, episodeId: string, rows: WorklistItemBackend[], signal: AbortSignal) {
  signal.throwIfAborted();
  const items = rows.filter(item => item.episodeId === episodeId);
  if (items.some(item => item.patientId !== patientId)) throw new Error('A kezelés és a beteg adatai eltérnek.');
  const response = await fetch('/api/episodes/' + encodeURIComponent(episodeId) + '/work-phases', {
    // The usual GET may repair links and slide the plan onto unassigned appointments.
    headers: { 'X-Plan-Read-Only': '1' }, credentials: 'include', cache: 'no-store', signal,
  });
  const board = response.ok && await response.json();
  signal.throwIfAborted();
  if (!Array.isArray(board?.workPhases ?? board?.steps) || !Array.isArray(board?.visits)) {
    throw new Error('Nem sikerült betölteni a kezelés alkalmait.');
  }
  const steps = mapWorkPhasesResponse(board.workPhases ?? board.steps, board.lostAppointmentWorkPhaseIds);
  if (steps.some(step => step.episodeId !== episodeId)) throw new Error('A munkafázisok más kezeléshez tartoznak.');
  const { groups, unassigned } = buildVisitGroups(steps, mapVisitsResponse(board.visits));
  const itemByWorkPhaseId = new Map<string, WorklistItemBackend>();
  for (const item of items) if (item.workPhaseId) itemByWorkPhaseId.set(item.workPhaseId, item);
  const label = (step: EpisodeStep) => step.customLabel ||
    (step.treatmentLabel && step.toothNumber ? step.treatmentLabel + ' – ' + step.toothNumber : step.treatmentLabel) ||
    itemByWorkPhaseId.get(step.id)?.stepLabel || step.stepCode.replace(/_/g, ' ');
  const blockedItem = items.find(item => item.status === 'blocked') ?? null;
  const incomplete = unassigned.some(s => s.status === 'pending' || s.status === 'scheduled')
    ? 'Van alkalom nélküli munkafázis. Ellenőrizd a kezelési tervet.'
    : board.unattachedAppointments?.length ? 'Van alkalomhoz nem rendelt foglalás. Ellenőrizd a kezelési tervet.' : null;

  const visits = plannerGroups(groups).map(group => {
    const visit = toPlannerVisit(group, label, new Map(), {
      itemByWorkPhaseId, loading: false, convertAllBusy: false, blockedItem,
      // Simulation ignores visit duration. Still run every other worklist guard,
      // including blocked, missing window, unsupported pool and missing label.
      rowStateFor: item => deriveWorklistRowState(
        item.durationMinutes > 0 ? item : { ...item, durationMinutes: 1 }, {}, getWorklistItemKey(item),
      ).state,
    }, true);
    if (group.visit.appointmentId || group.phases.some(p => p.status !== 'pending' || p.appointmentId)) {
      visit.planLocked = true;
    }
    if (group.phases.length > 1 || group.phases.some(p => p.mergedIntoStepId)) visit.keepGroup = true;
    const phase = group.phases.length === 1 ? group.phases[0] : null;
    if (phase?.clinicalScope) {
      visit.scope = {
        jaw: phase.jaw, teeth: phase.teeth,
        ...(phase.clinicalScope === 'review' && !phase.prosthesisIds?.length ? {} : { prosthesisIds: phase.prosthesisIds ?? [] }),
        readOnly: !!(visit.keepGroup || phase.repairCaseId || phase.toothTreatmentId ||
          steps.some(p => p.mergedIntoStepId === phase.id)),
      };
    }
    if (incomplete && visit.status === 'open') visit.unavailable = incomplete;
    return visit;
  });
  const planRevisions: Record<string, string> = {};
  if (typeof board.planRevision === 'string') planRevisions[episodeId] = board.planRevision;
  // Keep legacy phases out of the editable visit graph and slot optimizer.
  // The same booking can occur on a phase and in unattachedAppointments.
  const appointments = new Map(mapUnattachedAppointments(board.unattachedAppointments).map(a => [a.id, a.startTime]));
  const stepsById = new Map(steps.map(step => [step.id, step]));
  const phases = unassigned.map(step => {
    const primary = step.mergedIntoStepId ? stepsById.get(step.mergedIntoStepId) : undefined;
    const item = itemByWorkPhaseId.get(primary?.id ?? step.id);
    const appointmentId = step.appointmentId ?? primary?.appointmentId ?? item?.bookedAppointmentId ?? item?.currentAppointmentId;
    const startTime = appointmentId ? appointments.get(appointmentId) ??
      (item?.bookedAppointmentId === appointmentId ? item.bookedAppointmentStartTime : null) : null;
    return { id: step.id, code: step.stepCode, pool: step.pool, label: label(step),
      status: effectiveStatus(step, stepsById), appointmentId, startTime };
  });
  for (const phase of phases) if (phase.appointmentId) appointments.delete(phase.appointmentId);
  return { visits, planRevisions, unassigned: phases.length || appointments.size ? {
    patientId, episodeId, phases, appointments: Array.from(appointments, ([id, startTime]) => ({ id, startTime })),
  } : undefined };
}

export type UnassignedWork = NonNullable<Awaited<ReturnType<typeof loadEpisodePlan>>['unassigned']> & { selectedPhaseId?: string };

/** Read the saved plan only. The caller decides when to search for openings. */
export async function loadEpisodePlan(patientId: string, episodeId: string, signal: AbortSignal) {
  if (!patientId || !episodeId) throw new Error('Hiányzik a beteg vagy a kezelés azonosítója.');
  const items = await worklist('patientId=' + encodeURIComponent(patientId), signal);
  return readVisits(patientId, episodeId, items, signal);
}

export async function loadEpisodeVisits(patientId: string, episodeId: string, signal: AbortSignal): Promise<PlannerVisit[]> {
  return (await loadEpisodePlan(patientId, episodeId, signal)).visits;
}

export async function loadClinicSnapshot(episodes: TimelineEpisode[], signal: AbortSignal): Promise<{
  snapshot: FlowSnapshot; today: string; warnings: string[]; visits: PlannerVisit[]; planRevisions: Record<string, string>;
}> {
  const selected = episodes.filter(ep => ep.status === 'open' && !ep.closedAt && !ep.patientDeceased);
  if (!selected.length || selected.length > 5 || selected.some(ep => !ep.patientId || !ep.episodeId)) {
    throw new Error('Válassz ki 1–5 nyitott kezelést.');
  }
  const patientIds = selected.map(ep => ep.patientId);
  if (new Set(patientIds).size !== selected.length || new Set(selected.map(ep => ep.episodeId)).size !== selected.length) {
    throw new Error('Betegenként egy kezelést válassz ki.');
  }
  const items = await worklist('patientIds=' + encodeURIComponent(patientIds.join(',')), signal);
  const warnings = new Set<string>();
  const doctors = new Map<string, string>();
  const slots = new Map<string, FlowAppointment>();
  const allVisits: PlannerVisit[] = [];
  const planRevisions: Record<string, string> = {};
  const combined: FlowSnapshot = { doctors: [], patients: [], steps: [], appointments: [], assignments: [] };
  let today = '';

  // loadFlowSnapshot already parallelizes slot reads. Keep one episode in flight at a time.
  for (const ep of selected) {
    const plan = await readVisits(ep.patientId, ep.episodeId, items, signal);
    const { visits } = plan;
    allVisits.push(...visits);
    Object.assign(planRevisions, plan.planRevisions);
    if (!visits.some(v => v.status === 'open')) warnings.add(ep.patientName + ' – Nincs tervezhető alkalom.');
    if (ep.obstacles?.length) {
      for (const visit of visits) if (visit.status === 'open') visit.unavailable ||= 'A kezelés jelenleg szünetel.';
    }
    const result = await loadFlowSnapshot({
      patientName: ep.patientName, treatment: ep.treatmentTypeLabel || ep.carePathwayName || ep.reason,
      provider: ep.assignedProviderName, providerId: ep.assignedProviderId,
      visits, loadSlots: fetchPlannerSlots, loadMoreSlots: fetchMorePlannerSlots,
    }, signal);
    if (today && today !== result.today) throw new Error('Új nap kezdődött. Frissítsd az időpontokat.');
    today = result.today;
    result.warnings.forEach(warning => warnings.add(ep.patientName + ' – ' + warning));

    // The visit and slot IDs are already globally unique. Only the single-patient
    // placeholder is local to each snapshot. An unknown provider is not a shared calendar.
    const { snapshot } = result;
    const patient = ep.episodeId;
    const doctor = snapshot.doctors[0];
    const provider = doctor.id === 'unassigned' ? 'unassigned-' + patient : doctor.id;
    if (!doctors.has(provider) || doctors.get(provider) === 'Kezelőorvos') doctors.set(provider, doctor.name);
    combined.patients.push({ ...snapshot.patients[0], id: patient, doctor: provider });
    combined.steps.push(...snapshot.steps.map(step => ({ ...step, patient })));
    combined.assignments.push(...snapshot.assignments);
    for (const slot of snapshot.appointments) {
      mergeAppointment(slots, { ...slot, doctor: provider, patient: slot.patient ? patient : null });
    }
  }
  combined.doctors = Array.from(doctors, ([id, name]) => ({ id, name }));
  combined.appointments = Array.from(slots.values());
  try {
    return { today, visits: allVisits, planRevisions, snapshot: validateSnapshot(combined, today), warnings: Array.from(warnings) };
  } catch {
    throw new Error('A kezelések adatai hiányosak, vagy a foglalt időpontok ütköznek. Ellenőrizd a terveket.');
  }
}
