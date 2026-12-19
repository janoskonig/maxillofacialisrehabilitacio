import { matchesOpening, conflictsWithVisit, type ExpectedSlot } from '@/lib/flow-booking-checks';
import { Pool, PoolClient } from 'pg';
import { sendAppointmentBookingNotification, sendAppointmentBookingNotificationToPatient, sendAppointmentBookingNotificationToAdmins } from '@/lib/email';
import { generateIcsFile } from '@/lib/calendar';
import { createGoogleCalendarEvent, deleteGoogleCalendarEvent } from '@/lib/google-calendar';
import { sendPushNotification } from '@/lib/push-notifications';
import { format } from 'date-fns';
import { hu } from 'date-fns/locale';
import { checkOneHardNext, checkStepPrerequisites, getAppointmentRiskSettings } from '@/lib/scheduling-service';
import { getSchedulingFeatureFlag } from '@/lib/scheduling-feature-flags';
import { emitSchedulingEvent } from '@/lib/scheduling-events';
import { logger } from '@/lib/logger';
import { normalizePathwayWorkPhaseArray } from '@/lib/pathway-work-phases-for-episode';
import { translateUniqueViolation } from '@/lib/appointment-constraint-errors';
import { probeAppointmentsWorkPhaseIdColumn } from '@/lib/active-appointment';
import { probeColumnExists } from '@/lib/schema-probe';
import { adoptAppointmentForPhaseVisit } from '@/lib/visit-appointment-sync';
import { nextAttemptNumber, probeAttemptColumns } from '@/lib/appointment-attempts';
import { lockPatientKeyShare } from '@/lib/patient-lock-token';
import { activeObstacleReason } from '@/lib/episode-obstacles-server';
import {
  linkRecallTaskToAppointment,
  validateRecallTaskForBooking,
} from '@/lib/recall-task-lifecycle';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface CreateAppointmentParams {
  patientId: string;
  timeSlotId: string;
  episodeId: string | null;
  appointmentType: string | null;
  pool: 'consult' | 'work' | 'control';
  cim?: string | null;
  teremszam?: string | null;
  overrideReason?: string;
  stepCode?: string | null;
  createdVia: string;
  slotIntentId?: string | null;
  stepSeq?: number | null;
  requiresPrecommit: boolean;
  /**
   * Canonical work-phase identity (since migration 025).
   * When supplied, the booking is anchored to this `episode_work_phases.id`
   * and the partial unique index `idx_appointments_unique_work_phase_active`
   * enforces "one active appointment per work phase". `stepCode` / `stepSeq`
   * are still written as legacy denormalized columns for backward compat.
   */
  workPhaseId?: string | null;
  /** Planner snapshot. null means no pending appointment, omitted keeps legacy rebooking. */
  expectedAppointmentId?: string | null;
  /** Staff API bookings recheck eligibility even without a planner snapshot. */
  requireActivePatient?: boolean;
  expectedSlot?: ExpectedSlot;
  expectedVisitId?: string;
  /** Canonical recall task linked atomically to this control appointment. */
  recallTaskId?: string | null;
}

export interface CreateAppointmentAuth {
  email: string;
  userId: string;
  role: string;
}

export interface CreatedAppointment {
  id: string;
  patientId: string;
  episodeId: string | null;
  timeSlotId: string;
  createdBy: string;
  dentistEmail: string;
  createdAt: string;
  appointmentType: string | null;
  pool: string;
  durationMinutes: number;
}

export interface CreateAppointmentResult {
  appointment: CreatedAppointment;
  timeSlot: Record<string, unknown>;
  updatedTimeSlot: Record<string, unknown>;
  usedOverride: boolean;
  durationMinutes: number;
}

interface ValidationError {
  error: string;
  code?: string;
  overrideHint?: string;
  hint?: string;
  status: number;
}

type TransactionOutcome =
  | { ok: true; result: CreateAppointmentResult }
  | { ok: false; validationError: ValidationError };

const DEFAULT_CIM = '1088 Budapest, Szentkirályi utca 47';

// ---------------------------------------------------------------------------
// createAppointment – transactional core
// ---------------------------------------------------------------------------

