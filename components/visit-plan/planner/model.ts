import type { WorklistItemBackend } from '@/lib/worklist-types';

export type PlannerVisit = {
  scope?: import('@/lib/treatment-flow/types').FlowScope;
  id: string;
  title: string;
  status: 'done' | 'skipped' | 'booked' | 'open';
  minutes: number | null;
  gap: number;
  /** A secured or completed appointment only. Never a projection. */
  actual: string | null;
  actualEnd?: string | null;
  needsMerge?: boolean;
  /** Mixed clinical history is immutable. A group can move as a unit only. */
  planLocked?: boolean;
  keepGroup?: boolean;
  appointmentId?: string | null;
  phase?: { id: string; label: string; pool: string };
  start: string | null;
  end: string | null;
  teeth: string[];
  jaws: string[];
  unavailable?: string;
  item?: WorklistItemBackend;
};

export type PlannerSlot = {
  id: string;
  startTime: string;
  durationMinutes?: number | null;
  dentistUserId?: string | null;
  slotPurpose?: string | null;
  dentistName?: string | null;
  dentistEmail?: string | null;
};

export type SlotSearch = {
  /** Budapest date, or an exact instant when a preceding appointment ends on that date. */
  from: string;
  includeShorter: boolean;
  readOnly?: boolean;
  /** Resolve a linked opening outside the ordinary paginated results. */
  slotId?: string;
};

const zone = 'Europe/Budapest';
const localDate = new Intl.DateTimeFormat('sv-SE', { timeZone: zone });
const localTime = new Intl.DateTimeFormat('hu-HU', { timeZone: zone, hour: '2-digit', minute: '2-digit' });
const dateOnly = /^\d{4}-\d{2}-\d{2}$/;
export function dayKey(iso: string) { return dateOnly.test(iso) ? iso : localDate.format(new Date(iso)); }
export function time(iso: string) { return localTime.format(new Date(iso)); }
const shortLabel = new Intl.DateTimeFormat('hu-HU', { timeZone: zone, month: 'short', day: 'numeric' });
const longLabel = new Intl.DateTimeFormat('hu-HU', {
  timeZone: zone, year: 'numeric', month: 'long', day: 'numeric', weekday: 'long',
});
export function dateLabel(iso: string, long = false) {
  return (long ? longLabel : shortLabel).format(new Date(iso));
}

