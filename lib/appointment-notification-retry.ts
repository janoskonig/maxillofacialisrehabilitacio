import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { AuthPayload } from '@/lib/auth-server';
import type { AppointmentNotifications } from '@/lib/appointment-notifications';
import { logger } from '@/lib/logger';

type MailAction = {
  kind: 'cancel' | 'move' | 'offer' | 'replace';
  patientId: string;
  dentistId: string;
  appointmentId: string;
  slotId: string;
  oldStart?: Date;
  newStart?: Date;
  patientEmail: string | null;
  dentistEmail?: string | null;
  approvalToken?: string;
};

// If an address changes or the approval link rotates, the old message is obsolete.
export function mailFingerprint(email: string, token?: string | null) {
  return createHash('sha256').update(JSON.stringify([email.trim(), token ?? null])).digest('hex');
}

// Runs strictly after COMMIT. Failure to allocate a retry must never be shown
// as a failed booking, even during a rolling deploy before migration 115.
export async function withMailRetries(
  client: PoolClient, auth: AuthPayload, notifications: AppointmentNotifications, action: MailAction,
): Promise<AppointmentNotifications> {
  if (!auth.userId) return notifications;
  const retryIds: AppointmentNotifications['retryIds'] = {};
  for (const recipient of ['patient', 'dentist'] as const) {
    const email = recipient === 'patient' ? action.patientEmail : action.dentistEmail;
    if (notifications[recipient] !== 'failed' || !email?.trim()) continue;
    try {
      const result = await client.query<{ id: string }>(
        `WITH expired AS (DELETE FROM appointment_notification_retries WHERE expires_at <= now())
         INSERT INTO appointment_notification_retries
           (staff_id, staff_role, patient_id, dentist_id, appointment_id, slot_id,
            kind, recipient, fingerprint, old_start, new_start)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
         RETURNING id`,
        [auth.userId, auth.role, action.patientId, action.dentistId, action.appointmentId, action.slotId,
          action.kind, recipient, mailFingerprint(email, action.approvalToken), action.oldStart, action.newStart],
      );
      retryIds[recipient] = result.rows[0].id;
    } catch (error) {
      logger.error('Failed to prepare appointment email retry', error);
    }
  }
  return Object.keys(retryIds).length ? { ...notifications, retryIds } : notifications;
}
