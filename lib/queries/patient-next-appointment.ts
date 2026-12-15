/**
 * Shared by roster filtering, sorting and enrichment. The appointment status
 * records an outcome (including cancellation, completed or no-show), so only
 * NULL means upcoming. Pending approvals still reserve a slot.
 */
export const NEXT_APPOINTMENT_PREDICATE = `ats.start_time >= NOW()
    AND apt.appointment_status IS NULL
    AND apt.approval_status IS DISTINCT FROM 'rejected'`;

export const PATIENT_NEXT_APPOINTMENT_FROM = `FROM appointments apt
  JOIN available_time_slots ats ON ats.id = apt.time_slot_id
  WHERE apt.patient_id = p.id AND ${NEXT_APPOINTMENT_PREDICATE}`;
