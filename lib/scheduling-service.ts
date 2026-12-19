/**
 * Single scheduling service: slot consumption, invariant checks, hold expiry, conversions.
 * Slot state precedence: blocked > booked > held/offered > free. Rebalance touches only free.
 */

import { PoolClient } from 'pg';
import { getDbPool } from './db';
import { budapestHour } from './datetime';
import { getMergedFilterFragment } from './schema-probe';
import { clinicianAvailableSql } from './queries/calendar-openings';

/** Slot state precedence (highest first). Rebalance only touches state='free'. */
export const SLOT_STATE_PRECEDENCE = ['blocked', 'booked', 'held', 'offered', 'free'] as const;
export type SlotState = (typeof SLOT_STATE_PRECEDENCE)[number];

/** States that prevent slot consumption (cannot book). */
export const SLOT_STATES_BLOCKING_BOOKING: SlotState[] = ['blocked', 'booked', 'held', 'offered'];

/** Only free slots can be retagged by rebalance. */
export const SLOT_STATE_REBALANCE_TARGET = 'free';

export function canConsumeSlot(state: string | null): boolean {
  return state === 'free' || !state;
}

export function isRebalanceEligible(state: string | null): boolean {
  return state === SLOT_STATE_REBALANCE_TARGET;
}

/**
 * Check if there is at least one free slot in the window for the given pool.
 * Treatment Flow permits a shorter slot. Use the actual slot bounds for conflicts.
 * When providerId is set, only that user's slots count (aligned with assigned-provider booking).
 */
export async function hasFreeSlotInWindow(
  pool: 'consult' | 'work' | 'control',
  windowStart: Date,
  windowEnd: Date,
  providerId?: string | null
): Promise<boolean> {
  const db = getDbPool();
  const r = await db.query(
    `SELECT 1 FROM available_time_slots ats
     WHERE ats.state = 'free' AND ats.status = 'available' AND ats.start_time > CURRENT_TIMESTAMP
       AND ats.start_time >= $1 AND ats.start_time <= $2
       AND (ats.slot_purpose = $3 OR ats.slot_purpose IS NULL OR ats.slot_purpose = 'flexible')
       AND ($4::uuid IS NULL OR ats.user_id = $4)
       AND ${clinicianAvailableSql()}
     LIMIT 1`,
    [windowStart.toISOString(), windowEnd.toISOString(), pool, providerId ?? null]
  );
  return (r.rowCount ?? 0) > 0;
}
import {
  computeNoShowRiskSync,
  getNoShowRiskCoeffs,
  getPatientNoShowsLast12m,
  type NoShowRiskCoeffs,
} from './no-show-risk';

export type CreatedVia = 'worklist' | 'patient_self' | 'admin_override' | 'surgeon_override' | 'migration' | 'google_import';

export interface OneHardNextCheckResult {
  allowed: boolean;
  existingAppointmentId?: string;
  reason?: string;
}

/**
 * Check one-hard-next: for episode in WIP, at most one future hard work appointment that is neither
 * precommit nor chain-reservation. Batch chain bookings set is_chain_reservation and do not count here.
 * Exception: requires_precommit steps allow up to 2 future work appointments (both must be precommit).
 */
