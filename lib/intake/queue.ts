import type { IntakeEstimate, IntakeRecommendationResponse } from '@/lib/forecast-types';

const MIN_WEEKS = 10;
const MAX_WEEKS = 14;
// Concurrent patients, independent of the calendar's weekly minute target.
const PARALLEL_PER_DOCTOR = 4;
const DAY = 86_400_000;

/** One row per patient, ordered by entry timestamp and patient ID in PostgreSQL. */
export interface IntakePatient {
  patientId: string;
  version: string;
  markedAt: string | null;
  patientName: string | null;
  providerId: string | null;
  providerName: string | null;
  waitingSince: string | null;
  startedOn: string | null;
  bookedOn: string | null;
  lastBooking: string | null;
  blocked: boolean;
}

export function isWaiting(patient: IntakePatient) {
  return !patient.startedOn && !patient.bookedOn && !patient.blocked && !patient.markedAt;
}

function listPatient(patient: IntakePatient) {
  return {
    patientId: patient.patientId, version: patient.version,
    patientName: patient.patientName?.trim() || 'Névtelen beteg',
    waitingSince: patient.waitingSince, providerName: patient.providerName,
  };
}

interface Capacity {
  id: string;
  changes: Map<number, number>;
  next: number;
  demand: number;
}

/** Occupy [start, end). Fixed courses may overlap beyond the usual limit. */
function reserve(doctor: Capacity, start: number, end: number) {
  if (end <= start) return;
  const { changes } = doctor;
  changes.set(start, (changes.get(start) ?? 0) + 1);
  changes.set(end, (changes.get(end) ?? 0) - 1);
}

/**
 * A free place must last for the whole course, even across a future booking.
 * Count concurrent patients, not individual chairs. An earlier patient may
 * finish before the booking and make room for a different one.
 */
function nextStart({ changes, next }: Capacity, duration: number) {
  let occupied = 0;
  let candidate = next;
  for (const [day, delta] of Array.from(changes).sort(([a], [b]) => a - b)) {
    if (occupied >= PARALLEL_PER_DOCTOR) candidate = day;
    else if (candidate + duration <= day) break;
    occupied += delta;
  }
  // With identical durations no later request can start before this day.
  // Fold earlier events into the current balance to keep long queues cheap.
  let balance = 0;
  changes.forEach((delta, day) => {
    if (day < candidate) {
      balance += delta;
      changes.delete(day);
    }
  });
  if (balance) changes.set(candidate, (changes.get(candidate) ?? 0) + balance);
  return candidate;
}

/** For a fixed course with no known doctor prefer an available place
 * over a shorter but already full schedule. */
function peakLoad(doctor: Capacity, from: number, end: number) {
  let load = 0;
  let peak = 0;
  for (const [day, delta] of Array.from(doctor.changes).sort(([a], [b]) => a - b)) {
    if (day >= end) break;
    load += delta;
    peak = day <= from ? load : Math.max(peak, load);
  }
  return peak;
}

function simulate(
  doctorIds: string[], patients: IntakePatient[], waiting: IntakePatient[],
  today: string, duration: number, personalId: string | null,
) {
  const offset = (date: string) => (Date.parse(date) - Date.parse(today)) / DAY;
  const doctors: Capacity[] = doctorIds.map(id => ({ id, changes: new Map(), next: 0, demand: 0 }));
  const byId = new Map(doctors.map(doctor => [doctor.id, doctor]));

  // Real starts and appointments take precedence. An unassigned course is
  // charged only once, to a doctor with the least overlapping commitments.
  const fixed = patients.filter(p => p.startedOn || p.bookedOn);
  fixed.sort((a, b) => Number(!!b.providerId) - Number(!!a.providerId));
  for (const patient of fixed) {
    const start = offset(patient.startedOn ?? patient.bookedOn!);
    const end = Math.max(start + duration, patient.lastBooking ? offset(patient.lastBooking) + 1 : 0);
    if (end <= 0) continue;
    const from = Math.max(0, start);
    const assigned = patient.providerId && byId.get(patient.providerId);
    const doctor = assigned || doctors.reduce((a, b) =>
      peakLoad(a, from, end) <= peakLoad(b, from, end) ? a : b);
    reserve(doctor, from, end);
    doctor.demand++;
  }

  // On equal start dates leave room for patients who already have a
  // designated doctor. This never delays an earlier unassigned patient.
  for (const patient of waiting) {
    const doctor = patient.providerId && byId.get(patient.providerId);
    if (doctor) doctor.demand++;
  }
  for (const doctor of doctors) doctor.next = nextStart(doctor, duration);
  const firstFree = () => doctors.reduce((a, b) =>
    a.next === b.next ? (a.demand <= b.demand ? a : b) : (a.next < b.next ? a : b));
  const starts = waiting.map(patient => {
    const doctor = (patient.providerId && byId.get(patient.providerId)) || firstFree();
    if (!patient.providerId) doctor.demand++;
    const start = doctor.next;
    reserve(doctor, start, start + duration);
    doctor.next = nextStart(doctor, duration);
    return start;
  });
  const next = personalId ? byId.get(personalId)!.next : firstFree().next;
  return { starts, next };
}

export function projectIntake(input: {
  today: string;
  doctorIds: string[];
  patients: IntakePatient[];
  userId: string;
  personal: boolean;
  details: boolean;
}): IntakeRecommendationResponse {
  const { today, doctorIds, userId, personal, details } = input;
  const canUsePersonal = doctorIds.includes(userId);
  const personalId = personal && canUsePersonal ? userId : null;
  const patients = input.patients.filter(p => !p.markedAt);
  const waiting = patients.filter(isWaiting);
  const active = patients.filter(p => p.startedOn);
  const bookedCount = patients.filter(p => !p.startedOn && p.bookedOn).length;
  const run = (weeks: number) => doctorIds.length
    ? simulate(doctorIds, patients, waiting, today, weeks * 7, personalId)
    : null;
  const fast = run(MIN_WEEKS);
  const slow = run(MAX_WEEKS);
  const day = (days: number) => new Date(Date.parse(today) + days * DAY).toISOString().slice(0, 10);
  const estimate = (index?: number): IntakeEstimate | null => {
    if (!fast || !slow) return null;
    const a = index == null ? fast.next : fast.starts[index];
    const b = index == null ? slow.next : slow.starts[index];
    // An unassigned patient can land with a different doctor in each scenario.
    const minDays = Math.min(a, b);
    const maxDays = Math.max(a, b);
    return { minDays, maxDays, earliest: day(minDays), latest: day(maxDays) };
  };

  return {
    today, canUsePersonal, viewMode: personalId ? 'PERSONAL' : 'TEAM',
    doctorCount: doctorIds.length, parallelPerDoctor: PARALLEL_PER_DOCTOR,
    minWeeks: MIN_WEEKS, maxWeeks: MAX_WEEKS,
    activeCount: active.length, bookedCount,
    overdueCount: active.filter(p => p.startedOn! < day(-MAX_WEEKS * 7)).length,
    waitingCount: waiting.length,
    blockedCount: patients.length - waiting.length - active.length - bookedCount,
    estimate: estimate(),
    ...(details && {
      rows: waiting.map((patient, i) => ({ ...listPatient(patient), rank: i + 1, estimate: estimate(i) })),
      completedRows: input.patients.flatMap(p => p.markedAt ? [{ ...listPatient(p), markedAt: p.markedAt }] : [])
        .sort((a, b) => b.markedAt.localeCompare(a.markedAt)),
    }),
  };
}
