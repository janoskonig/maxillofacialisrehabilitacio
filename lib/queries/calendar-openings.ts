import { SQL_APPOINTMENT_ACTIVE_STATUS_FRAGMENT } from '@/lib/active-appointment';

// A free slot can overlap a separate booking for the same clinician. Check
// before pagination, without returning any other patient's details. The
// slot is authoritative after a move, when the cached end can be stale.
export function clinicianAvailableSql() {
  return availableSql('reserved.user_id = ats.user_id');
}

/** Patient conflicts can be with a different provider or in a different episode. */
export function patientAvailableSql() {
  return availableSql('a.patient_id = pe.patient_id');
}

function availableSql(match: 'reserved.user_id = ats.user_id' | 'a.patient_id = pe.patient_id') {
  return `NOT EXISTS (
      SELECT 1 FROM available_time_slots reserved
      JOIN appointments a ON a.time_slot_id = reserved.id
      WHERE ${match}
        AND ${SQL_APPOINTMENT_ACTIVE_STATUS_FRAGMENT}
        AND a.approval_status IS DISTINCT FROM 'rejected'
        AND reserved.start_time < ats.start_time + make_interval(mins => COALESCE(ats.duration_minutes, 30))
        AND ats.start_time < GREATEST(
          CASE WHEN a.start_time = reserved.start_time THEN a.end_time END,
          reserved.start_time + make_interval(mins => COALESCE(reserved.duration_minutes, a.duration_minutes, 30))
        )
    )`;
}