export async function checkOneHardNext(
  episodeId: string | null,
  pool: 'work' | 'consult' | 'control',
  options?: { requiresPrecommit?: boolean; stepCode?: string; dbClient?: PoolClient }
): Promise<OneHardNextCheckResult> {
  if (!episodeId || pool !== 'work') {
    return { allowed: true };
  }

  const db = options?.dbClient ?? getDbPool();
  const futureWork = await db.query(
    `SELECT id, requires_precommit, is_chain_reservation FROM appointments
     WHERE episode_id = $1 AND pool = 'work'
     AND start_time > CURRENT_TIMESTAMP
     AND (appointment_status IS NULL OR appointment_status = 'completed')`,
    [episodeId]
  );

  type Row = { id: string; requires_precommit: boolean; is_chain_reservation: boolean };
  const regular = futureWork.rows.filter(
    (r: Row) => !r.requires_precommit && !r.is_chain_reservation
  );
  /** Futures that count toward the precommit cap (chain reservations are excluded like one-hard-next). */
  const futureWorkNonChain = futureWork.rows.filter((r: Row) => !r.is_chain_reservation);

  const addingPrecommit = options?.requiresPrecommit === true;

  if (addingPrecommit) {
    if (regular.length > 0) {
      return {
        allowed: false,
        existingAppointmentId: regular[0].id,
        reason: 'Episode has a non-precommit future work appointment; cannot add precommit (one-hard-next)',
      };
    }
    if (futureWorkNonChain.length >= 2) {
      return {
        allowed: false,
        existingAppointmentId: futureWorkNonChain[0]?.id,
        reason: 'Episode already has 2 future work appointments (precommit limit)',
      };
    }
    return { allowed: true };
  }

  if (regular.length > 0) {
    return {
      allowed: false,
      existingAppointmentId: regular[0].id,
      reason: 'Episode already has a future work appointment (one-hard-next invariant)',
    };
  }

  return { allowed: true };
}

export interface StepPrerequisiteCheckResult {
  allowed: boolean;
  /** The earliest still-pending, unbooked mandatory phase blocking the target. */
  blockingPhaseCode?: string;
  blockingLabel?: string;
}

/**
 * Step-ordering guard: a work phase may not be booked while an EARLIER phase in
 * the episode's materialised plan (`episode_work_phases`) is still `pending` and
 * has no active appointment. Ordering mirrors next-step-engine
 * (`COALESCE(seq, pathway_order_index), pathway_order_index`).
 *
 * The worklist always books the earliest pending step, so the normal flow never
 * trips this — it only catches OUT-OF-ORDER manual bookings (e.g. a try-in booked
 * before its impression). Returns `{ allowed: true }` when the target step is not
 * found in the plan (no plan / ad-hoc step) so it never blocks non-plan bookings.
 *
 * WP-4.1b: a cél fázist elsődlegesen a `targetWorkPhaseId` azonosítja —
 * duplikált `work_phase_code`-nál ("N alkalom ugyanabból a fázisból") a
 * code-alapú feloldás mindig az ELSŐ azonos kódú sort találná meg. A lefedettség
 * (van-e foglalás a korábbi fázisra) szintén work_phase_id-elsődleges; a
 * `step_code` csak a `work_phase_id IS NULL` legacy appointment-sorok fallbackje.
 */
export async function checkStepPrerequisites(
  client: PoolClient,
  episodeId: string,
  targetStepCode: string,
  targetWorkPhaseId?: string | null,
): Promise<StepPrerequisiteCheckResult> {
  // Fontos: csak a SQL-ben ténylegesen hivatkozott paramétereket kötjük —
  // extra bind paraméter node-pg alatt hibát dob ("could not determine data
  // type of parameter"), így a wp-ágon a $2 az id, nem a step_code.
  const targetCte = targetWorkPhaseId
    ? `SELECT COALESCE(seq, pathway_order_index) AS ord, pathway_order_index AS pidx
       FROM episode_work_phases
       WHERE episode_id = $1 AND id = $2
       LIMIT 1`
    : `SELECT COALESCE(seq, pathway_order_index) AS ord, pathway_order_index AS pidx
       FROM episode_work_phases
       WHERE episode_id = $1 AND work_phase_code = $2
       ORDER BY COALESCE(seq, pathway_order_index), pathway_order_index
       LIMIT 1`;
  const params: unknown[] = targetWorkPhaseId
    ? [episodeId, targetWorkPhaseId]
    : [episodeId, targetStepCode];
  // Az összevont tag pending marad. A közös időpontot csak a fő fázis hordozza.
  const mergedFilter = await getMergedFilterFragment(client, 'ewp');
  const r = await client.query(
    `WITH target AS (${targetCte})
     SELECT ewp.work_phase_code, ewp.custom_label
     FROM episode_work_phases ewp, target
     WHERE ewp.episode_id = $1
       AND ewp.status = 'pending'
       ${mergedFilter}
       AND (COALESCE(ewp.seq, ewp.pathway_order_index), ewp.pathway_order_index)
           < (target.ord, target.pidx)
       AND NOT EXISTS (
         SELECT 1 FROM appointments a
         WHERE a.episode_id = $1
           AND (a.work_phase_id = ewp.id
                OR (a.work_phase_id IS NULL AND a.step_code = ewp.work_phase_code))
           AND (a.appointment_status IS NULL OR a.appointment_status = 'completed')
       )
     ORDER BY COALESCE(ewp.seq, ewp.pathway_order_index), ewp.pathway_order_index
     LIMIT 1`,
    params,
  );
  if ((r.rowCount ?? 0) > 0) {
    return {
      allowed: false,
      blockingPhaseCode: r.rows[0].work_phase_code,
      blockingLabel: r.rows[0].custom_label ?? r.rows[0].work_phase_code,
    };
  }
  return { allowed: true };
}

