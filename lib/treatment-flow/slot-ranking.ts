import type { Pool } from 'pg';
import { HttpError, type AuthPayload } from '@/lib/auth-server';
import { clinicianAvailableSql, patientAvailableSql } from '@/lib/queries/calendar-openings';
import { buildWorklistUrl } from '@/lib/build-worklist-url';
import { deriveWorklistRowState, getWorklistItemKey, type WorklistItemBackend } from '@/lib/worklist-types';
import type { EpisodeWorkPhaseRow } from '@/lib/next-step-engine';

type Slot = { id: string; startTime: string; providerId: string; durationMinutes: number | null; pool: string };
export type SlotCandidate = {
  patientName: string;
  patientId: string;
  episodeId: string;
  workPhaseId: string;
  stepLabel: string;
  durationMinutes: number | null;
  windowStartDate: string;
  windowEndDate: string;
  overdueDays: number;
  waitingDays: number;
  worklistUrl: string;
};
export type SlotRanking = { slot: Slot; items: SlotCandidate[] };

export async function readRankingSlot(db: Pool, id: string, auth: AuthPayload): Promise<Slot> {
  if (auth.restrictedView || !['admin', 'fogpótlástanász'].includes(auth.role)) {
    throw new HttpError(403, 'Nincs hozzáférés az időablakhoz.');
  }
  const { rows } = await db.query<Omit<Slot, 'startTime'> & {startTime: Date}>(
    `SELECT ats.id, ats.user_id AS "providerId", ats.start_time AS "startTime",
            ats.duration_minutes AS "durationMinutes", COALESCE(ats.slot_purpose, 'flexible') AS pool
       FROM available_time_slots ats
      WHERE ats.id = $1 AND ats.status = 'available' AND ats.state = 'free' AND ats.start_time > CURRENT_TIMESTAMP
        AND ($2::uuid IS NULL OR ats.user_id = $2::uuid)
        AND ${clinicianAvailableSql()}`, [id, auth.role === 'admin' ? null : auth.userId]
  );
  if (!rows.length) throw new HttpError(409, 'Az időablak már nem elérhető. Frissítsd az időablakokat.');
  return { ...rows[0], startTime: rows[0].startTime.toISOString() };
}

// The same planner needs a persisted visit and a consistent appointment link.
// Do this before loading the batch of phases, without per-patient lookups.
export const slotEpisodeFilter = `
  p.halal_datum IS NULL AND (pe.assigned_provider_id IS NULL OR pe.assigned_provider_id = ats.user_id)
  AND ${patientAvailableSql()}
  AND EXISTS (
    SELECT 1 FROM episode_work_phases wp WHERE wp.episode_id = pe.id
      AND wp.status = 'pending' AND wp.appointment_id IS NULL AND wp.visit_id IS NOT NULL
      AND wp.merged_into_episode_work_phase_id IS NULL
  )
  AND NOT EXISTS (
    SELECT 1 FROM appointments a LEFT JOIN available_time_slots t ON t.id = a.time_slot_id
    WHERE a.patient_id = pe.patient_id AND (a.episode_id IS NULL OR a.episode_id = pe.id)
      AND a.appointment_status IS NULL
      AND COALESCE(a.start_time, t.start_time) > CURRENT_TIMESTAMP - INTERVAL '1 day'
      AND NOT EXISTS (SELECT 1 FROM episode_visits v WHERE v.appointment_id = a.id)
  )`;

export type RankingPhase = EpisodeWorkPhaseRow & {
  visit_seq?: number | null;
  appointment_id?: string | null;
  visit_appointment_id?: string | null;
};

const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Budapest' });
const day = (t: string | Date) => date.format(new Date(t));
const days = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / 86400000;

