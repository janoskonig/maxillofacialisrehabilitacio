import type { FlowAppointment, FlowSnapshot, FlowStep } from '@/lib/treatment-flow/types';
import { isTempId } from '../../visit-plan-types';
import {
  addDays, dayKey, overlappingBooking, searchDates, time,
  type PlannerSlot, type PlannerVisit, type SlotSearch,
} from '../model';
import { needsOutcome } from '../outcome';
import type { SlotSource } from '../usePlannerSlots';

type Input = SlotSource & {
  visits: PlannerVisit[];
  patientName: string;
  treatment: string;
  provider?: string | null;
  providerId?: string | null;
  linkedOpening?: { slotId: string; visitId: string };
  demo?: boolean;
};

const MAX_SEARCHES = 16;
const PAGE_SIZE = 50;
const MAX_OPENINGS = 80;
const DEFAULT_SLOT_MINUTES = 30;
const PATIENT = 'patient';

function blocked(visit: PlannerVisit) {
  if (visit.unavailable) return visit.unavailable;
  const { item, phase } = visit;
  if (item?.status === 'blocked') return item.blockedReason || 'A foglalás szünetel.';
  if (visit.needsMerge) return 'Előbb vond össze az alkalom munkafázisait.';
  if (isTempId(visit.id) || (phase && isTempId(phase.id)) || (item?.workPhaseId && isTempId(item.workPhaseId))) {
    return 'Az alkalom mentése még folyamatban van.';
  }
  if (visit.actual || item?.bookedAppointmentId || (item?.stepStatus && item.stepStatus !== 'pending') ||
      (item?.workPhaseId && phase && item.workPhaseId !== phase.id)) {
    return 'A foglalás megváltozott. Frissítsd a tervet.';
  }
  return null;
}

async function openings(input: Input, visit: PlannerVisit, search: SlotSearch, signal: AbortSignal) {
  signal.throwIfAborted();
  const first = await input.loadSlots(visit, signal, search);
  signal.throwIfAborted();
  if (first.length !== PAGE_SIZE || !input.loadMoreSlots) {
    return { slots: first.slice(0, PAGE_SIZE), truncated: first.length >= PAGE_SIZE };
  }
  const next = await input.loadMoreSlots(visit, first[PAGE_SIZE - 1], signal, search);
  signal.throwIfAborted();
  return { slots: first.concat(next.slice(0, PAGE_SIZE)), truncated: next.length >= PAGE_SIZE };
}

type Candidate = { slot: PlannerSlot; doctor: string; minutes: number };
type Search = { index: number; from: string; until?: string; before: number; matches: Candidate[]; failed?: boolean };

// Count distinct visits, so a busy calendar for one visit cannot outweigh
// another provider who could cover the entire course.
function bestProvider(searches: Search[]) {
  const counts = new Map<string, number>();
  for (const { matches } of searches) {
    new Set(matches.map(m => m.doctor)).forEach(id => counts.set(id, (counts.get(id) ?? 0) + 1));
  }
  return Array.from(counts).sort(([a, x], [b, y]) => y - x || a.localeCompare(b))[0]?.[0];
}

/** Every search must describe the same physical interval for a shared opening. */
export function mergeAppointment(slots: Map<string, FlowAppointment>, slot: FlowAppointment) {
  const prior = slots.get(slot.id);
  if (prior) {
    if (prior.locked || slot.locked || prior.patient || slot.patient || prior.doctor !== slot.doctor ||
        prior.startTime !== slot.startTime || prior.day !== slot.day || prior.time !== slot.time || prior.durationInferred !== slot.durationInferred ||
        prior.minutes !== slot.minutes) {
      throw new Error('Egy időpont adatai eltérnek a kezelések között. Frissítsd az időpontokat.');
    }
    return;
  }
  slots.set(slot.id, slot);
}