// Date-only arithmetic, so a change of UTC offset never moves a visit by a day.
export function addDays(day: string, days: number) {
  const d = new Date(dayKey(day));
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
export function daysBetween(a: string, b: string) {
  return (Date.parse(dayKey(b)) - Date.parse(dayKey(a))) / 86400000;
}
export function monday(day: string) {
  const key = dayKey(day);
  return addDays(key, -((new Date(key).getUTCDay() + 6) % 7));
}
export function dateRange(from: string, to: string, withYear = false) {
  const a = dayKey(from);
  const b = dayKey(to);
  const month = (day: string) => new Date(day).toLocaleDateString('hu-HU', {
    timeZone: zone, month: withYear ? 'long' : 'short', day: 'numeric',
    year: withYear || a.slice(0, 4) !== b.slice(0, 4) ? 'numeric' : undefined,
  });
  if (a === b) return month(a);
  if (a.slice(0, 7) === b.slice(0, 7)) return month(a).slice(0, -1) + '–' + Number(b.slice(-2)) + '.';
  return month(a) + ' – ' + month(b);
}

export function slotLength(slot: PlannerSlot, visit: PlannerVisit) {
  return slot.durationMinutes || visit.minutes || 0;
}
export function slotHours(slot: PlannerSlot, visit: PlannerVisit) {
  const end = new Date(Date.parse(slot.startTime) + slotLength(slot, visit) * 60000);
  return time(slot.startTime) + '–' + time(end.toISOString());
}

export function shorterThanPlanned(slot: PlannerSlot, visit: PlannerVisit) {
  return !!visit.minutes && !!slot.durationMinutes && slot.durationMinutes > 0 && slot.durationMinutes < visit.minutes;
}

function bookedEnd(visit: PlannerVisit) {
  return visit.actualEnd ? Date.parse(visit.actualEnd) : Date.parse(visit.actual!) + (visit.minutes ?? 0) * 60000;
}

/** Only actual bookings constrain an earlier search, never a projected gap. */
export function previousBookingEnd(visits: PlannerVisit[], index: number) {
  let latestEnd = 0;
  for (const visit of visits.slice(0, index)) {
    if (visit.status !== 'booked' || !visit.actual || dateOnly.test(visit.actual)) continue;
    latestEnd = Math.max(latestEnd, bookedEnd(visit));
  }
  return latestEnd;
}

export function slotSearchDates(start: string | null, previousEnd: number, requested?: string, now = new Date()) {
  const earliest = Math.max(now.getTime(), previousEnd);
  const firstInstant = new Date(earliest).toISOString();
  const min = dayKey(firstInstant);
  const suggested = start && dayKey(start);
  const planned = suggested && suggested > min ? suggested : min;
  const day = requested && requested >= min ? requested : planned;
  return { min, planned, day, from: day === min && earliest > now.getTime() ? firstInstant : day };
}

export function searchDates(visits: PlannerVisit[], index: number, requested?: string, now = new Date()) {
  return slotSearchDates(visits[index].start, previousBookingEnd(visits, index), requested, now);
}

/** A shortened gap is advisory. Two actual chair times cannot overlap. */
export function overlappingBooking(visits: PlannerVisit[], active: PlannerVisit, slot: PlannerSlot) {
  const start = Date.parse(slot.startTime);
  const end = start + slotLength(slot, active) * 60000;
  return visits.find(visit => {
    if (visit.id === active.id || visit.status !== 'booked' || !visit.actual || dateOnly.test(visit.actual)) return false;
    const bookedStart = Date.parse(visit.actual);
    return start === bookedStart || (start < bookedEnd(visit) && bookedStart < end);
  });
}

export function outsideWindow(slot: PlannerSlot, visit: PlannerVisit) {
  const start = Date.parse(slot.startTime);
  // A date-only limit includes the entire Budapest day. Timestamp limits are exact.
  const before = visit.start && (dateOnly.test(visit.start) ? dayKey(slot.startTime) < visit.start : start < Date.parse(visit.start));
  const after = visit.end && (dateOnly.test(visit.end) ? dayKey(slot.startTime) > visit.end : start > Date.parse(visit.end));
  return !!(before || after);
}

export function targetDay(visits: PlannerVisit[], index: number) {
  const visit = visits[index];
  if (!visit || visit.status === 'skipped' || visit.status === 'done') return null;
  const previous = visits.slice(0, index).reverse().find(v => v.status !== 'skipped');
  const target = previous?.actual && addDays(previous.actual, visit.gap);
  if (target && (!visit.start || target >= dayKey(visit.start)) && (!visit.end || target <= dayKey(visit.end))) return target;
  return visit.start ? dayKey(visit.start) : null;
}

/** The preview models visit gaps only. Stop at fixed dates, never rewrite the server's plan. */
export function previewPlan(visits: PlannerVisit[], index: number, slot: PlannerSlot | null) {
  const estimates = new Map<string, string>();
  let conflict: PlannerVisit | undefined;
  const active = visits[index];
  const last = visits.filter(v => v.status !== 'skipped').pop();
  let finish = last?.actual ? dayKey(last.actual) : null;
  let shift = 0;
  if (!slot || !active || active.status === 'done' || active.status === 'skipped') {
    return { estimates, conflict, finish, shift };
  }

  let day = dayKey(slot.startTime);
  let base = active.actual ? dayKey(active.actual) : targetDay(visits, index);
  const slotEnd = Date.parse(slot.startTime) + slotLength(slot, active) * 60000;
  for (let i = index + 1; i < visits.length; i++) {
    const visit = visits[i];
    if (visit.status === 'skipped') continue;
    day = addDays(day, visit.gap);
    if (visit.status !== 'open' || visit.actual) {
      if (visit.status === 'booked' && visit.actual &&
          (day > dayKey(visit.actual) || (!dateOnly.test(visit.actual) && slotEnd > Date.parse(visit.actual)))) {
        conflict = visit;
      }
      break;
    }
    if (base) base = addDays(base, visit.gap);
    const earliest = visit.start && dayKey(visit.start);
    if (earliest && earliest > day) day = earliest;
    if (base && earliest && earliest > base) base = earliest;
    estimates.set(visit.id, day);
  }
  if (last && (last === active || estimates.has(last.id))) {
    finish = day;
    if (base) shift = daysBetween(base, finish);
  }
  return { estimates, conflict, finish, shift };
}
