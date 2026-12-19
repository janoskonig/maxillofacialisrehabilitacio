import type {
  Assignment, FlowAppointment, FlowMetrics, FlowResult, FlowSnapshot, FlowStep,
  RankedOpening, Schedule, Weights,
} from './types';

/** Treatment Flow's objectives, in order: length, access, priority-weighted access, unused chair time. */
export const PROFILES: Record<'compact' | 'access' | 'priority' | 'efficiency' | 'balanced', Weights> = {
  compact: [60, 15, 20, 5],
  access: [15, 55, 25, 5],
  priority: [15, 10, 65, 10],
  efficiency: [15, 15, 15, 55],
  balanced: [40, 25, 25, 10],
};

export function weightedLoss(metrics: FlowMetrics, weights: Weights): number {
  const total = weights.reduce((sum, w) => sum + w, 0) || 1;
  return metrics.losses.reduce((sum, loss, i) => sum + loss * weights[i], 0) / total;
}

type Options = { today: string; moveUnlocked?: boolean; ignoreDuration?: boolean };
type Slot = FlowAppointment & ReturnType<typeof interval>;
type Plan = Map<string, Slot>; // visit ID -> slot
type Route = { plan: Plan; first: number; last: number; minutes: number };
const DAY_MS = 86400000;
const dayNumber = (day: string) => Date.parse(day + 'T00:00:00Z') / DAY_MS;
const isoDay = (day: number) => new Date(day * DAY_MS).toISOString().slice(0, 10);
const validDay = (day: string) => /^\d{4}-\d{2}-\d{2}$/.test(day)
  && Number.isFinite(dayNumber(day)) && isoDay(dayNumber(day)) === day;
const duration = (n: number) => Number.isInteger(n) && n > 0;
const fixed = (a: FlowAppointment) => a.locked || a.patient != null;

function interval(a: Pick<FlowAppointment, 'day' | 'time' | 'minutes'>) {
  const [hour, minute] = a.time.split(':').map(Number);
  const day = dayNumber(a.day);
  const start = day * 1440 + hour * 60 + minute;
  return { dayNumber: day, start, end: start + a.minutes };
}
const overlaps = (a: ReturnType<typeof interval>, b: ReturnType<typeof interval>) =>
  a.start < b.end && b.start < a.end;

/** Project actual bookings and manual pins into the provider's free-slot list.
 * Suggestions are alternatives and should remain selectable for comparison. */
export function providerCalendar(data: FlowSnapshot, doctor: string) {
  const slots = data.appointments.filter(a => a.doctor === doctor);
  const pins = new Set(data.assignments.map(x => x.appointment));
  const occupied = (a: FlowAppointment) => fixed(a) || pins.has(a.id);
  const held = slots.filter(occupied).map(interval);
  const available = (a: Pick<FlowAppointment, 'day' | 'time' | 'minutes'>) => {
    const candidate = interval(a);
    return !held.some(h => overlaps(h, candidate));
  };
  const visible = slots.filter(a => occupied(a) || available(a))
    .sort((a, b) => (a.day + a.time).localeCompare(b.day + b.time));
  return { slots: visible, free: visible.filter(a => !occupied(a)), available };
}

function index<T extends { id: string }>(items: T[]): Map<string, T> {
  const map = new Map(items.map(item => [item.id, item]));
  if (map.size !== items.length || items.some(item => typeof item.id !== 'string' || !item.id)) {
    throw new Error('Invalid or duplicate Treatment Flow IDs');
  }
  return map;
}

