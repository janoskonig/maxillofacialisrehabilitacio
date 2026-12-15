import { NextResponse } from 'next/server';
import { z } from 'zod';
import { roleHandler } from '@/lib/api/route-handler';
import { mailFingerprint } from '@/lib/appointment-notification-retry';
import { trackNotification } from '@/lib/appointment-notifications';
import { generateIcsFile } from '@/lib/calendar';
import { getDbPool } from '@/lib/db';
import {
  sendAppointmentCancellationNotification,
  sendAppointmentCancellationNotificationToPatient,
  sendAppointmentModificationNotification,
  sendAppointmentModificationNotificationToPatient,
  sendCancellationWithNewOfferToPatient,
  sendConditionalAppointmentRequestToPatient,
} from '@/lib/email';

const input = z.object({ retryId: z.string().uuid() }).strict();
const unavailable = () => NextResponse.json({
  error: 'Az értesítés már nem küldhető újra. Ellenőrizze az időpontot és az elérhetőségeket.',
}, { status: 409 });

export const POST = roleHandler(['admin', 'fogpótlástanász', 'beutalo_orvos'], async (req, { auth }) => {
  const request = input.safeParse(await req.json().catch(() => null));
  if (!request.success) return NextResponse.json({ error: 'Érvénytelen azonosító.' }, { status: 400 });

  // One atomic claim, even with multiple server processes or a repeated tap.
  // Never reuse an address, token or appointment detail provided by a client.
  // A cancellation can outlive the appointment row, but becomes misleading if
  // a new visit for this patient is now booked for the cancelled time.
  const result = await getDbPool().query(
    `WITH claimed AS (
       DELETE FROM appointment_notification_retries
        WHERE id = $1 AND staff_id = $2 AND staff_role = $3 AND expires_at > now()
        RETURNING *
     )
     SELECT r.*, p.nev, p.taj, p.nem, p.email AS patient_email, d.email AS dentist_email,
            a.created_by, a.duration_minutes, a.approval_token, s.cim, s.teremszam,
            a.alternative_time_slot_ids, COALESCE(NULLIF(u.doktor_neve,''),u.email) AS dentist_name
       FROM claimed r
       JOIN patients p ON p.id = r.patient_id AND p.halal_datum IS NULL
         AND p.intake_status IS DISTINCT FROM 'DELETED'
       JOIN users d ON d.id = r.dentist_id AND d.active
       LEFT JOIN appointments a ON a.id = r.appointment_id
       LEFT JOIN available_time_slots s ON s.id = a.time_slot_id
       LEFT JOIN users u ON u.id = s.user_id AND u.active
      WHERE (r.old_start IS NULL OR NOT EXISTS (
               SELECT 1 FROM appointments booked
                 JOIN available_time_slots slot ON slot.id = booked.time_slot_id
                WHERE booked.patient_id = r.patient_id AND booked.appointment_status IS NULL
                  AND booked.approval_status IS DISTINCT FROM 'rejected'
                  AND date_trunc('milliseconds', slot.start_time) = r.old_start
            ))
        AND (
          (r.kind = 'cancel' AND r.old_start > now() AND a.id IS NULL)
          OR (a.patient_id = r.patient_id AND a.time_slot_id = r.slot_id
              AND a.appointment_status IS NULL AND s.status = 'booked' AND u.id IS NOT NULL
              AND date_trunc('milliseconds', s.start_time) = r.new_start AND s.start_time > now()
              AND (r.kind = 'replace' OR s.user_id = r.dentist_id)
              AND ((r.kind = 'move' AND COALESCE(a.approval_status, 'approved') = 'approved')
                OR (r.kind IN ('offer','replace') AND a.approval_status = 'pending' AND a.approval_token IS NOT NULL)))
        )`,
    [request.data.retryId, auth.userId, auth.role],
  );
  const mail = result.rows[0];
  if (!mail) return unavailable();

  const patient = mail.recipient === 'patient';
  const address = patient ? mail.patient_email : mail.dentist_email;
  const token = mail.kind === 'offer' || mail.kind === 'replace' ? mail.approval_token : null;
  if (!address?.trim() || mailFingerprint(address, token) !== mail.fingerprint) return unavailable();

  const status = await trackNotification(async onSkipped => {
    if (mail.kind === 'move') {
      const file = await generateIcsFile({
        patientName: null, patientTaj: null, startTime: mail.new_start, durationMinutes: mail.duration_minutes,
        surgeonName: mail.created_by, dentistName: mail.dentist_email,
      });
      return patient
        ? sendAppointmentModificationNotificationToPatient(
          address, mail.nev, mail.old_start, mail.new_start, mail.dentist_email, file, mail.patient_id, onSkipped)
        : sendAppointmentModificationNotification(
          address, mail.nev, mail.taj, mail.old_start, mail.new_start, auth.email, file, onSkipped);
    }
    if (!patient) {
      const note = mail.kind === 'replace'
        ? `Új időpont-ajánlat rögzítve: ${mail.new_start.toISOString()} (jóváhagyásra vár)` : null;
      return sendAppointmentCancellationNotification(address, mail.nev, mail.taj, mail.old_start, auth.email, note, onSkipped);
    }
    if (mail.kind === 'cancel') {
      return sendAppointmentCancellationNotificationToPatient(
        address, mail.nev, mail.old_start, mail.dentist_email, mail.patient_id, onSkipped);
    }
    const baseUrl = process.env.NEXT_PUBLIC_BASE_URL || req.nextUrl.origin;
    if (mail.kind === 'replace') {
      return sendCancellationWithNewOfferToPatient({
        patientEmail: address, patientName: mail.nev, patientNem: mail.nem,
        cancelledTime: mail.old_start, newTime: mail.new_start, dentistFullName: mail.dentist_name,
        approvalToken: token, baseUrl, patientId: mail.patient_id, cim: mail.cim, teremszam: mail.teremszam,
        hasAlternatives: !!mail.alternative_time_slot_ids?.length, onSkipped,
      });
    }
    return sendConditionalAppointmentRequestToPatient(
      address, mail.nev, mail.nem, mail.new_start, mail.dentist_name, token, baseUrl,
      mail.patient_id, [], mail.cim, mail.teremszam, false, onSkipped,
    );
  });
  return NextResponse.json({ status });
});