export async function createAppointment(
  db: Pool,
  params: CreateAppointmentParams,
  auth: CreateAppointmentAuth,
): Promise<TransactionOutcome> {
  const {
    patientId,
    timeSlotId,
    episodeId,
    appointmentType,
    pool: poolValue,
    cim,
    teremszam,
    overrideReason,
    stepCode,
    createdVia,
    slotIntentId: slotIntentIdRaw,
    stepSeq: stepSeqRaw,
    requiresPrecommit: bodyRequiresPrecommit,
    workPhaseId: workPhaseIdRaw,
    expectedAppointmentId,
    recallTaskId: recallTaskIdRaw,
  } = params;

  let usedOverride = false;
  let effectivePool: 'consult' | 'work' | 'control' = poolValue;

  // Pre-fetch risk settings with a rough start estimate
  let noShowRisk = 0;
  let requiresConfirmation = false;
  let holdExpiresAt: Date | null = null;
  const now = new Date();
  const roughStart = new Date(now.getTime() + 24 * 60 * 60 * 1000);
  try {
    const riskSettings = await getAppointmentRiskSettings(patientId, roughStart, auth.email);
    noShowRisk = riskSettings.noShowRisk;
    requiresConfirmation = riskSettings.requiresConfirmation;
    holdExpiresAt = riskSettings.holdExpiresAt;
  } catch {
    holdExpiresAt = new Date();
    holdExpiresAt.setHours(holdExpiresAt.getHours() + 48);
  }

  let requiresPrecommit = bodyRequiresPrecommit;

  const client: PoolClient = await db.connect();
  await client.query('BEGIN');
  let committed = false;

  try {
    // 0) Zár-sorrend kánon: a `patients` sort MINDIG előbb zároljuk, mint az epizódot.
    //
    //    Enélkül holtpont-pár áll fenn: ez az út epizódot zárolt először, majd az
    //    `appointments` INSERT FK-ellenőrzése `FOR KEY SHARE`-t vesz a beteg során —
    //    a `lib/patient-episode-create.ts` viszont fordítva (patients → epizód).
    //    A `FOR KEY SHARE` pontosan az a zár, amit az FK úgyis felvesz, tehát ez
    //    sorrendet állít anélkül, hogy bármilyen új blokkolást vezetne be.
    const plannerBooking = expectedAppointmentId !== undefined;
    if (plannerBooking || params.requireActivePatient) {
      // A KEY SHARE nem védené a halal_datum mezőt a tranzakció végéig.
      const patient = await client.query(
        params.expectedSlot ? 'SELECT halal_datum FROM patients WHERE id = $1 FOR NO KEY UPDATE'
          : 'SELECT halal_datum FROM patients WHERE id = $1 FOR SHARE', [patientId]);
      if (!patient.rows.length) {
        await client.query('ROLLBACK');
        return { ok: false, validationError: { error: 'Beteg nem található.', code: 'PATIENT_NOT_FOUND', status: 404 } };
      }
      if (patient.rows[0].halal_datum != null) {
        await client.query('ROLLBACK');
        return { ok: false, validationError: { error: 'Elhunyt betegnek nem foglalható időpont.', code: 'PATIENT_DECEASED', status: 409 } };
      }
    } else {
      await lockPatientKeyShare(client, patientId);
    }

    const effectiveRecallTaskId =
      typeof recallTaskIdRaw === 'string' && recallTaskIdRaw.length > 0 ? recallTaskIdRaw : null;
    if (effectiveRecallTaskId) {
      if (poolValue !== 'control' || appointmentType !== 'recall') {
        await client.query('ROLLBACK');
        return {
          ok: false,
          validationError: {
            error: 'Recall-feladathoz csak recall típusú, control pool időpont foglalható.',
            code: 'RECALL_BOOKING_TYPE_MISMATCH',
            status: 400,
          },
        };
      }
      const recallCheck = await validateRecallTaskForBooking(client, {
        taskId: effectiveRecallTaskId,
        patientId,
        episodeId,
      });
      if (!recallCheck.ok) {
        await client.query('ROLLBACK');
        return {
          ok: false,
          validationError: {
            error: recallCheck.error ?? 'A recall-feladat nem foglalható.',
            code: recallCheck.code,
            status: recallCheck.status ?? 409,
          },
        };
      }
    }

    // 1) Lock episode (consistent lock order) and enforce one-hard-next + care_pathway check
    const checkEpisode = plannerBooking || !!(episodeId && params.expectedSlot);
    const episodeLock = checkEpisode || (episodeId && poolValue === 'work')
      ? await client.query(
          `SELECT id, care_pathway_id, assigned_provider_id, patient_id, status FROM patient_episodes WHERE id = $1 FOR UPDATE`,
          [episodeId],
        )
      : null;
    if (episodeLock && (!episodeLock.rows.length || (checkEpisode && episodeLock.rows[0].patient_id !== patientId))) {
      await client.query('ROLLBACK');
      return { ok: false, validationError: { error: 'Epizód nem található', code: 'EPISODE_NOT_FOUND', status: 404 } };
    }
    if (checkEpisode && episodeLock?.rows[0].status !== 'open') {
      await client.query('ROLLBACK');
      return { ok: false, validationError: { error: 'Csak aktív kezeléshez foglalható időpont.', code: 'EPISODE_NOT_OPEN', status: 409 } };
    }

    if (episodeLock && episodeId && poolValue === 'work') {
      const obstacleReason = await activeObstacleReason(client, episodeId);
      if (obstacleReason) {
        await client.query('ROLLBACK');
        return { ok: false, validationError: { error: obstacleReason, code: 'EPISODE_BLOCKED', status: 409 } };
      }

      let hasAnyPathway = !!episodeLock.rows[0].care_pathway_id;
      if (!hasAnyPathway) {
        try {
          const epPwCheck = await client.query(
            `SELECT 1 FROM episode_pathways WHERE episode_id = $1 LIMIT 1`,
            [episodeId],
          );
          hasAnyPathway = epPwCheck.rows.length > 0;
        } catch { /* episode_pathways table might not exist */ }
      }
      // Flow validates the explicitly selected work slot even when no pathway
      // template exists. Keep the consultation fallback for older clients.
      const plannedWork = hasAnyPathway || !!params.expectedSlot;
      if (!plannedWork) effectivePool = 'consult';

      if (plannedWork) {
        // Keep materialized flags in sync before one-hard-next checks.
        // Without this, old rows can retain stale `is_future=true` and trigger
        // idx_appointments_one_hard_next (non-chain rows) even though start_time is already past.
        await client.query(
          `UPDATE appointments
              SET is_future = (start_time IS NOT NULL AND start_time > CURRENT_TIMESTAMP),
                  is_active_status = (appointment_status IS NULL OR appointment_status = 'completed')
            WHERE episode_id = $1`,
          [episodeId],
        );

        // Derive requiresPrecommit from pathway step definition
        let allPathwayPhases: Array<{ work_phase_code: string; requires_precommit?: boolean }> = [];
        try {
          const multiPwResult = await client.query(
            `SELECT cp.work_phases_json, cp.steps_json FROM episode_pathways ep
             JOIN care_pathways cp ON ep.care_pathway_id = cp.id
             WHERE ep.episode_id = $1`,
            [episodeId],
          );
          for (const row of multiPwResult.rows) {
            const chunk =
              normalizePathwayWorkPhaseArray(row.work_phases_json) ??
              normalizePathwayWorkPhaseArray(row.steps_json);
            if (chunk) allPathwayPhases.push(...chunk);
          }
        } catch {
          if (episodeLock.rows[0].care_pathway_id) {
            const pathwayResult = await client.query(
              `SELECT cp.work_phases_json, cp.steps_json FROM care_pathways cp WHERE cp.id = $1`,
              [episodeLock.rows[0].care_pathway_id],
            );
            const pr = pathwayResult.rows[0];
            allPathwayPhases =
              normalizePathwayWorkPhaseArray(pr?.work_phases_json) ??
              normalizePathwayWorkPhaseArray(pr?.steps_json) ??
              [];
          }
        }
        const matchedStep =
          typeof stepCode === 'string' ? allPathwayPhases.find((s) => s.work_phase_code === stepCode) : null;
        const pathwayStepRequiresPrecommit = matchedStep?.requires_precommit === true;
        requiresPrecommit = pathwayStepRequiresPrecommit || bodyRequiresPrecommit;

        const assignedProviderId = episodeLock.rows[0].assigned_provider_id;
        if (assignedProviderId && auth.role !== 'admin') {
          if (auth.userId !== assignedProviderId) {
            await client.query('ROLLBACK');
            return {
              ok: false,
              validationError: {
                error: 'Csak a hozzárendelt felelős orvos (vagy admin) foglalhat work pool időpontot ehhez az epizódhoz.',
                code: 'ASSIGNED_PROVIDER_ONLY',
                status: 403,
              },
            };
          }
        }

        // The one-hard-next invariant is now feature-flagged. When
        // `enforce_one_hard_next` is OFF (default), the app-level check is
        // skipped entirely — bookings proceed regardless of existing future
        // work appointments. The DB-level partial unique index has been
        // dropped in migration 028 so it cannot resurrect the rule.
        const enforceOneHardNext = await getSchedulingFeatureFlag('enforce_one_hard_next');
        if (enforceOneHardNext) {
          const oneHardNext = await checkOneHardNext(episodeId, 'work', {
            requiresPrecommit: requiresPrecommit === true,
            stepCode: typeof stepCode === 'string' ? stepCode : undefined,
            dbClient: client,
          });
          if (!oneHardNext.allowed) {
            const strictOneHardNext = await getSchedulingFeatureFlag('strict_one_hard_next');
            const mayOverride =
              !strictOneHardNext &&
              (auth.role === 'admin' || auth.role === 'beutalo_orvos' || auth.role === 'fogpótlástanász') &&
              overrideReason &&
              typeof overrideReason === 'string' &&
              overrideReason.trim().length >= 10;
            if (mayOverride) {
              await client.query(
                `INSERT INTO scheduling_override_audit (episode_id, user_id, override_reason) VALUES ($1, $2, $3)`,
                [episodeId, auth.userId, overrideReason!.trim()],
              );
              usedOverride = true;
            } else {
              await client.query('ROLLBACK');
              return {
                ok: false,
                validationError: {
                  error: oneHardNext.reason ?? 'Episode already has a future work appointment (one-hard-next)',
                  code: 'ONE_HARD_NEXT_VIOLATION',
                  overrideHint:
                    "Egyszerre minden szükséges lépést az „Összes szükséges időpont lefoglalása” gombbal foglalhatod. Egyébként: overrideReason (min. 10 karakter) admin/beutaló orvos/fogpótlástanász.",
                  status: 409,
                },
              };
            }
          } else if (requiresPrecommit === true && episodeId) {
            await client.query(
              `INSERT INTO scheduling_override_audit (episode_id, user_id, override_reason) VALUES ($1, $2, $3)`,
              [episodeId, auth.userId, `precommit: ${typeof stepCode === 'string' ? stepCode : 'unknown'}`],
            );
          }
        }

        // Step-ordering guard: don't schedule a work phase while an EARLIER
        // mandatory phase is still pending & unbooked. Normal worklist flow books
        // the earliest pending step, so this only catches out-of-order manual
        // bookings. Overridable (with audit) by staff giving a ≥10-char reason.
        if (typeof stepCode === 'string' && stepCode.length > 0) {
          // WP-4.1b: a cél fázist work_phase_id szerint adjuk át, ha a kliens
          // küldte — duplikált work_phase_code-nál a code-alapú célfeloldás az
          // első azonos kódú sorra mutatna.
          const prereq = await checkStepPrerequisites(
            client,
            episodeId,
            stepCode,
            typeof workPhaseIdRaw === 'string' && workPhaseIdRaw.length > 0 ? workPhaseIdRaw : null,
          );
          if (!prereq.allowed) {
            const mayOverrideOrder =
              (auth.role === 'admin' || auth.role === 'beutalo_orvos' || auth.role === 'fogpótlástanász') &&
              typeof overrideReason === 'string' &&
              overrideReason.trim().length >= 10;
            if (mayOverrideOrder) {
              await client.query(
                `INSERT INTO scheduling_override_audit (episode_id, user_id, override_reason) VALUES ($1, $2, $3)`,
                [episodeId, auth.userId, `step-order: ${stepCode} before ${prereq.blockingPhaseCode}; ${overrideReason!.trim()}`],
              );
            } else {
              await client.query('ROLLBACK');
              return {
                ok: false,
                validationError: {
                  error: `Korábbi kezelési lépés (${prereq.blockingLabel}) még nincs lefoglalva vagy elvégezve — ezt a lépést előbb nem lehet ütemezni.`,
                  code: 'STEP_PREREQUISITE_NOT_MET',
                  overrideHint:
                    'Foglald előbb a korábbi lépést a munkalistából, vagy adj override indoklást (min. 10 karakter, admin/beutaló orvos/fogpótlástanász).',
                  status: 409,
                },
              };
            }
          }
        }
      }
    }

    // 2) Lock time slot and verify free
    const timeSlotResult = await client.query(
      `SELECT ats.*, u.email as dentist_email, u.id as dentist_user_id
       FROM available_time_slots ats
       JOIN users u ON ats.user_id = u.id
       WHERE ats.id = $1
       FOR UPDATE`,
      [timeSlotId],
    );

    if (timeSlotResult.rows.length === 0) {
      await client.query('ROLLBACK');
      return { ok: false, validationError: { error: 'Időpont nem található', code: 'SLOT_NOT_FOUND', status: 404 } };
    }

    const timeSlot = timeSlotResult.rows[0];
    if (params.expectedSlot && (!matchesOpening(params.expectedSlot, timeSlot) ||
        timeSlot.status !== 'available' ||
        (timeSlot.slot_purpose && timeSlot.slot_purpose !== 'flexible' && timeSlot.slot_purpose !== poolValue))) {
      await client.query('ROLLBACK');
      return { ok: false, validationError: { error: 'Az idősáv megváltozott. Frissítsd az időpontokat.', code: 'SLOT_CHANGED', status: 409 } };
    }
    const slotState = timeSlot.state ?? (timeSlot.status === 'available' ? 'free' : 'booked');
    if (slotState !== 'free') {
      await client.query('ROLLBACK');
      return { ok: false, validationError: { error: 'Ez az időpont már le van foglalva', code: 'SLOT_ALREADY_BOOKED', status: 400 } };
    }

    if (effectiveRecallTaskId) {
      const slotPurpose = timeSlot.slot_purpose ?? 'flexible';
      if (slotPurpose !== 'control' && slotPurpose !== 'flexible') {
        await client.query('ROLLBACK');
        return {
          ok: false,
          validationError: {
            error: 'Recall csak kontroll vagy rugalmas célú szabad időpontba foglalható.',
            code: 'RECALL_SLOT_PURPOSE_MISMATCH',
            status: 409,
          },
        };
      }
    }

    if (episodeId) {
      const epRow = await client.query(
        'SELECT assigned_provider_id FROM patient_episodes WHERE id = $1',
        [episodeId],
      );
      const assignedProviderId = epRow.rows[0]?.assigned_provider_id;
      if (assignedProviderId && timeSlot.user_id !== assignedProviderId) {
        await client.query('ROLLBACK');
        return {
          ok: false,
          validationError: { error: 'Csak a kijelölt orvoshoz adható időpont.', code: 'PROVIDER_MISMATCH', status: 403 },
        };
      }
    }

    const startTime = new Date(timeSlot.start_time);
    if (startTime <= now) {
      await client.query('ROLLBACK');
      return { ok: false, validationError: { error: 'Csak jövőbeli időpontot lehet lefoglalni', code: 'SLOT_IN_PAST', status: 400 } };
    }

    // Refine risk settings with actual start time
    try {
      const riskSettings = await getAppointmentRiskSettings(patientId, startTime, auth.email);
      noShowRisk = riskSettings.noShowRisk;
      requiresConfirmation = riskSettings.requiresConfirmation;
      holdExpiresAt = riskSettings.holdExpiresAt;
    } catch {
      // keep defaults from pre-fetch
    }

    const reqPrecommit = requiresPrecommit === true || usedOverride;

    const effectiveIntentId = typeof slotIntentIdRaw === 'string' ? slotIntentIdRaw : null;
    const effectiveStepCode = typeof stepCode === 'string' ? stepCode : null;
    const effectiveStepSeq = typeof stepSeqRaw === 'number' ? stepSeqRaw : null;
    const effectiveWorkPhaseId = typeof workPhaseIdRaw === 'string' && workPhaseIdRaw.length > 0
      ? workPhaseIdRaw
      : null;

    // Probe once per process: if work_phase_id column exists (post migration 025),
    // we include it in the INSERT. On older DBs the column is missing and we fall
    // back to the legacy step_code/step_seq path automatically.
    const hasWorkPhaseIdColumn = await probeAppointmentsWorkPhaseIdColumn(db);
    let durationMinutes = params.expectedSlot?.durationMinutes ?? 30;
    if (params.expectedVisitId) {
      // The same work-phase ID can move to a different visit during editing.
      const current = await client.query(
        `SELECT p.id FROM episode_work_phases p JOIN episode_visits v ON v.id = p.visit_id
          WHERE p.id = $1 AND p.episode_id = $2 AND v.episode_id = $2 AND v.id = $3
            AND p.status = 'pending' AND p.appointment_id IS NULL AND v.appointment_id IS NULL
            AND p.merged_into_episode_work_phase_id IS NULL AND p.pool = $4
            AND NOT EXISTS (SELECT 1 FROM episode_work_phases sibling WHERE sibling.visit_id = p.visit_id
              AND sibling.id <> p.id AND sibling.status IN ('pending', 'scheduled')
              AND sibling.merged_into_episode_work_phase_id IS NULL)
          FOR UPDATE OF p, v`, [effectiveWorkPhaseId, episodeId, params.expectedVisitId, poolValue]);
      if (!current.rows.length) {
        await client.query('ROLLBACK');
        return { ok: false, validationError: { error: 'A kezelési alkalom megváltozott. Töltsd újra a tervet.', code: 'VISIT_CHANGED', status: 409 } };
      }
    }
    if (effectiveWorkPhaseId && hasWorkPhaseIdColumn && episodeId) {
      // A zárolt idősáv hossza az elsődleges. Ha nincs megadva, ugyanaz a
      // vizitblokk számít, mint a munkalistán (durationMinutesForEpisodeStep).
      const slotMinutes = Number(timeSlot.duration_minutes);
      const needVisit = !(slotMinutes > 0) && await probeColumnExists(client, 'episode_work_phases', 'visit_id');
      const ewpCheck = await client.query(
        `SELECT ewp.episode_id, ewp.work_phase_code, ewp.duration_minutes
                ${needVisit ? `, v.planned_duration_minutes AS visit_planned_minutes,
                  (SELECT SUM(x.duration_minutes) FROM episode_work_phases x
                   WHERE x.visit_id = ewp.visit_id AND x.status IN ('pending', 'scheduled')) AS visit_block_minutes` : ''}
         FROM episode_work_phases ewp
         ${needVisit ? 'LEFT JOIN episode_visits v ON v.id = ewp.visit_id' : ''}
         WHERE ewp.id = $1`,
        [effectiveWorkPhaseId],
      );
      if (ewpCheck.rows.length === 0) {
        await client.query('ROLLBACK');
        return {
          ok: false,
          validationError: { error: 'Munkafázis nem található (workPhaseId)', code: 'WORK_PHASE_NOT_FOUND', status: 404 },
        };
      }
      if (ewpCheck.rows[0].episode_id !== episodeId) {
        await client.query('ROLLBACK');
        return {
          ok: false,
          validationError: {
            error: 'Munkafázis episodeId nem egyezik az appointment episodeId-jával',
            code: 'WORK_PHASE_EPISODE_MISMATCH',
            status: 400,
          },
        };
      }
      if (effectiveStepCode != null && ewpCheck.rows[0].work_phase_code !== effectiveStepCode) {
        await client.query('ROLLBACK');
        return {
          ok: false,
          validationError: {
            error: 'Munkafázis work_phase_code nem egyezik az appointment step_code-jával',
            code: 'WORK_PHASE_STEP_CODE_MISMATCH',
            status: 400,
          },
        };
      }
      const phase = ewpCheck.rows[0];
      // SUM(integer) is bigint and may be returned as a string by pg.
      durationMinutes = [slotMinutes, phase.visit_planned_minutes, phase.visit_block_minutes, phase.duration_minutes]
        .map(Number).find((minutes) => minutes > 0) ?? durationMinutes;
    }
    if (params.expectedSlot && await conflictsWithVisit(client, patientId, params.expectedSlot, durationMinutes)) {
      await client.query('ROLLBACK');
      return { ok: false, validationError: { error: 'Az orvosnak vagy a betegnek ütköző időpontja van.', code: 'SLOT_CONFLICT', status: 409 } };
    }
    const endTime = new Date(startTime.getTime() + durationMinutes * 60 * 1000);

    // Validate intent belongs to this episode if provided
    if (effectiveIntentId && episodeId) {
      const intentCheck = await client.query(
        `SELECT episode_id FROM slot_intents WHERE id = $1 AND state = 'open'`,
        [effectiveIntentId],
      );
      if (intentCheck.rows.length === 0) {
        await client.query('ROLLBACK');
        return { ok: false, validationError: { error: 'Intent nem található vagy már nem open', code: 'INTENT_NOT_OPEN', status: 400 } };
      }
      if (intentCheck.rows[0].episode_id !== episodeId) {
        await client.query('ROLLBACK');
        return {
          ok: false,
          validationError: { error: 'Intent episode_id nem egyezik az appointment episode_id-jával', code: 'INTENT_EPISODE_MISMATCH', status: 400 },
        };
      }
    }

    // Cancel any existing pending appointment for the same step (rebook scenario).
    // The idx_appointments_unique_pending_step index allows at most one pending
    // appointment per (episode_id, step_code, step_seq). When the user picks a
    // new slot for the same step, we cancel the old one and free its slot.
    //
    // WP-4.1b: az azonosítás work_phase_id-elsődleges — duplikált
    // work_phase_code-nál ("N alkalom ugyanabból a fázisból") a testvér-fázis
    // pending foglalását nem mondhatjuk le. A (step_code, step_seq) pár csak a
    // legacy, work_phase_id IS NULL sorok fallbackje (work-phase-delete minta).
    let previousStartTime: Date | null = null;
    const rebookMatchConds: string[] = [];
    const rebookParams: unknown[] = [episodeId, timeSlotId, patientId];
    if (effectiveWorkPhaseId && hasWorkPhaseIdColumn) {
      rebookParams.push(effectiveWorkPhaseId);
      rebookMatchConds.push(`work_phase_id = $${rebookParams.length}`);
    }
    if (effectiveStepCode != null && effectiveStepSeq != null) {
      rebookParams.push(effectiveStepCode, effectiveStepSeq);
      const legacyGuard = effectiveWorkPhaseId && hasWorkPhaseIdColumn ? 'work_phase_id IS NULL AND ' : '';
      rebookMatchConds.push(
        `(${legacyGuard}step_code = $${rebookParams.length - 1} AND step_seq = $${rebookParams.length})`
      );
    }
    if (expectedAppointmentId !== undefined && (!episodeId || rebookMatchConds.length === 0)) {
      await client.query('ROLLBACK');
      return {
        ok: false,
        validationError: { error: 'A korábbi foglalás nem ellenőrizhető.', code: 'APPOINTMENT_CHECK_UNAVAILABLE', status: 409 },
      };
    }
    if (episodeId && rebookMatchConds.length > 0) {
      const existing = await client.query(
        `SELECT id, time_slot_id, approval_status FROM appointments
          WHERE episode_id = $1
            AND patient_id = $3
            AND (${rebookMatchConds.join(' OR ')})
            AND appointment_status IS NULL
            AND time_slot_id != $2
          FOR UPDATE`,
        rebookParams,
      );
      // Check the locked rows before releasing anything. A second operator
      // may have booked, moved or cancelled this phase since the preview.
      if (expectedAppointmentId !== undefined && (
        expectedAppointmentId === null
          ? existing.rows.length !== 0
          : existing.rows.length !== 1 || existing.rows[0].id !== expectedAppointmentId
      )) {
        await client.query('ROLLBACK');
        return {
          ok: false,
          validationError: {
            error: 'A foglalás időközben megváltozott. Ellenőrizd az aktuális tervet.',
            code: 'APPOINTMENT_CHANGED',
            status: 409,
          },
        };
      }
      for (const row of existing.rows) {
        await client.query(
          `UPDATE appointments SET appointment_status = 'cancelled_by_doctor' WHERE id = $1`,
          [row.id],
        );
        const released = await client.query<{ start_time: Date }>(
          `UPDATE available_time_slots SET status = 'available', state = 'free' WHERE id = $1
           RETURNING start_time`,
          [row.time_slot_id],
        );
        // Csak egyértelmű, már elfogadott foglalást kössünk az új időponthoz.
        // A felszabadított sáv ideje helyben szerkesztett foglalásnál is pontos.
        const oldStart = released.rows[0]?.start_time;
        const wasBooked = row.approval_status === null || row.approval_status === 'approved';
        if (existing.rows.length === 1 && wasBooked && oldStart && oldStart.getTime() !== startTime.getTime()) {
          previousStartTime = oldStart;
        }
        logger.info('[createAppointment] Cancelled existing pending appointment for step rebook', {
          cancelledId: row.id, freedSlot: row.time_slot_id,
          episodeId, stepCode: effectiveStepCode, stepSeq: effectiveStepSeq,
        });
      }
    }

    // Migration 029: compute the next attempt_number for this work phase so
    // that retry bookings after an `'unsuccessful'` attempt get
    // `attempt_number = N + 1`. Pure rebooks (cancel pending → new pending)
    // do NOT increment — see lib/appointment-attempts.ts for the counting rule.
    // WP-4.1b: work_phase_id-elsődleges számolás (fallback step_code a legacy
    // sorokra), hogy duplikált work_phase_code-nál a testvér-fázis próbái ne
    // számítsanak bele.
    const hasAttemptColumns = await probeAttemptColumns(client);
    const computedAttemptNumber = hasAttemptColumns
      ? await nextAttemptNumber(
          client,
          episodeId,
          effectiveStepCode,
          hasWorkPhaseIdColumn ? effectiveWorkPhaseId : null
        )
      : 1;

    // Build INSERT dynamically so the new work_phase_id column only participates
    // on databases that have run migration 025. Order: existing 18 params first,
    // then optional work_phase_id as $19, then optional attempt_number as $20.
    const baseColumns = [
      'patient_id', 'episode_id', 'time_slot_id', 'created_by', 'dentist_email', 'appointment_type',
      'pool', 'duration_minutes', 'no_show_risk', 'requires_confirmation', 'hold_expires_at', 'created_via',
      'requires_precommit', 'start_time', 'end_time', 'slot_intent_id', 'step_code', 'step_seq',
    ];
    const baseValues: Array<string | number | boolean | Date | null> = [
      patientId, episodeId || null, timeSlotId, auth.email, timeSlot.dentist_email, appointmentType || null,
      effectivePool, durationMinutes, noShowRisk, requiresConfirmation, holdExpiresAt,
      usedOverride ? (auth.role === 'admin' ? 'admin_override' : 'surgeon_override') : createdVia,
      reqPrecommit, startTime, endTime, effectiveIntentId, effectiveStepCode, effectiveStepSeq,
    ];
    const includeWorkPhaseId = hasWorkPhaseIdColumn;
    if (includeWorkPhaseId) {
      baseColumns.push('work_phase_id');
      baseValues.push(effectiveWorkPhaseId);
    }
    if (hasAttemptColumns) {
      baseColumns.push('attempt_number');
      baseValues.push(computedAttemptNumber);
    }
    // Az UPSERT a korábban lemondott sor idejét új foglalásnál NULL-ra állítja.
    baseColumns.push('previous_start_time');
    baseValues.push(previousStartTime);
    const placeholders = baseValues.map((_, i) => `$${i + 1}`).join(', ');
    const updateAssignments = baseColumns
      .filter((col) => col !== 'time_slot_id') // conflict key — never re-assign
      .map((col) => `${col} = EXCLUDED.${col}`)
      .join(',\n         ');

    // When reviving a cancelled row, also clear any lingering attempt_failed_*
    // fields (defensive: a row could in theory have been marked unsuccessful
    // before being cancelled). Skipped on legacy DBs without migration 029.
    const attemptFieldsResetClause = hasAttemptColumns
      ? `,
         attempt_failed_reason = NULL,
         attempt_failed_at = NULL,
         attempt_failed_by = NULL`
      : '';

    const appointmentResult = await client.query(
      `INSERT INTO appointments (${baseColumns.join(', ')})
       VALUES (${placeholders})
       ON CONFLICT (time_slot_id)
       DO UPDATE SET
         ${updateAssignments},
         appointment_status = NULL,
         completion_notes = NULL,
         google_calendar_event_id = NULL,
         approved_at = NULL,
         approval_status = NULL,
         approval_token = NULL,
         alternative_time_slot_ids = NULL,
         current_alternative_index = NULL,
         is_late = false${attemptFieldsResetClause}
       WHERE appointments.appointment_status IN ('cancelled_by_patient', 'cancelled_by_doctor')
       RETURNING
         id,
         patient_id as "patientId",
         episode_id as "episodeId",
         time_slot_id as "timeSlotId",
         created_by as "createdBy",
         dentist_email as "dentistEmail",
         created_at as "createdAt",
         appointment_type as "appointmentType",
         pool,
         duration_minutes as "durationMinutes"`,
      baseValues,
    );

    // Convert intent state if we're linking an intent
    if (effectiveIntentId) {
      await client.query(
        `UPDATE slot_intents SET state = 'converted', updated_at = CURRENT_TIMESTAMP WHERE id = $1 AND state = 'open'`,
        [effectiveIntentId],
      );
    }

    const appointment = appointmentResult.rows[0];
    if (!appointment) {
      await client.query('ROLLBACK');
      return {
        ok: false,
        validationError: {
          error: 'Ez az időpont már le van foglalva (aktív foglalás van az időponton)',
          code: 'SLOT_CONFLICT',
          hint: 'A slot szabadnak látszik, de már van aktív foglalás rajta. Próbálja újra, vagy forduljon az adminisztrátorhoz.',
          status: 409,
        },
      };
    }

    // Update time slot: status (legacy) and state (slot state machine) both to booked
    const updateFields: string[] = ["status = 'booked'", "state = 'booked'"];
    const updateValues: (string | null)[] = [];
    let paramIdx = 1;

    if (cim !== undefined && cim !== null && cim.trim() !== '') {
      updateFields.push(`cim = $${paramIdx}`);
      updateValues.push(cim.trim());
      paramIdx++;
    }

    if (teremszam !== undefined && teremszam !== null && teremszam.trim() !== '') {
      updateFields.push(`teremszam = $${paramIdx}`);
      updateValues.push(teremszam.trim());
      paramIdx++;
    }

    updateValues.push(timeSlotId);
    await client.query(
      `UPDATE available_time_slots SET ${updateFields.join(', ')} WHERE id = $${paramIdx}`,
      updateValues,
    );

    if (effectiveWorkPhaseId && episodeId) {
      await client.query(
        `UPDATE episode_work_phases
         SET appointment_id = NULL,
             status = CASE WHEN status = 'scheduled' THEN 'pending' ELSE status END
         WHERE episode_id = $1 AND appointment_id = $2 AND id <> $3`,
        [episodeId, appointment.id, effectiveWorkPhaseId]
      );
      await client.query(
        `UPDATE episode_work_phases
         SET appointment_id = $1,
             status = CASE WHEN status IN ('pending', 'scheduled') THEN 'scheduled' ELSE status END
         WHERE id = $2`,
        [appointment.id, effectiveWorkPhaseId]
      );
      // Puzzle v2 (094): a fázis alkalma örökli a foglalást (a váz).
      await adoptAppointmentForPhaseVisit(client, effectiveWorkPhaseId, appointment.id);
    }

    if (effectiveRecallTaskId) {
      await linkRecallTaskToAppointment(client, effectiveRecallTaskId, appointment.id);
    }

    await client.query('COMMIT');
    committed = true;

    // Post-commit: emit scheduling events (non-blocking)
    if (episodeId) {
      try {
        await emitSchedulingEvent('appointment', appointment.id, 'created');
        await emitSchedulingEvent('episode', episodeId, 'REPROJECT_INTENTS');
      } catch {
        // Non-blocking
      }
    }

    // Re-fetch time slot to get updated cim/teremszam
    const updatedTimeSlotResult = await client.query(
      `SELECT ats.*, u.email as dentist_email, u.id as dentist_user_id
       FROM available_time_slots ats
       JOIN users u ON ats.user_id = u.id
       WHERE ats.id = $1`,
      [timeSlotId],
    );
    const updatedTimeSlot = updatedTimeSlotResult.rows[0] || timeSlot;

    return {
      ok: true,
      result: { appointment, timeSlot, updatedTimeSlot, usedOverride, durationMinutes },
    };
  } catch (error) {
    if (!committed) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        logger.error('Rollback failed:', rollbackError);
      }
    }

    const translation = translateUniqueViolation(error);
    if (translation) {
      return {
        ok: false,
        validationError: {
          error: translation.error,
          code: translation.code,
          status: translation.status,
          hint: translation.hint,
        },
      };
    }

    throw error;
  } finally {
    client.release();
  }
}