/** Build a local, read-only proposal from the planner's current visit order. */
export async function loadFlowSnapshot(input: Input, signal: AbortSignal): Promise<{
  snapshot: FlowSnapshot; today: string; warnings: string[];
}> {
  signal.throwIfAborted();
  const now = new Date();
  const today = dayKey(now.toISOString());
  const visits = input.visits.filter(v => v.status !== 'skipped');
  const linked = input.linkedOpening;
  const warnings = new Set<string>();
  const assigned = input.providerId || visits.find(v => v.item?.assignedProviderId)?.item?.assignedProviderId;
  if (visits.some(v => v.item?.assignedProviderId && v.item.assignedProviderId !== assigned)) {
    throw new Error('Az alkalmakhoz eltérő orvosok tartoznak. Ellenőrizd a kezelési tervet.');
  }

  const steps: FlowStep[] = [];
  const searches: Search[] = [];
  const appointments = new Map<string, FlowAppointment>();
  const assignments: FlowSnapshot['assignments'] = [];
  let earliest = today;
  let truncated = false;
  for (let index = 0; index < visits.length; index++) {
    const visit = visits[index];
    const { id, title, gap, actual, status } = visit;
    const step: FlowStep = {
      id, patient: PATIENT, name: title, gap,
      ...(visit.scope && { scope: visit.scope }),
      ...(visit.planLocked && { planLocked: true }),
      ...(visit.keepGroup && { keepGroup: true }),
      minutes: visit.minutes && visit.minutes > 0 && Number.isInteger(visit.minutes) ? visit.minutes : 0,
      completed: status === 'done', deps: index ? [visits[index - 1].id] : [],
    };
    steps.push(step);
    if (status === 'done') {
      if (visit.unavailable) warnings.add(`${title} – ${visit.unavailable}`);
      if (actual) step.completedAt = dayKey(actual);
      else warnings.add(`${title} – A teljesítés napja hiányzik. A várakozást mától számítjuk.`);
      earliest = step.completedAt ?? today;
      continue;
    }
    if (status === 'booked') {
      if (!actual || !actual.includes('T') || !Number.isFinite(Date.parse(actual))) {
        throw new Error(`${title} – Hiányzik a foglalás pontos kezdete. Frissítsd a tervet.`);
      }
      if (needsOutcome(visit)) warnings.add(`${title} – Az elmúlt időpont eredménye még nincs rögzítve.`);
      else if (visit.unavailable) warnings.add(`${title} – ${visit.unavailable}`);
      const duration = visit.actualEnd && Math.ceil((Date.parse(visit.actualEnd) - Date.parse(actual)) / 60000);
      if (duration && duration > 0) step.minutes = duration;
      if (!(step.minutes > 0)) throw new Error(`${title} – Hiányzik a foglalás időtartama.`);
      earliest = dayKey(actual);
      const appointment = visit.appointmentId || 'booked-' + id;
      mergeAppointment(appointments, {
        id: appointment, patient: PATIENT, doctor: '', locked: true,
        day: earliest, time: time(actual), minutes: step.minutes,
      });
      assignments.push({ step: id, appointment });
      continue;
    }

    // An empty list prevents a blocked visit inheriting another visit's slots.
    step.eligibleSlots = [];
    if (index) earliest = addDays(earliest, gap);
    const proposed = searchDates(visits, index, undefined, now).from;
    const from = earliest > dayKey(proposed) ? earliest : proposed;
    earliest = dayKey(from);
    const reason = blocked(visit);
    if (reason) {
      step.blocked = true;
      warnings.add(`${title} – ${reason}`);
      continue;
    }
    if (searches.length >= MAX_SEARCHES) {
      warnings.add(`Legfeljebb ${MAX_SEARCHES} foglalható alkalomhoz kerestünk időpontot.`);
      // Reserve a search for the selected visit even in a long treatment.
      if (id !== linked?.visitId) continue;
      searches.pop();
    }
    // Discard slots which cannot fit before a later fixed visit. The end
    // of the suggested window itself is advisory, as in the manual planner.
    let remainingGap = 0;
    let until: string | undefined;
    let before = Infinity;
    for (const later of visits.slice(index + 1)) {
      remainingGap += later.gap;
      if ((later.status === 'booked' || later.status === 'done') && later.actual) {
        until = addDays(later.actual, -remainingGap);
        before = Date.parse(later.actual);
        break;
      }
    }
    searches.push({ index, from, until, before, matches: [] });
  }

  // Bound both parallel requests and total reads, even for very long plans.
  for (let i = 0; i < searches.length; i += 3) {
    await Promise.all(searches.slice(i, i + 3).map(async query => {
      const { index, from, until, before, matches } = query;
      const v = visits[index];
      const visit = assigned && v.item && !v.item.assignedProviderId
        ? { ...v, item: { ...v.item, assignedProviderId: assigned } } : v;
      const pool = visit.item?.pool ?? visit.phase?.pool;
      const search = { from, includeShorter: true, readOnly: true };
      let page;
      try {
        page = await openings(input, visit, search, signal);
      } catch {
        signal.throwIfAborted();
        // A failed availability search must not hide a saved plan or imply zero capacity.
        query.failed = true;
        steps[index].blocked = true;
        warnings.add(`${visit.title} – A szabad időpontok nem tölthetők be. Frissítsd a tervet.`);
        return;
      }
      // A far-future slot can fall outside both pages. Fetch only that ID
      // with the same constraints, then apply the same local guards below.
      if (linked?.visitId === visit.id && !page.slots.some(s => s.id === linked.slotId)) {
        try {
          const extra = await input.loadSlots(visit, signal, { ...search, slotId: linked.slotId });
          signal.throwIfAborted();
          const exact = extra.find(s => s.id === linked.slotId);
          if (exact) page.slots.push(exact);
        } catch {
          signal.throwIfAborted();
          warnings.add(`${visit.title} – A kiválasztott időpontot nem sikerült ellenőrizni. Frissítsd a tervet.`);
        }
      }
      if (page.truncated) truncated = true;
      const seen = new Set<string>();
      for (const slot of page.slots) {
        const doctor = slot.dentistUserId || (input.demo ? assigned || slot.dentistName || 'demo' : null);
        const minutes = slot.durationMinutes ?? DEFAULT_SLOT_MINUTES;
        const start = Date.parse(slot.startTime);
        if (!doctor || (assigned && doctor !== assigned) || seen.has(slot.id) ||
            (pool && slot.slotPurpose && slot.slotPurpose !== 'flexible' && slot.slotPurpose !== pool) ||
            !Number.isInteger(minutes) || minutes <= 0 ||
            !Number.isFinite(start) || start <= Date.now() || start + minutes * 60000 > before) continue;
        const day = dayKey(slot.startTime);
        if (day < dayKey(from) || (until && day > until) || overlappingBooking(visits, visit, { ...slot, durationMinutes: minutes })) continue;
        seen.add(slot.id);
        matches.push({ slot, doctor, minutes });
      }
      matches.sort((a, b) => Date.parse(a.slot.startTime) - Date.parse(b.slot.startTime));
    }));
  }
  signal.throwIfAborted();
  const preferred = linked && searches.find(s => visits[s.index].id === linked.visitId)
    ?.matches.find(m => m.slot.id === linked.slotId);
  const doctor = assigned || preferred?.doctor || bestProvider(searches) || 'unassigned';
  const selected = searches.map(q => q.matches.filter(m => m.doctor === doctor));
  const name = (assigned && input.provider) || preferred?.slot.dentistName ||
    selected.flat().find(m => m.slot.dentistName)?.slot.dentistName || input.provider || 'Kezelőorvos';
  if (!assigned && !input.demo && doctor !== 'unassigned') {
    warnings.add(preferred
      ? `Nincs kijelölt orvos. A választott időpont miatt ${name} naptárát mutatjuk.`
      : `Nincs kijelölt orvos. A legtöbb alkalomhoz ${name} naptárában találtunk helyet, így csak ezt vizsgáltuk.`);
  }
  appointments.forEach(appointment => { appointment.doctor = doctor; });

  // Take turns between visits instead of spending the budget on early dates.
  const retained = new Set<string>();
  if (preferred) retained.add(preferred.slot.id);
  for (let n = 0; n < PAGE_SIZE * 2; n++) {
    for (const matches of selected) {
      if (!matches[n]) continue;
      if (retained.size < MAX_OPENINGS) retained.add(matches[n].slot.id);
      else if (!retained.has(matches[n].slot.id)) truncated = true;
    }
  }
  selected.forEach((matches, i) => {
    if (searches[i].failed) return;
    const step = steps[searches[i].index];
    for (const { slot, minutes } of matches) {
      const id = slot.id;
      if (!retained.has(id)) continue;
      step.eligibleSlots!.push(id);
      if (slot.durationMinutes == null) {
        warnings.add(`Az időtartam nélküli szabad időpontoknál ${DEFAULT_SLOT_MINUTES} perccel számoltunk.`);
      }
      mergeAppointment(appointments, {
        id, doctor, patient: null, locked: false, startTime: slot.startTime, day: dayKey(slot.startTime), time: time(slot.startTime), minutes,
        ...(slot.durationMinutes == null ? { durationInferred: true } : {}),
      });
    }
    if (!step.eligibleSlots!.length) warnings.add(`${step.name} – A vizsgált időpontok között nincs megfelelő szabad hely.`);
  });
  if (truncated) warnings.add(`A keresés korlátozott. A számítás legfeljebb ${MAX_OPENINGS} szabad időpontot vesz figyelembe.`);

  return {
    today, warnings: Array.from(warnings),
    snapshot: {
      doctors: [{ id: doctor, name }],
      patients: [{ id: PATIENT, name: input.patientName, type: input.treatment, doctor, priority: 1 }],
      steps, appointments: Array.from(appointments.values()), assignments,
    },
  };
}
