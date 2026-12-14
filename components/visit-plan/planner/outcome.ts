import type { PlannerVisit } from './model';
import { dayKey, time } from './model';

export interface PreviousAppointment {
  id: string;
  rowVersion: string;
  linkVersion?: string;
  day: string;
  startTime: string;
  timePrecision: 'day' | 'exact';
  clinicianId: string | null;
  episodeId: string | null;
  visitId: string | null;
  workPhaseId: string | null;
  status: string | null;
  documented: boolean;
  unassigned?: boolean;
  dentistEmail?: string | null;
  recordedAt?: string;
  source?: string;
  clinicalMinutes?: number;
  completionNotes?: string;
  unsuccessfulReason?: string;
  appointmentType?: string;
}

export type OutcomeOptions = {
  clinicians: { id: string; name: string }[];
  appointments: PreviousAppointment[];
};
export type OutcomeInput = {
  requestKey: string;
  existingAppointmentId: string | null;
  expectedVersion?: string;
  episodeId: string;
  visitId: string;
  workPhaseId: string;
  clinicianId: string;
  occurredOn: string;
  occurredAt: string | null;
  precision: 'exact' | 'day';
  clinicalMinutes: number | null;
  source: string;
  appointmentType: string;
  appointmentStatus: 'completed' | 'unsuccessful';
  notes: string;
  reason?: string;
};
export type LinkInput = {
  existingAppointmentId: string;
  expectedVersion: string;
  episodeId: string;
  visitId: string;
  workPhaseId: string;
};

export type Documentation = {
  episodeId: string;
  patientId?: string;
  clinicianId?: string | null;
  sample?: OutcomeOptions;
  onSaved: (input: OutcomeInput) => void;
  onLinked?: (input: LinkInput, appointment: PreviousAppointment) => void;
};

export function needsOutcome(v: PlannerVisit) {
  return v.status === 'booked' && !!v.actual && Date.parse(v.actual) <= Date.now();
}

// Clinical dates use Budapest time even when entered abroad. Reject the missing
// hour in spring and the ambiguous repeated hour in autumn instead of guessing.
export function appointmentInstant(day: string, clock: string) {
  const utc = Date.parse(day + 'T' + clock + ':00Z');
  if (!Number.isFinite(utc)) return null;
  const possible = [1, 2].map(hours => new Date(utc - hours * 3600000).toISOString())
    .filter(iso => dayKey(iso) === day && time(iso) === clock);
  return possible.length === 1 ? possible[0] : null;
}

export function compatible(a: PreviousAppointment, episodeId: string, v: PlannerVisit) {
  return !a.status && !a.documented &&
    (a.unassigned !== false || a.workPhaseId === v.phase?.id || a.visitId === v.id || a.id === v.appointmentId) &&
    (!a.episodeId || a.episodeId === episodeId)
    && (!a.visitId || a.visitId === v.id) && (!a.workPhaseId || a.workPhaseId === v.phase?.id)
    && (!needsOutcome(v) || a.id === v.appointmentId);
}

export function visitAttempts(options: OutcomeOptions | undefined, visit: PlannerVisit) {
  return (options?.appointments ?? []).filter(a =>
    (a.status === 'completed' || a.status === 'unsuccessful') &&
    (a.id === visit.appointmentId || a.visitId === visit.id || (a.workPhaseId && a.workPhaseId === visit.phase?.id)));
}

// Only the server can distinguish a truly unassigned booking from a legacy
// link by step code, or a calendar entry in an otherwise empty visit.
export function unassignedAppointments(options: OutcomeOptions | undefined, episodeId: string) {
  return (options?.appointments ?? []).filter(a => a.unassigned && a.linkVersion && !a.workPhaseId &&
    (!a.episodeId || a.episodeId === episodeId) &&
    (a.status === 'completed' || a.status === 'unsuccessful' || (a.status === null && !a.documented)));
}

export function linkTargets(visits: PlannerVisit[], appointment: PreviousAppointment) {
  return visits.filter(v => v.phase && !v.needsMerge && (
    (v.status === 'open' && !v.appointmentId) ||
    (appointment.status === 'unsuccessful' && v.status === 'booked' && v.appointmentId &&
      v.actual && Date.parse(v.actual) > Date.now())
  ));
}
