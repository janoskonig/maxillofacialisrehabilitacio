import type { WorkPhaseBookingApi } from '@/hooks/useWorkPhaseBooking';
import {
  isTempId, summarizeVisitStatusV2, visitDisplayLabel, visitGapDays, visitHasOpenAppointment,
  visitTotalMinutes, type EpisodeStep, type StepProjectionInfo, type VisitGroup,
} from '../visit-plan-types';
import { dayKey, type PlannerSlot, type PlannerVisit, type SlotSearch } from './model';

// Keep empty calendar placeholders in the editor (migration 094). A visit
// left with no booking, label, duration or phases is not a treatment step.
export function plannerGroups(groups: VisitGroup[]) {
  const planned = groups.filter(({ visit, phases }) =>
    phases.length || visit.appointmentId || visit.label?.trim() || visit.plannedDurationMinutes);
  return planned.length ? planned : groups;
}

export function toPlannerVisit(
  group: VisitGroup,
  getLabel: (step: EpisodeStep) => string,
  projections: Map<string, StepProjectionInfo>,
  booking: Pick<WorkPhaseBookingApi, 'itemByWorkPhaseId' | 'rowStateFor' | 'blockedItem' | 'loading' | 'convertAllBusy'>,
  ignoreDuration = false,
): PlannerVisit {
  const { visit, primaries } = group;
  const phases = group.phases.filter(p => p.status !== 'skipped');
  const open = primaries.filter(p => p.status === 'pending' || p.status === 'scheduled');
  const anchor = open.find(p => p.status === 'scheduled') ?? open[0];
  const item = anchor && booking.itemByWorkPhaseId.get(anchor.id);
  const state = item && booking.rowStateFor(item);
  const projection = anchor && projections.get(anchor.id);
  const summary = summarizeVisitStatusV2(visit, primaries);
  const status = summary.key === 'teljesult' ? 'done' : summary.key === 'kihagyva' ? 'skipped'
    : visitHasOpenAppointment(visit) ? 'booked' : 'open';
  const actual = status === 'booked' ? visit.appointmentStart
    : status === 'done' ? (visit.appointmentStatus === 'completed' && visit.appointmentStart)
        || primaries.map(p => p.completedAt).filter(Boolean).sort().pop() || null
    : null;

  // Multi-primary legacy visits must go through prepare-booking first. Never
  // merge phases or claim the visit is booked just by opening the preview.
  let unavailable: string | undefined;
  let needsMerge = false;
  if (status === 'done' && visit.appointmentId && primaries.some(p => p.appointmentId && p.appointmentId !== visit.appointmentId)) {
    unavailable = 'A vizit és a munkafázis eltérő foglaláshoz kapcsolódik. Ellenőrizd az időpontok előzményeit.';
  }
  if (status === 'open' || status === 'booked') {
    if (booking.loading || booking.convertAllBusy || state === 'BOOKING_IN_PROGRESS') unavailable = 'Foglalások frissítése…';
    else if (booking.blockedItem || state === 'BLOCKED') unavailable = booking.blockedItem?.blockedReason || 'A foglalás jelenleg szünetel.';
    else if (!phases.length) unavailable = 'Rendelj kezelést az alkalomhoz a szerkesztőben.';
    else if (open.length > 1) {
      needsMerge = !isTempId(visit.id) && open.every(p => !isTempId(p.id));
      unavailable = 'Az időpontok kereséséhez vond össze az alkalom nyitott munkafázisait. Ezzel még nem foglalsz időpontot.';
    }
    else if (!item || isTempId(anchor.id) || (!ignoreDuration && !item.durationMinutes) || !item.windowStart || !item.windowEnd ||
      !['work', 'consult', 'control'].includes(item.pool) || (state !== 'READY' && state !== 'BOOKED')) {
      unavailable = 'Ehhez az alkalomhoz jelenleg nincs foglalható munkafázis.';
    } else if (status === 'booked'
      ? !actual || state !== 'BOOKED' || anchor.appointmentId !== visit.appointmentId || item.bookedAppointmentId !== visit.appointmentId
      : state === 'BOOKED') {
      unavailable = 'A foglalás és a terv összerendelését ellenőrizni kell.';
    }
  }

  const primary = open.length === 1 ? open[0] : !open.length ? primaries[0] : undefined;
  const phase = primary && !isTempId(primary.id) && !isTempId(visit.id) ? {
    id: primary.id, pool: primary.pool,
    label: phases.filter(p => p.id === primary.id || p.mergedIntoStepId === primary.id).map(getLabel).join(' + '),
  } : undefined;
  // The projected bounds inherit the previous visit's clock time. The planner
  // displays whole clinic days, including the first morning and last afternoon.
  const start = item?.windowStart ?? projection?.windowStart;
  const end = item?.windowEnd ?? projection?.windowEnd;
  return {
    phase, appointmentId: visit.appointmentId,
    id: visit.id, title: visitDisplayLabel(visit, phases.length ? phases : group.phases, getLabel),
    minutes: needsMerge ? visitTotalMinutes(visit, primaries) : item?.durationMinutes || visitTotalMinutes(visit, primaries),
    actualEnd: status === 'booked' ? visit.appointmentEnd : null, needsMerge,
    gap: visitGapDays(visit), actual, status,
    start: start ? dayKey(start) : null,
    end: end ? dayKey(end) : null,
    teeth: Array.from(new Set(phases.flatMap(p => p.teeth.length ? p.teeth : p.toothNumber ? [String(p.toothNumber)] : []))),
    jaws: Array.from(new Set(phases.flatMap(p => p.jaw && !p.teeth.length && !p.toothNumber ? [p.jaw] : []))),
    item, unavailable,
  };
}

export function fetchPlannerSlots(visit: PlannerVisit, signal: AbortSignal, search?: SlotSearch): Promise<PlannerSlot[]> {
  return fetchSlotPage(visit, signal, search);
}

export function fetchMorePlannerSlots(visit: PlannerVisit, after: PlannerSlot, signal: AbortSignal, search?: SlotSearch): Promise<PlannerSlot[]> {
  return fetchSlotPage(visit, signal, search, after);
}

async function fetchSlotPage({ item, unavailable, status }: PlannerVisit, signal: AbortSignal, search?: SlotSearch, after?: PlannerSlot): Promise<PlannerSlot[]> {
  if (!item || unavailable || !item.windowStart || !item.windowEnd) return [];
  // bookableWindowStart is an advisory snapshot. A cancellation can open an
  // earlier slot between loading the worklist and searching or refreshing.
  const query = new URLSearchParams({
    pool: item.pool, limit: '50', nearestFree: '1', paged: '1',
    durationMinutes: String(search?.includeShorter && status === 'open' ? 1 : item.durationMinutes),
    windowStart: search?.from ?? dayKey(item.windowStart),
  });
  if (search?.readOnly) query.set('readOnly', '1');
  if (search?.slotId) query.set('slotId', search.slotId);
  if (item.assignedProviderId) query.set('providerId', item.assignedProviderId);
  if (after) {
    query.set('afterStart', after.startTime);
    query.set('afterId', after.id);
  }
  const res = await fetch('/api/worklists/slots-for-booking?' + query, { credentials: 'include', cache: 'no-store', signal });
  if (!res.ok) throw new Error('Az időpontok lekérése sikertelen.');
  return (await res.json()).slots ?? [];
}
