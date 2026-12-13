import { getDbPool } from '@/lib/db';
import { getUnreadDoctorMessageCount } from '@/lib/doctor-communication';
import type { AuthPayload } from '@/lib/auth-server';
import { getStaffPatientMessageScope } from '@/lib/messaging/patient-message-scope';

export type StaffInboxSummary = {
  patientUnread: number;
  doctorUnread: number;
  appointmentUnread: number;
  nextReminderInMs: number | null;
};

async function countInbox(viewer: Pick<AuthPayload, 'userId' | 'role'>) {
  const scope = getStaffPatientMessageScope(viewer);
  // One round trip for patient messages and the calendar badge. Use the database
  // clock so a skewed device clock cannot dismiss or repeatedly fire reminders.
  const result = await getDbPool().query<Omit<StaffInboxSummary, 'doctorUnread'>>(
    `SELECT (SELECT COUNT(*)::int FROM messages m
              JOIN patients p ON p.id = m.patient_id
             WHERE m.sender_type = 'patient' AND m.read_at IS NULL AND ${scope.where}
            ) AS "patientUnread",
            (COUNT(*) FILTER (WHERE n.seen_at IS NULL OR n.remind_at <= now()))::int AS "appointmentUnread",
            ceil(extract(epoch FROM ((MIN(n.remind_at) FILTER (WHERE n.remind_at > now())) - now())) * 1000)::float8
              AS "nextReminderInMs"
       FROM staff_appointment_notifications n
      WHERE n.user_id = $1::uuid AND (n.seen_at IS NULL OR n.remind_at IS NOT NULL)`,
    [viewer.userId],
  );
  return result.rows[0];
}

export async function getStaffInboxSummary(viewer: Pick<AuthPayload, 'userId' | 'role'>): Promise<StaffInboxSummary> {
  const [counts, doctorUnread] = await Promise.all([
    countInbox(viewer),
    getUnreadDoctorMessageCount(viewer.userId),
  ]);
  return { ...counts, doctorUnread };
}