// A phase of the wrong purpose, a missing prerequisite or an inconsistent link
// must never let a later visit jump the queue. An already booked earlier visit
// may anchor the next one. Use the actual visit order, not a phase code.
function nextCandidate(
  slot: Slot, slotDay: string, phases: RankingPhase[], byPhase: Map<string, WorklistItemBackend>,
): SlotCandidate | null {
  const pending = phases.filter(p => p.status === 'pending' || p.status === 'scheduled');
  if (pending.some(p => !p.visit_id || p.visit_seq == null)) return null;
  pending.sort((a, b) => a.visit_seq! - b.visit_seq!);
  let candidate: SlotCandidate | null = null;
  let previous: string | undefined;
  let gapToFixed = 0;
  let lastVisit: string | undefined;
  for (const phase of pending) {
    const item = phase.id && byPhase.get(phase.id);
    if (!item || !item.workPhaseId || !item.stepCode || !item.windowStart || !item.windowEnd) return null;
    const booked = item.bookedAppointmentStartTime;
    const gap = phase.visit_days_offset ?? 7;
    if (candidate) {
      // Preserve the gap to the next existing reservation, including any
      // intervening visits which have not yet been scheduled.
      if (lastVisit !== phase.visit_id) gapToFixed += gap;
      lastVisit = phase.visit_id!;
      if (!booked) continue;
      if (days(slotDay, day(booked)) < gapToFixed ||
          Date.parse(slot.startTime) + (slot.durationMinutes ?? candidate.durationMinutes ?? 30) * 60000 > Date.parse(booked)) return null;
      break;
    }
    if (booked) {
      if (!item.bookedAppointmentId || phase.visit_appointment_id !== item.bookedAppointmentId ||
          phase.appointment_id !== item.bookedAppointmentId || Date.parse(booked) >= Date.parse(slot.startTime)) return null;
      previous = day(booked);
      continue;
    }
    const state = deriveWorklistRowState(item.durationMinutes > 0 ? item : { ...item, durationMinutes: 1 }, {}, getWorklistItemKey(item));
    if (state.state !== 'READY' || phase.status !== 'pending' || phase.appointment_id || phase.visit_appointment_id ||
        phase.pool !== item.pool ||
        (slot.pool !== 'flexible' && slot.pool !== item.pool) ||
        (previous && days(previous, slotDay) < gap)) return null;
    // Unmerged groups require review in the editor before they are bookable.
    if (pending.some(p => p !== phase && p.visit_id === phase.visit_id)) return null;
    if (phase.requires_phase_ids?.some(id => {
      const required = phases.find(p => p.id === id);
      if (required?.status === 'completed' || required?.status === 'skipped' || required?.visit_id === phase.visit_id) return false;
      const at = byPhase.get(id)?.bookedAppointmentStartTime;
      return !at || Date.parse(at) >= Date.parse(slot.startTime);
    })) return null;
    const start = day(item.windowStart);
    const end = day(item.windowEnd);
    if (start > slotDay) return null;
    const url = buildWorklistUrl(item.patientId, item.episodeId, item.stepCode, item.pool, item.workPhaseId);
    candidate = {
      patientName: item.patientName || 'Névtelen beteg',
      patientId: item.patientId, episodeId: item.episodeId, workPhaseId: item.workPhaseId,
      stepLabel: item.mergedWorkPhaseParts?.map(p => p.label).join(' + ') || item.stepLabel || item.nextStep,
      durationMinutes: item.durationMinutes > 0 ? item.durationMinutes : null,
      windowStartDate: start, windowEndDate: end,
      overdueDays: Math.max(0, days(end, slotDay)), waitingDays: days(start, slotDay),
      worklistUrl: url + '&slotId=' + encodeURIComponent(slot.id),
    };
    lastVisit = phase.visit_id!;
  }
  return candidate;
}

/** One available slot, one best next action per episode. Deadlines are soft:
 * overdue patients move up the list. Duration never gates or breaks a tie. */
export function rankSlot(slot: Slot, items: WorklistItemBackend[], phases: Map<string, RankingPhase[]>): SlotRanking {
  const byPhase = new Map<string, WorklistItemBackend>();
  for (const item of items) if (item.workPhaseId) byPhase.set(item.workPhaseId, item);
  const slotDay = day(slot.startTime);
  const candidates: SlotCandidate[] = [];
  phases.forEach(group => {
    const candidate = nextCandidate(slot, slotDay, group, byPhase);
    if (candidate) candidates.push(candidate);
  });
  candidates.sort((a, b) => a.windowEndDate.localeCompare(b.windowEndDate)
    || b.waitingDays - a.waitingDays || a.patientName.localeCompare(b.patientName, 'hu')
    || a.workPhaseId.localeCompare(b.workPhaseId));
  return { slot, items: candidates };
}
