// A „mai időpontok" lekérdezés egyetlen forrása. A főoldali dashboard
// (app/api/dashboard/route.ts) és a dedikált Mai időpontok oldal
// (app/api/appointments/today/route.ts) is ezt használja, hogy a `rebookNeeded`
// számítás és a kapcsolódó mezők egy helyen éljenek.

import type { Pool } from 'pg';
import { clinicDateKey } from '@/lib/datetime';

export interface TodaysAppointmentRow {
  id: string;
  rowVersion: string;
  patientId: string;
  startTime: string;
  previousStartTime?: string | null;
  durationMinutes: number | null;
  phaseLabels: string[];
  timePrecision?: 'day' | 'exact' | null;
  patientName: string | null;
  patientTaj: string | null;
  cim: string | null;
  teremszam: string | null;
  appointmentStatus: string | null;
  completionNotes: string | null;
  isLate: boolean | null;
  dentistEmail: string | null;
  dentistName: string | null;
  appointmentType: string | null;
  typeLabel: string | null;
  episodeId: string | null;
  stepCode: string | null;
  pool?: string | null;
  workPhaseId: string | null;
  attemptNumber: number | null;
  stepLabel: string | null;
  rebookNeeded: boolean | null;
  canRebook: boolean;
  isDeliveryStep: boolean;
  currentStageCode: string | null;
  currentStageLabel: string | null;
  stageOptions: Array<{ code: string; labelHu: string; orderIndex: number }>;
}

// Both the calendar and today's queue render one booking, even for a multi-step visit.
// Prefer the visit's current contents over a legacy link to a single work phase.
export const VISIT_PHASES_SQL = `
  ARRAY(
    SELECT COALESCE(NULLIF(btrim(w.custom_label), ''), c.label_hu, replace(w.work_phase_code, '_', ' '))
    FROM episode_work_phases w
    JOIN episode_visits v ON v.id = w.visit_id AND v.episode_id = w.episode_id
    LEFT JOIN work_phase_catalog c ON c.work_phase_code = w.work_phase_code
    WHERE v.appointment_id = a.id AND w.episode_id = a.episode_id AND w.status <> 'skipped'
    ORDER BY COALESCE(w.seq, w.pathway_order_index), w.id
  ) AS "phaseLabels"`;