// ---------------------------------------------------------------------------
// syncAppointmentToGoogleCalendar
// ---------------------------------------------------------------------------

export interface GoogleCalendarSyncParams {
  appointmentId: string;
  dentistUserId: string;
  timeSlot: Record<string, unknown>;
  patientName: string;
  patientTaj: string;
  bookerEmail: string;
  startTime: Date;
  endTime: Date;
}

export async function syncAppointmentToGoogleCalendar(
  db: Pool,
  params: GoogleCalendarSyncParams,
): Promise<void> {
  const {
    appointmentId,
    dentistUserId,
    timeSlot,
    patientName,
    patientTaj,
    bookerEmail,
    startTime,
    endTime,
  } = params;

  const gcEventId = timeSlot.google_calendar_event_id as string | null;
  const source = timeSlot.source as string | null;

  logger.info('[Appointment Booking] Time slot info:', {
    id: timeSlot.id,
    google_calendar_event_id: gcEventId,
    source,
    dentist_user_id: dentistUserId,
    status: timeSlot.status,
  });

  const isFromGoogleCalendar = gcEventId && source === 'google_calendar';

  const userCalendarResult = await db.query(
    `SELECT google_calendar_enabled, google_calendar_source_calendar_id, google_calendar_target_calendar_id 
     FROM users 
     WHERE id = $1`,
    [dentistUserId],
  );
  if (userCalendarResult.rows[0]?.google_calendar_enabled !== true) {
    logger.info('[Appointment Booking] Slot owner has Google Calendar disabled, skipping sync');
    return;
  }
  const sourceCalendarId = userCalendarResult.rows[0]?.google_calendar_source_calendar_id || 'primary';
  const targetCalendarId = userCalendarResult.rows[0]?.google_calendar_target_calendar_id || 'primary';

  const eventPayload = {
    summary: `${patientName || 'Név nélküli beteg'} - Betegfogadás`,
    description: `Beteg: ${patientName || 'Név nélküli'}\nTAJ: ${patientTaj || 'Nincs megadva'}\nBeutaló orvos: ${bookerEmail}`,
    startTime,
    endTime,
    location: 'Maxillofaciális Rehabilitáció',
    calendarId: targetCalendarId,
  };

  let finalEventId: string | null = null;

  if (isFromGoogleCalendar) {
    logger.info('[Appointment Booking] Deleting "szabad" event from source calendar:', gcEventId);
    const deleteResult = await deleteGoogleCalendarEvent(dentistUserId, gcEventId, sourceCalendarId);
    logger.info('[Appointment Booking] Delete result:', deleteResult);

    logger.info('[Appointment Booking] Creating new event with patient name in target calendar');
    finalEventId = await createGoogleCalendarEvent(dentistUserId, eventPayload);

    if (!finalEventId) {
      logger.error('[Appointment Booking] Failed to create new Google Calendar event in target calendar');
    } else {
      logger.info('[Appointment Booking] Successfully created new event with patient name in target calendar');
    }
  } else {
    logger.info('[Appointment Booking] Time slot is not from Google Calendar, creating new event');
    finalEventId = await createGoogleCalendarEvent(dentistUserId, eventPayload);
  }

  logger.info('[Appointment Booking] Final event ID:', finalEventId);

  if (finalEventId) {
    await db.query(
      'UPDATE appointments SET google_calendar_event_id = $1 WHERE id = $2',
      [finalEventId, appointmentId],
    );
  }
}