function prepare(input: FlowSnapshot, { today, moveUnlocked = true, ignoreDuration = false }: Options) {
  if (!validDay(today) || ![input?.doctors, input?.patients, input?.steps, input?.appointments, input?.assignments].every(Array.isArray)) {
    throw new Error('Invalid Treatment Flow snapshot');
  }
  const data: FlowSnapshot = JSON.parse(JSON.stringify(input));
  const now = dayNumber(today);
  const doctors = index(data.doctors);
  const patients = index(data.patients);
  const steps = index(data.steps);
  const cases = new Map<string, FlowStep[]>();
  for (const p of data.patients) {
    if (!doctors.has(p.doctor) || ![1, 2, 3].includes(p.priority)) throw new Error('Invalid patient');
    cases.set(p.id, []);
  }
  const slots = data.appointments.map(a => {
    if (!doctors.has(a.doctor) || !validDay(a.day) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(a.time)
      || !duration(a.minutes) || typeof a.locked !== 'boolean' || (a.patient != null && !patients.has(a.patient))) {
      throw new Error('Invalid appointment');
    }
    return { ...a, ...interval(a) };
  }).sort((a, b) => a.start - b.start || a.id.localeCompare(b.id));
  const byId = index(slots);
  const held = slots.filter(fixed);

  // Topological order works for both linear visit plans and several independent prerequisites.
  const visited = new Set<string>();
  const visiting = new Set<string>();
  const children = new Map<string, FlowStep[]>();
  const eligible = new Map<string, Set<string>>();
  const completed = new Map<string, number>();
  function visit(s: FlowStep) {
    if (visited.has(s.id)) return;
    if (visiting.has(s.id)) throw new Error('Cyclic treatment dependencies');
    visiting.add(s.id);
    // Zero denotes an unknown visit length. Every actual slot must still have a positive interval.
    if (!patients.has(s.patient) || (!duration(s.minutes) && s.minutes !== 0) || !Number.isInteger(s.gap) || s.gap < 0
      || typeof s.completed !== 'boolean' || (s.completedAt != null && !validDay(s.completedAt))
      || !Array.isArray(s.deps) || (s.eligibleSlots != null && !Array.isArray(s.eligibleSlots))) {
      throw new Error('Invalid visit');
    }
    for (const id of s.deps) {
      const parent = steps.get(id);
      if (!parent || parent.patient !== s.patient) throw new Error('Invalid visit prerequisite');
      visit(parent);
      const list = children.get(id) ?? [];
      list.push(s);
      children.set(id, list);
    }
    if (s.eligibleSlots) eligible.set(s.id, new Set(s.eligibleSlots));
    if (s.completed) completed.set(s.id, s.completedAt ? dayNumber(s.completedAt) : now);
    cases.get(s.patient)!.push(s);
    visiting.delete(s.id);
    visited.add(s.id);
  }
  data.steps.forEach(visit);

  function toPlan(as: Assignment[]): Plan | null {
    const plan: Plan = new Map();
    for (const x of as) {
      const slot = byId.get(x.appointment);
      if (!slot || !steps.has(x.step) || plan.has(x.step)) return null;
      plan.set(x.step, slot);
    }
    return plan;
  }
  const initial = toPlan(data.assignments);
  if (!initial) throw new Error('Invalid assignment references');
  const original: Plan = initial;
  const immutable = (id: string, a: Slot) => !moveUnlocked || fixed(a) || a.dayNumber < now || completed.has(id);

  function conflicts(s: FlowStep, a: Slot, plan: Plan) {
    for (const h of held) {
      if (h !== a && (h.doctor === a.doctor || h.patient === s.patient) && overlaps(a, h)) return true;
    }
    let conflict = false;
    plan.forEach((other, id) => {
      if (id !== s.id && overlaps(a, other) && (other.doctor === a.doctor || steps.get(id)!.patient === s.patient)) conflict = true;
    });
    return conflict;
  }

  const lengthFits = (s: FlowStep, a: Slot) => ignoreDuration || (s.minutes > 0 && s.minutes <= a.minutes);
  // Count only time inside this slot. A long visit cannot earn more than 100% utilization.
  const occupiedMinutes = (s: FlowStep, a: Slot) => Math.min(s.minutes, a.minutes);

  function fits(s: FlowStep, a: Slot, plan: Plan) {
    const existing = original.get(s.id) === a;
    if (!existing && (s.completed || s.blocked || fixed(a) || a.dayNumber < now || eligible.get(s.id)?.has(a.id) === false)) return false;
    if (a.patient != null && a.patient !== s.patient) return false;
    if (!(existing && a.dayNumber < now) && a.doctor !== patients.get(s.patient)!.doctor) return false;
    if (!lengthFits(s, a)) return false;

    // Existing visits may have been booked manually before their predecessors. Keep both
    // endpoints of an existing override, but check every new placement against both sides.
    for (const dep of s.deps) {
      const previous = plan.get(dep);
      if (existing && (previous === original.get(dep) || (!previous && immutable(s.id, a)))) continue;
      const day = previous?.dayNumber ?? completed.get(dep);
      if (day == null || a.dayNumber - day < s.gap || (previous && previous.end > a.start)) return false;
    }
    for (const child of children.get(s.id) ?? []) {
      const next = plan.get(child.id);
      if (existing && next === original.get(child.id)) continue;
      const day = next?.dayNumber ?? completed.get(child.id);
      if (day != null && (day - a.dayNumber < child.gap || (next && a.end > next.start))) return false;
    }
    return !conflicts(s, a, plan);
  }

  function validate(as: Assignment[]): boolean {
    const plan = toPlan(as);
    if (!plan) return false;
    for (const [id, a] of Array.from(original)) {
      if (immutable(id, a) && plan.get(id) !== a) return false;
    }
    return Array.from(plan).every(([id, a]) => fits(steps.get(id)!, a, plan));
  }
  if (!validate(data.assignments)) throw new Error('Conflicting appointment assignments');

  const choices = new Map<string, Slot[]>();
  const shortest = new Map<string, number>();
  for (const s of data.steps) {
    if (s.completed) continue;
    const doctor = patients.get(s.patient)!.doctor;
    const openings = slots.filter(a => a.doctor === doctor && a.dayNumber >= now && !fixed(a)
      && lengthFits(s, a) && eligible.get(s.id)?.has(a.id) !== false);
    choices.set(s.id, openings);
    shortest.set(s.id, Math.min(...openings.map(a => a.minutes)));
  }

  function routeSearch(pid: string, base: Plan, ignore?: Slot) {
    const visits = cases.get(pid)!;
    const pending = visits.filter(s => !s.completed && !base.has(s.id));
    const dates = visits.map(s => base.get(s.id)?.dayNumber ?? completed.get(s.id)).filter((d): d is number => d != null);
    const initial: Route = { plan: base, first: Math.min(...dates), last: Math.max(...dates), minutes: 0 };
    if (!pending.length) return { routes: [initial], allocated: 0 };
    const routes: Route[] = [];
    let allocated = 0;
    function place(r: Route, s: FlowStep, a: Slot): Route {
      return {
        plan: new Map(r.plan).set(s.id, a),
        first: Math.min(r.first, a.dayNumber), last: Math.max(r.last, a.dayNumber),
        minutes: r.minutes + a.minutes,
      };
    }

    // Explore delayed starts independently, so a good compact plan isn't evicted by
    // earlier starts. Bound subsequent branches and retain a short-chair alternative.
    const first = pending[0];
    const starts = choices.get(first.id)!.filter(a => a !== ignore && fits(first, a, base));
    const limit = 80;
    const sample = starts.length <= limit ? starts : Array.from({ length: limit }, (_, i) =>
      starts[Math.round(i * (starts.length - 1) / (limit - 1))]);
    for (const start of sample) {
      let beam = [place(initial, first, start)];
      allocated = Math.max(allocated, 1);
      for (let i = 1; i < pending.length && beam.length; i++) {
        const s = pending[i];
        const next: Route[] = [];
        for (const route of beam) {
          const feasible: Slot[] = [];
          let bestFit: Slot | undefined;
          let earliest = now * 1440;
          for (const dep of s.deps) {
            const before = route.plan.get(dep);
            const day = before?.dayNumber ?? completed.get(dep)!;
            earliest = Math.max(earliest, (day + s.gap) * 1440, before?.end ?? -Infinity);
          }
          for (const a of choices.get(s.id)!) {
            if (a.start < earliest || a === ignore || !fits(s, a, route.plan)) continue;
            if (feasible.length < 3) feasible.push(a);
            if (!bestFit || a.minutes < bestFit.minutes) bestFit = a;
            if (feasible.length === 3 && bestFit.minutes === shortest.get(s.id)) break;
          }
          if (bestFit && !feasible.includes(bestFit)) feasible.push(bestFit);
          for (const a of feasible) next.push(place(route, s, a));
        }
        next.sort((a, b) => a.last - b.last || a.minutes - b.minutes);
        beam = next.slice(0, 5);
        if (next.length > 5) {
          const efficient = next.reduce((a, b) => a.minutes <= b.minutes ? a : b);
          if (!beam.includes(efficient)) beam.push(efficient);
        }
        if (beam.length) allocated = Math.max(allocated, i + 1);
      }
      routes.push(...beam);
    }
    return { routes, allocated };
  }

  function rankOpening(opening: FlowAppointment): RankedOpening[] {
    const a = byId.get(opening.id);
    if (!a || a.dayNumber < now || fixed(a) || Array.from(original.values()).includes(a)) return [];
    const ranked: RankedOpening[] = [];
    const compact = (routes: Route[]) => routes.sort((x, y) => (x.last - x.first) - (y.last - y.first) || x.last - y.last)[0];
    const alternatives = new Map<string, Route | undefined>();
    for (const s of data.steps) {
      if (s.completed || original.has(s.id) || !fits(s, a, original)) continue;
      const p = patients.get(s.patient)!;
      const search = routeSearch(p.id, new Map(original).set(s.id, a));
      const best = compact(search.routes);
      if (!alternatives.has(p.id)) alternatives.set(p.id, compact(routeSearch(p.id, original, a).routes));
      const alternative = alternatives.get(p.id);
      const span = best ? best.last - best.first : null;
      const penalty = span != null && alternative ? Math.max(0, Math.ceil((span - (alternative.last - alternative.first)) / 2)) : 0;
      const remaining = cases.get(p.id)!.filter(t => !t.completed && !original.has(t.id) && t.id !== s.id).length;
      const ready = s.deps.length ? Math.max(...s.deps.map(id => (original.get(id)?.dayNumber ?? completed.get(id)!) + s.gap)) : now;
      const slack = Math.min(30, Math.max(0, a.dayNumber - ready));
      const score = [0, 12, 25, 40][p.priority] + Math.round(30 * occupiedMinutes(s, a) / a.minutes) + Math.round(slack / 2)
        + Math.max(0, Math.round(15 * (remaining ? search.allocated / remaining : 1)) - penalty);
      ranked.push({ p, s, score, estimate: { finish: best ? isoDay(best.last) : null, span } });
    }
    return ranked.sort((a, b) => b.score - a.score || b.p.priority - a.p.priority || a.s.id.localeCompare(b.s.id));
  }

  function optimize(scope = data.patients.map(p => p.id), weights: Weights = PROFILES.balanced): FlowResult {
    const ids = Array.from(new Set(scope)).filter(pid => cases.get(pid)?.some(s => !s.completed));
    const horizon = Math.max(1, (slots[slots.length - 1]?.dayNumber ?? now) - now);
    const earliest = Math.min(now, ...Array.from(completed.values()), ...Array.from(original.values(), a => a.dayNumber));
    const scale = horizon + now - earliest;
    function measure(plan: Plan): FlowMetrics {
      let span = 0, wait = 0, priorityWait = 0, priorities = 0, complete = 0, minutes = 0, booked = 0;
      for (const pid of ids) {
        const p = patients.get(pid)!;
        let first = Infinity, last = -Infinity, next = Infinity, full = true;
        for (const s of cases.get(pid)!) {
          const a = plan.get(s.id);
          const day = a?.dayNumber ?? completed.get(s.id);
          if (day == null) { full = false; continue; }
          first = Math.min(first, day);
          last = Math.max(last, day);
          if (a && !s.completed && day >= now) {
            next = Math.min(next, day);
            minutes += occupiedMinutes(s, a);
            booked += a.minutes;
          }
        }
        if (full) complete++;
        const delay = full && Number.isFinite(next) ? next - now : horizon + 1;
        span += full ? last - first : scale + 1;
        wait += delay;
        priorityWait += delay * p.priority;
        priorities += p.priority;
      }
      const avgSpan = span / (ids.length || 1), avgWait = wait / (ids.length || 1);
      const avgPriority = priorityWait / (priorities || 1), efficiency = booked ? 100 * minutes / booked : 0;
      return {
        complete, total: ids.length, avgSpan, avgWait, avgPriority, efficiency,
        losses: [avgSpan / (scale + 1), avgWait / (horizon + 1), avgPriority / (horizon + 1), 1 - efficiency / 100],
      };
    }
    function schedule(plan: Plan): Schedule {
      const as = Array.from(plan, ([step, a]) => ({ step, appointment: a.id })).sort((a, b) => a.step.localeCompare(b.step));
      return { as, key: JSON.stringify(as.map(x => [x.step, x.appointment])), m: measure(plan) };
    }
    const baseline = schedule(original);
    const compare = (w: Weights) => (a: Schedule, b: Schedule) =>
      b.m.complete - a.m.complete || weightedLoss(a.m, w) - weightedLoss(b.m, w) || a.key.localeCompare(b.key);
    const preferred = compare(weights);
    const axes: Weights[] = [weights, [100, 0, 0, 0], [0, 100, 0, 0], [0, 0, 100, 0], [0, 0, 0, 100]];
    function diverse(list: Schedule[]) {
      const keep = new Map<string, Schedule>();
      for (const w of axes) {
        const better = compare(w);
        const best = list.reduce((a, b) => better(a, b) <= 0 ? a : b);
        keep.set(best.key, best);
      }
      for (const candidate of list.sort(preferred)) {
        if (keep.size >= 10) break;
        keep.set(candidate.key, candidate);
      }
      return Array.from(keep.values());
    }
    const orders = [
      ids.slice().sort((a, b) => patients.get(b)!.priority - patients.get(a)!.priority || a.localeCompare(b)),
      ids.slice().sort((a, b) => cases.get(b)!.length - cases.get(a)!.length || a.localeCompare(b)),
    ];
    const pool = new Map([[baseline.key, baseline]]);
    const retained = new Map(Array.from(original).filter(([id, a]) => !ids.includes(steps.get(id)!.patient) || immutable(id, a)));
    const seeds = retained.size < original.size ? [original, retained] : [original];
    const seenOrders = new Set<string>();
    for (const order of orders) {
      const key = JSON.stringify(order);
      if (seenOrders.has(key)) continue;
      seenOrders.add(key);
      for (const seed of seeds) {
        let beam = [schedule(seed)];
        for (const pid of order) {
          const next = new Map<string, Schedule>();
          for (const state of beam) {
            next.set(state.key, state);
            const base = toPlan(state.as)!;
            for (const s of cases.get(pid)!) if (!retained.has(s.id)) base.delete(s.id);
            for (const route of routeSearch(pid, base).routes) {
              const candidate = schedule(route.plan);
              next.set(candidate.key, candidate);
            }
          }
          beam = diverse(Array.from(next.values()));
        }
        for (const candidate of beam) {
          const plan = toPlan(candidate.as)!;
          if (Array.from(original.keys()).every(id => plan.has(id)) && validate(candidate.as)) pool.set(candidate.key, candidate);
        }
      }
    }
    const maxCoverage = Math.max(...Array.from(pool.values(), candidate => candidate.m.complete));
    const eligible = Array.from(pool.values()).filter(x => x.m.complete === maxCoverage && maxCoverage > 0);
    const dominates = (a: Schedule, b: Schedule) => a.m.losses.every((x, i) => x <= b.m.losses[i] + 1e-9)
      && a.m.losses.some((x, i) => x < b.m.losses[i] - 1e-9);
    const vectors = new Set<string>();
    const frontier = eligible.sort(preferred).filter(x => {
      const key = x.m.losses.map(n => n.toFixed(8)).join(',');
      if (vectors.has(key) || eligible.some(y => dominates(y, x))) return false;
      vectors.add(key);
      return true;
    });
    return { baseline, maxCoverage, frontier, recommended: frontier[0] ?? null };
  }
  return { data, engine: { optimize, rankOpening, validate } };
}

export function createEngine(snapshot: FlowSnapshot, options: Options) {
  return prepare(snapshot, options).engine;
}

/** A simulated visit occupies exactly one opening, regardless of planned visit length. */
export function createSimulationEngine(snapshot: FlowSnapshot, today: string) {
  return createEngine(snapshot, { today, moveUnlocked: false, ignoreDuration: true });
}

export function validateSnapshot(snapshot: FlowSnapshot, today: string): FlowSnapshot {
  return prepare(snapshot, { today }).data;
}
