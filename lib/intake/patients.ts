import type { Pool, PoolClient } from 'pg';
import { PREPARATORY_STAGE_CODES } from '@/lib/queries/episode-fragments';
import { PROSTHETIC_WORKLOAD_STAGE_CODES } from '@/lib/wip-stage';
import type { IntakePatient } from './queue';

interface IntakeRecord extends IntakePatient {
  waitingEpisodes: (string | null)[] | null;
  completionIds: string[] | null;
}

/**
 * New registration does not require an episode. Only use that fallback when
 * there has never been an episode, so closing the last one cannot re-enrol a
 * patient. For a new course after closure use the new entry date.
 */
export async function intakePatients(pool: Pool | PoolClient, doctorIds: string[], details: boolean, ids?: string[]) {
  const result = await pool.query<IntakeRecord>(`
    WITH work_visits AS (
      SELECT a.patient_id, a.episode_id, s.user_id, a.appointment_status,
             COALESCE(a.start_time, s.start_time) AS visit_at
      FROM appointments a
      LEFT JOIN available_time_slots s ON s.id = a.time_slot_id
      WHERE (a.appointment_status IS NULL OR a.appointment_status = 'completed')
        AND (a.approval_status IS NULL OR a.approval_status = 'approved')
        AND a.hold_expires_at IS NULL
        AND (a.appointment_type = 'munkafazis'
          OR (a.appointment_type IS NULL AND a.pool = 'work' AND a.work_phase_id IS NOT NULL))
    ), work AS (
      SELECT patient_id, episode_id,
        MIN(visit_at) FILTER (WHERE appointment_status = 'completed' AND visit_at <= now()) AS first_done,
        MIN(visit_at) FILTER (WHERE appointment_status IS NULL AND visit_at > now()) AS first_booked,
        MAX(visit_at) FILTER (WHERE appointment_status IS NULL AND visit_at > now()) AS last_booked,
        (array_agg(user_id ORDER BY visit_at) FILTER (WHERE appointment_status IS NULL AND visit_at > now()))[1] AS booked_doctor
      FROM work_visits
      GROUP BY patient_id, episode_id
    ), construction AS (
      -- A documented visit may have no appointment and may cover both jaws.
      SELECT d.episode_id, MIN(e.occurred_on) AS first_visit
      FROM prosthesis_active_events e
      CROSS JOIN LATERAL jsonb_array_elements(e.payload->'command'->'links') link
      JOIN prostheses d ON d.id::text = link->>'prosthesisId' AND d.patient_id = e.patient_id
      WHERE e.kind = 'visit' AND link->>'phase' = 'construction'
        AND e.occurred_on <= (now() AT TIME ZONE 'Europe/Budapest')::date
      GROUP BY d.episode_id
    ), candidates AS (
      SELECT p.id, pe.id AS episode_id,
        CASE WHEN $1::boolean THEN p.nev END AS patient_name,
        COALESCE(stage.stage_code, legacy.stage::text) AS stage_code,
        mark.id AS last_mark, mark.restored_at,
        CASE WHEN mark.restored_at IS NULL THEN mark.marked_at END AS marked_at,
        CASE WHEN EXISTS (
          SELECT 1 FROM patient_episodes prior WHERE prior.patient_id = p.id
            AND prior.status = 'closed' AND prior.closed_at <= pe.opened_at
            -- Manually starting a plan replaces the automatic placeholder
            -- in the same transaction, without a new registration.
            AND NOT (prior.auto_created AND prior.closed_at = pe.opened_at)
        ) THEN pe.opened_at ELSE COALESCE(p.created_at, pe.opened_at) END AS entered_at,
        COALESCE(w.booked_doctor, pe.assigned_provider_id, ect.user_id, p.kezeleoorvos_user_id) AS provider_id,
        LEAST((w.first_done AT TIME ZONE 'Europe/Budapest')::date, c.first_visit,
          CASE WHEN stage.stage_code = ANY($4::text[]) THEN (stage.at AT TIME ZONE 'Europe/Budapest')::date END,
          CASE WHEN legacy.stage = 'fogpotlas_keszul' THEN (legacy.stage_date AT TIME ZONE 'Europe/Budapest')::date END
        ) AS started,
        (w.first_booked AT TIME ZONE 'Europe/Budapest')::date AS booked,
        (w.last_booked AT TIME ZONE 'Europe/Budapest')::date AS last_booking,
        EXISTS (
          SELECT 1 FROM episode_blocks b WHERE b.episode_id = pe.id AND b.active
            AND (b.expires_at IS NULL OR b.expires_at > now())
        ) AS blocked
      FROM patients p
      LEFT JOIN patient_episodes pe ON pe.patient_id = p.id AND pe.status = 'open'
      LEFT JOIN episode_care_team ect ON ect.episode_id = pe.id AND ect.is_primary
      LEFT JOIN LATERAL (
        SELECT stage_code, at FROM stage_events
        WHERE episode_id = pe.id AND at <= now()
        ORDER BY at DESC, created_at DESC NULLS LAST, id DESC LIMIT 1
      ) stage ON true
      LEFT JOIN LATERAL (
        SELECT stage, stage_date FROM patient_stages
        WHERE patient_id = p.id AND pe.id IS NULL
        ORDER BY stage_date DESC NULLS LAST, id DESC LIMIT 1
      ) legacy ON true
      LEFT JOIN work w ON w.patient_id = p.id AND w.episode_id IS NOT DISTINCT FROM pe.id
      LEFT JOIN construction c ON c.episode_id = pe.id
      LEFT JOIN LATERAL (
        SELECT id, marked_at, restored_at FROM intake_completions
        WHERE patient_id = p.id AND episode_id IS NOT DISTINCT FROM pe.id
        ORDER BY (restored_at IS NULL) DESC, marked_at DESC, id LIMIT 1
      ) mark ON true
      WHERE p.halal_datum IS NULL AND p.intake_status IS DISTINCT FROM 'DELETED'
        AND ($5::uuid[] IS NULL OR p.id = ANY($5))
        AND (pe.id IS NOT NULL OR (
          NOT EXISTS (SELECT 1 FROM patient_episodes old WHERE old.patient_id = p.id)
          AND COALESCE(legacy.stage, '') NOT IN ('fogpotlas_kesz', 'gondozas_alatt')
          AND (p.intake_status IS DISTINCT FROM 'IN_CARE' OR legacy.stage = 'fogpotlas_keszul'
            OR w.first_done IS NOT NULL OR w.first_booked IS NOT NULL)
        ))
        AND NOT EXISTS (SELECT 1 FROM prosthesis_episode_links l WHERE l.episode_id = pe.id AND l.purpose = 'repair')
        AND (stage.stage_code IS NULL OR stage.stage_code = ANY($3::text[]) OR stage.stage_code = ANY($4::text[]))
    ), grouped AS (
      -- One INSERT stamps all episodes in a selection with the same time.
      -- Undo only that selection, leaving older corrections in place.
      SELECT *, max(marked_at) OVER (PARTITION BY id) AS last_completion
      FROM candidates
    ), registrations AS (
      -- A row may combine multiple preparatory episodes. Retain the latest
      -- mark even after undo so an older browser cannot reapply it silently.
      SELECT id,
        array_agg(episode_id) FILTER (WHERE marked_at IS NULL AND NOT blocked) AS waiting_episodes,
        array_agg(last_mark) FILTER (WHERE marked_at = last_completion) AS completion_ids,
        md5(jsonb_agg(jsonb_build_array(episode_id, entered_at, patient_name, provider_id,
          stage_code, started, booked, blocked, last_mark, restored_at) ORDER BY episode_id)::text) AS version
      FROM grouped GROUP BY id
    ), unique_patients AS (
      -- Active treatment wins over a second preparatory record. A real
      -- appointment already reserves capacity, even if a block was added later.
      SELECT DISTINCT ON (id) * FROM candidates
      ORDER BY id, (started IS NOT NULL) DESC, booked ASC NULLS LAST,
               blocked, marked_at DESC NULLS FIRST, entered_at, episode_id
    )
    SELECT q.id AS "patientId", q.patient_name AS "patientName",
           r.version, r.waiting_episodes AS "waitingEpisodes", r.completion_ids AS "completionIds",
           CASE WHEN q.started IS NULL AND q.booked IS NULL
             THEN to_char(q.marked_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
           END AS "markedAt",
           u.id AS "providerId", CASE WHEN $1 THEN u.doktor_neve END AS "providerName",
           (q.entered_at AT TIME ZONE 'Europe/Budapest')::date::text AS "waitingSince",
           q.started::text AS "startedOn", q.booked::text AS "bookedOn",
           q.last_booking::text AS "lastBooking", q.blocked
    FROM unique_patients q
    JOIN registrations r ON r.id = q.id
    LEFT JOIN users u ON u.id = q.provider_id AND u.id = ANY($2::uuid[])
    ORDER BY q.entered_at ASC NULLS LAST, q.id
  `, [details, doctorIds, PREPARATORY_STAGE_CODES, PROSTHETIC_WORKLOAD_STAGE_CODES, ids ?? null]);
  return result.rows;
}
