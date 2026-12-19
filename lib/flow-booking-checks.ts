import type { PoolClient } from 'pg';
import { z } from 'zod';
import { SQL_APPOINTMENT_ACTIVE_STATUS_FRAGMENT } from './active-appointment';

export const expectedSlotSchema = z.object({
  startTime: z.string().datetime({ offset: true }),
  providerId: z.string().uuid(),
  durationMinutes: z.number().int().positive().nullable(),
});
export type ExpectedSlot = z.infer<typeof expectedSlotSchema>;

export function matchesOpening(expected: ExpectedSlot, slot: {
  start_time: Date | string; user_id: string; duration_minutes?: number | null;
}) {
  return expected.providerId === slot.user_id &&
    Date.parse(expected.startTime) === new Date(slot.start_time).getTime() &&
    expected.durationMinutes === (slot.duration_minutes ?? null);
}

/** Run after locking the patient, target slot and clinician in the booking transaction.
 * Use the real slot times, including appointments moved by older clients. */
export async function conflictsWithVisit(client: PoolClient, patientId: string, slot: ExpectedSlot,
  minutes: number, moving?: string) {
  const result = await client.query(
    `SELECT 1 FROM available_time_slots s
       JOIN appointments a ON a.time_slot_id = s.id
      WHERE (s.user_id = $1 OR a.patient_id = $2)
        AND ($3::uuid IS NULL OR a.id <> $3)
        AND ${SQL_APPOINTMENT_ACTIVE_STATUS_FRAGMENT}
        AND a.approval_status IS DISTINCT FROM 'rejected'
        AND s.start_time < $4::timestamptz + make_interval(mins => $5::integer)
        AND $4::timestamptz < GREATEST(
          CASE WHEN a.start_time = s.start_time THEN a.end_time END,
          s.start_time + make_interval(mins => COALESCE(s.duration_minutes, a.duration_minutes, 30))
        ) LIMIT 1`,
    [slot.providerId, patientId, moving ?? null, slot.startTime, minutes]
  );
  return result.rows.length > 0;
}
