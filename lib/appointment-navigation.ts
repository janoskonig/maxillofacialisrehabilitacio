import { getAppointmentTypeLabel } from './appointment-constants';

/** Keep the visit context when opening a chart from the schedule. */
export function appointmentChartHref(visit: { id: string; patientId: string; episodeId?: string | null }) {
  const search = new URLSearchParams({ appointmentId: visit.id });
  if (visit.episodeId) search.set('episodeId', visit.episodeId);
  return `/patients/${encodeURIComponent(visit.patientId)}/view?${search}`;
}

export function appointmentManagementHref(visit: { id: string; patientId: string; episodeId?: string | null }) {
  const search = new URLSearchParams();
  if (visit.episodeId) search.set('episodeId', visit.episodeId);
  search.set('statusAppointmentId', visit.id);
  return `/patients/${encodeURIComponent(visit.patientId)}/stages?${search}#gyors-foglalas`;
}

/** An unsuccessful attempt keeps its history. Start the new booking from the
 * visit's existing work phase, never from a generic patient booking form. */
export function rebookAppointmentHref(visit: {
  id: string; patientId: string; episodeId?: string | null;
  workPhaseId?: string | null; stepCode?: string | null;
}) {
  if (!visit.episodeId) return appointmentChartHref(visit);
  const search = new URLSearchParams({ episodeId: visit.episodeId });
  if (visit.workPhaseId) search.set('rebookPhase', visit.workPhaseId);
  else if (visit.stepCode) search.set('rebookStep', visit.stepCode);
  return `/patients/${encodeURIComponent(visit.patientId)}/episodes?${search}#kezelesi-alkalmak`;
}

export function clinicDay(date: Date) {
  return date.toLocaleDateString('sv-SE', { timeZone: 'Europe/Budapest' });
}

interface Visit {
  startTime: string;
  durationMinutes?: number | null;
  timePrecision?: 'day' | 'exact' | null;
  appointmentStatus?: string | null;
}

export function visitTime(visit: Visit) {
  const start = Date.parse(visit.startTime);
  const end = start + Math.max(0, visit.durationMinutes || 0) * 60000;
  const format = (v: number) => new Date(v).toLocaleTimeString('hu-HU', {
    timeZone: 'Europe/Budapest', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  const exact = visit.timePrecision !== 'day' && Number.isFinite(start);
  return { start, end, from: exact ? format(start) : 'Napi', until: exact && end > start ? format(end) : '' };
}

// Old unclosed entries remain actionable in the list. Never mark them attended automatically.
export function nextVisit<T extends Visit>(visits: T[], now: number): T | undefined {
  return visits.find(visit => {
    if (visit.appointmentStatus || visit.timePrecision === 'day') return false;
    const { start, end } = visitTime(visit);
    return start >= now || end > now;
  });
}

export function visitLabel(visit: {
  phaseLabels?: string[]; stepLabel?: string | null; typeLabel?: string | null; appointmentType?: string | null;
}) {
  const phases = visit.phaseLabels?.filter(Boolean).join(', ') || visit.stepLabel?.replace(/_/g, ' ');
  const label = visit.typeLabel?.trim();
  return Array.from(new Set([phases, label].filter(Boolean))).join(' · ') || getAppointmentTypeLabel(visit.appointmentType) || 'Időpont';
}

export function calendarVisitHref(visit: Visit & { id: string }) {
  const params = new URLSearchParams({ view: 'day', date: clinicDay(new Date(visit.startTime)), appointmentId: visit.id });
  return '/calendar?' + params;
}