/**
 * A no-show-risk számítás DB-t érintő bemenetei, előre lekérve.
 *
 * WP-0.8 (audit #11): a `convert-slot-intent` korábban nyitott tranzakcióból
 * hívta a `getAppointmentRiskSettings`-et, ami a globális poolból kért újabb
 * kapcsolatokat — DB_POOL_MAX=5 mellett a párhuzamos konverziók kiéheztették a
 * poolt. A DB-olvasások (beteg no-show számláló + config együtthatók) csak a
 * `patientId`-től függenek, ezért kiemelhetők a tranzakció elé; a slot-függő
 * rész (lead time, kezdő óra) pure számítás.
 */
export interface AppointmentRiskPrefetch {
  patientNoShowsLast12m: number;
  coeffs: NoShowRiskCoeffs;
}

export async function prefetchAppointmentRiskInputs(
  patientId: string
): Promise<AppointmentRiskPrefetch> {
  const [patientNoShowsLast12m, coeffs] = await Promise.all([
    getPatientNoShowsLast12m(patientId),
    getNoShowRiskCoeffs(),
  ]);
  return { patientNoShowsLast12m, coeffs };
}

/** Pure rész: a slot-kezdéstől függő kockázat/hold számítás, DB nélkül. */
export function computeAppointmentRiskSettings(
  prefetch: AppointmentRiskPrefetch,
  patientId: string,
  timeSlotStart: Date
): { noShowRisk: number; requiresConfirmation: boolean; holdExpiresAt: Date } {
  const leadTimeDays = Math.ceil((timeSlotStart.getTime() - Date.now()) / (24 * 60 * 60 * 1000));
  // Budapest-local hour (DST-correct), not server-local — the early-morning
  // no-show risk bump (07–09h) is defined in clinic time.
  const appointmentStartHour = budapestHour(timeSlotStart);

  const result = computeNoShowRiskSync(
    {
      patientId,
      leadTimeDays,
      appointmentStartHour,
      patientNoShowsLast12m: prefetch.patientNoShowsLast12m,
    },
    prefetch.coeffs
  );

  const holdExpiresAt = new Date();
  holdExpiresAt.setHours(holdExpiresAt.getHours() + result.holdHours);

  return {
    noShowRisk: result.risk,
    requiresConfirmation: result.requiresConfirmation,
    holdExpiresAt,
  };
}

/**
 * Compute no-show risk and hold/confirmation settings for a new appointment.
 */
export async function getAppointmentRiskSettings(
  patientId: string,
  timeSlotStart: Date,
  createdBy: string
): Promise<{ noShowRisk: number; requiresConfirmation: boolean; holdExpiresAt: Date }> {
  const prefetch = await prefetchAppointmentRiskInputs(patientId);
  return computeAppointmentRiskSettings(prefetch, patientId, timeSlotStart);
}