// ---------------------------------------------------------------------------
// sendAppointmentNotifications
// ---------------------------------------------------------------------------

export interface AppointmentNotificationParams {
  appointment: CreatedAppointment;
  patient: { nev: string; taj: string; email?: string; nem?: string };
  timeSlot: Record<string, unknown>;
  updatedTimeSlot: Record<string, unknown>;
  durationMinutes: number;
  bookerEmail: string;
}

export async function sendAppointmentNotifications(
  db: Pool,
  params: AppointmentNotificationParams,
): Promise<void> {
  const { appointment, patient, timeSlot, updatedTimeSlot, durationMinutes, bookerEmail } = params;

  const appointmentCim = (updatedTimeSlot.cim as string) || DEFAULT_CIM;
  const appointmentTeremszam = (updatedTimeSlot.teremszam as string) || null;

  const updatedStartTime = new Date(updatedTimeSlot.start_time as string);
  const updatedEndTime = new Date(updatedStartTime.getTime() + durationMinutes * 60 * 1000);

  const formattedDate = format(updatedStartTime, 'yyyy. MM. dd. HH:mm', { locale: hu });

  const dentistEmail = timeSlot.dentist_email as string;
  const dentistUserId = timeSlot.dentist_user_id as string;

  const [adminResult, dentistUserResult] = await Promise.all([
    db.query('SELECT email FROM users WHERE role = $1 AND active = true', ['admin']),
    db.query(`SELECT doktor_neve FROM users WHERE email = $1`, [dentistEmail]),
  ]);

  const adminEmails = adminResult.rows.map((row: { email: string }) => row.email);
  const adminEmail = adminEmails.length > 0 ? adminEmails[0] : '';
  const dentistFullName = dentistUserResult.rows[0]?.doktor_neve || dentistEmail;

  const icsFile = await generateIcsFile({
    patientName: patient.nev,
    patientTaj: patient.taj,
    startTime: updatedStartTime,
    durationMinutes,
    surgeonName: bookerEmail,
    dentistName: dentistEmail,
  });

  // Email to dentist + Google Calendar sync in parallel
  try {
    await Promise.all([
      sendAppointmentBookingNotification(
        dentistEmail,
        patient.nev,
        patient.taj,
        updatedStartTime,
        bookerEmail,
        icsFile,
        appointmentCim,
        appointmentTeremszam,
      ),
      syncAppointmentToGoogleCalendar(db, {
        appointmentId: appointment.id,
        dentistUserId,
        timeSlot,
        patientName: patient.nev,
        patientTaj: patient.taj,
        bookerEmail,
        startTime: updatedStartTime,
        endTime: updatedEndTime,
      }).catch((error) => {
        logger.error('[Appointment Booking] Failed to handle Google Calendar event:', error);
      }),
    ]);
  } catch (emailError) {
    logger.error('Failed to send appointment booking notification to dentist:', emailError);
  }

  // Push notification to dentist
  try {
    if (dentistUserId) {
      await sendPushNotification(dentistUserId, {
        title: 'Új időpont foglalás',
        body: `${patient.nev || 'Név nélküli beteg'} - ${formattedDate}`,
        icon: '/icon-192x192.png',
        tag: `appointment-${appointment.id}`,
        data: {
          url: `/calendar`,
          type: 'appointment',
          id: appointment.id,
        },
      });
    }
  } catch (pushError) {
    logger.error('Failed to send push notification to dentist:', pushError);
  }

  // Email to patient
  if (patient.email && patient.email.trim() !== '') {
    try {
      logger.info('[Appointment Booking] Sending email to patient:', patient.email);
      await sendAppointmentBookingNotificationToPatient(
        patient.email,
        patient.nev,
        patient.nem ?? null,
        updatedStartTime,
        dentistFullName,
        dentistEmail,
        icsFile,
        appointment.patientId,
        appointmentCim,
        appointmentTeremszam,
        adminEmail,
      );
      logger.info('[Appointment Booking] Email sent successfully to patient:', patient.email);
    } catch (emailError) {
      logger.error('Failed to send appointment booking notification to patient:', emailError);
      logger.error('Error details:', emailError instanceof Error ? emailError.stack : emailError);
    }
  } else {
    logger.info('[Appointment Booking] Patient has no email address, skipping email notification');
  }

  // Push notification to patient (if patient portal user exists)
  try {
    const patientUserResult = await db.query(
      'SELECT id FROM users WHERE email = $1 AND active = true',
      [patient.email],
    );

    if (patientUserResult.rows.length > 0 && patient.email) {
      const patientUserId = patientUserResult.rows[0].id;
      await sendPushNotification(patientUserId, {
        title: 'Időpont foglalva',
        body: `Időpont: ${formattedDate}`,
        icon: '/icon-192x192.png',
        tag: `appointment-${appointment.id}`,
        data: {
          url: `/patient-portal/appointments`,
          type: 'appointment',
          id: appointment.id,
        },
      }, { patientId: appointment.patientId });
    }
  } catch (pushError) {
    logger.error('Failed to send push notification to patient:', pushError);
  }

  // Email to all admins
  if (adminEmails.length > 0) {
    try {
      await sendAppointmentBookingNotificationToAdmins(
        adminEmails,
        patient.nev,
        patient.taj,
        updatedStartTime,
        bookerEmail,
        dentistEmail,
        icsFile,
        appointmentCim,
        appointmentTeremszam,
      );
    } catch (emailError) {
      logger.error('Failed to send appointment booking notification to admins:', emailError);
    }
  }
}