// "Rebook needed": a plan-step appointment whose outcome released the step
// (no-show / cancel / unsuccessful), the linked work phase is back to 'pending',
// and no other active appointment already covers it. This is the signal turned
// into the "Újrafoglalás" prompt.
export const TODAYS_APPOINTMENTS_QUERY = `
  SELECT
    a.id,
    a.xmin::text as "rowVersion",
    a.patient_id as "patientId",
    ats.start_time as "startTime",
    a.previous_start_time AS "previousStartTime",
    a.duration_minutes as "durationMinutes",
    hr.time_precision AS "timePrecision",
    ${VISIT_PHASES_SQL},
    p.nev as "patientName",
    p.taj as "patientTaj",
    ats.cim,
    ats.teremszam,
    a.appointment_status as "appointmentStatus",
    a.completion_notes as "completionNotes",
    a.is_late as "isLate",
    a.dentist_email as "dentistEmail",
    u.doktor_neve as "dentistName",
    a.appointment_type as "appointmentType",
    a.type_label as "typeLabel",
    a.episode_id as "episodeId",
    a.step_code as "stepCode",
    a.pool,
    COALESCE(a.work_phase_id, ewp.resolved_id) as "workPhaseId",
    a.attempt_number as "attemptNumber",
    COALESCE(ewp.custom_label, ewp.work_phase_code, a.step_code) as "stepLabel",
    (
      lower(COALESCE(a.step_code, '')) IN ('delivery', 'atadas')
      OR lower(COALESCE(a.step_code, '')) LIKE '%\\_atadas' ESCAPE '\\'
    ) as "isDeliveryStep",
    current_stage.stage_code as "currentStageCode",
    current_stage.label_hu as "currentStageLabel",
    COALESCE(stage_options.options, '[]'::jsonb) as "stageOptions",
    (p.halal_datum IS NULL AND pe.status IS NOT DISTINCT FROM 'open') AS "canRebook",
    (
      p.halal_datum IS NULL AND pe.status = 'open'
      AND a.episode_id IS NOT NULL
      AND a.appointment_status IN ('no_show','cancelled_by_doctor','cancelled_by_patient','unsuccessful')
      AND EXISTS (
        SELECT 1 FROM episode_work_phases ewp2
        WHERE ewp2.episode_id = a.episode_id
          AND (ewp2.id = a.work_phase_id OR (a.work_phase_id IS NULL AND ewp2.work_phase_code = a.step_code))
          AND ewp2.status = 'pending'
      )
      AND NOT EXISTS (
        SELECT 1 FROM appointments a2
        WHERE a2.episode_id = a.episode_id
          AND (a2.work_phase_id = COALESCE(a.work_phase_id, ewp.resolved_id)
               OR ((a2.work_phase_id IS NULL OR COALESCE(a.work_phase_id, ewp.resolved_id) IS NULL)
                   AND a2.step_code = a.step_code))
          AND a2.id <> a.id
          AND (a2.appointment_status IS NULL
               OR a2.appointment_status NOT IN ('cancelled_by_doctor','cancelled_by_patient','no_show','unsuccessful'))
      )
    ) as "rebookNeeded"
  FROM appointments a
  JOIN available_time_slots ats ON a.time_slot_id = ats.id
  JOIN patients p ON a.patient_id = p.id
  LEFT JOIN users u ON a.dentist_email = u.email
  LEFT JOIN retrospective_appointment_records hr ON hr.appointment_id = a.id
  LEFT JOIN patient_episodes pe ON pe.id = a.episode_id
  LEFT JOIN LATERAL (
    SELECT se.stage_code, sc.label_hu
    FROM stage_events se
    LEFT JOIN stage_catalog sc ON sc.code = se.stage_code AND sc.reason = pe.reason
    WHERE se.episode_id = a.episode_id
    ORDER BY se.at DESC, se.created_at DESC
    LIMIT 1
  ) current_stage ON true
  LEFT JOIN LATERAL (
    SELECT jsonb_agg(
      jsonb_build_object(
        'code', sc.code,
        'labelHu', sc.label_hu,
        'orderIndex', sc.order_index
      ) ORDER BY sc.order_index
    ) AS options
    FROM stage_catalog sc
    WHERE sc.reason = pe.reason
  ) stage_options ON true
  LEFT JOIN LATERAL (
    SELECT COALESCE(NULLIF(btrim(ewp.custom_label), ''), catalog.label_hu) AS custom_label, ewp.work_phase_code,
           CASE WHEN ewp.appointment_id = a.id OR COUNT(*) OVER () = 1 THEN ewp.id END AS resolved_id
    FROM episode_work_phases ewp
    LEFT JOIN work_phase_catalog catalog ON catalog.work_phase_code = ewp.work_phase_code
    WHERE ewp.episode_id = a.episode_id
      AND (ewp.id = a.work_phase_id OR (a.work_phase_id IS NULL AND ewp.work_phase_code = a.step_code))
    ORDER BY (ewp.appointment_id = a.id) DESC NULLS LAST, ewp.id
    LIMIT 1
  ) ewp ON true
  WHERE ats.start_time >= ($1::date::timestamp AT TIME ZONE 'Europe/Budapest')
    AND ats.start_time < (($1::date + 1)::timestamp AT TIME ZONE 'Europe/Budapest')
    AND (a.approval_status IS NULL OR a.approval_status = 'approved' OR a.appointment_status IS NOT NULL)
  ORDER BY ats.start_time ASC, a.id
`;

/** Boundaries are the two local midnights, even for 23- and 25-hour clinic days. */
export async function fetchTodaysAppointments(pool: Pool, day: Date = new Date()): Promise<TodaysAppointmentRow[]> {
  const result = await pool.query(TODAYS_APPOINTMENTS_QUERY, [clinicDateKey(day)]);
  return result.rows as TodaysAppointmentRow[];
}
