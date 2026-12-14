import type { OfferAlternative, OfferAppointment } from '@/lib/appointment-offer-decision';
import { sendAppointmentNotifications } from '@/lib/appointment-service';
import { getDbPool } from '@/lib/db';
import { sendConditionalAppointmentRequestToPatient } from '@/lib/email';
import { queueAdminNotification } from '@/lib/email/admin-notification-queue';
import { formatDateForEmailShort, getBaseUrlForEmail } from '@/lib/email/templates';
import { logger } from '@/lib/logger';
import { recomputeKezeleoorvosSilent } from '@/lib/recompute-kezeleoorvos';

/** Called once after a successful transition, never on a stale or repeated request. */
export async function notifyOfferDecision(
  appointment: OfferAppointment,
  decision: 'approve' | 'reject',
  next?: OfferAlternative,
): Promise<void> {
  const start = new Date(appointment.start_time);
  const approved = decision === 'approve';
  const dentistFullName = appointment.dentist_name || appointment.dentist_email;
  const summary = [
    appointment.patient_name || 'Név nélküli',
    approved ? 'elfogadta az időpontot' : 'elutasította az időpontot',
    '·', formatDateForEmailShort(start),
  ].join(' ');
  const jobs = [
    queueAdminNotification(
      approved ? 'appointment_approved' : 'appointment_rejected',
      approved ? `${summary} · ${dentistFullName}` : summary,
      {
        patientName: appointment.patient_name,
        patientEmail: appointment.patient_email,
        appointmentTime: start.toISOString(),
        ...(approved ? { patientTaj: appointment.patient_taj, dentistFullName } : {}),
      },
    ),
  ];

  if (approved) {
    const timeSlot = {
      id: appointment.time_slot_id,
      dentist_user_id: appointment.dentist_user_id,
      dentist_email: appointment.dentist_email,
      source: appointment.time_slot_source,
      google_calendar_event_id: appointment.time_slot_google_calendar_event_id,
      start_time: start,
      cim: appointment.cim,
      teremszam: appointment.teremszam,
    };
    jobs.push(
      recomputeKezeleoorvosSilent(appointment.patient_id),
      sendAppointmentNotifications(getDbPool(), {
        offerApproved: true,
        appointment: { id: appointment.id, patientId: appointment.patient_id },
        patient: {
          nev: appointment.patient_name ?? '',
          taj: appointment.patient_taj ?? '',
          nem: appointment.patient_nem ?? undefined,
          email: appointment.patient_email ?? undefined,
        },
        timeSlot,
        updatedTimeSlot: timeSlot,
        durationMinutes: appointment.duration_minutes || 30,
        bookerEmail: appointment.created_by,
      }),
    );
  } else if (next && appointment.patient_email) {
    jobs.push(sendConditionalAppointmentRequestToPatient(
      appointment.patient_email, appointment.patient_name, appointment.patient_nem,
      next.startTime, next.dentistName, next.token, getBaseUrlForEmail(),
      appointment.patient_id, next.remaining, next.cim, next.teremszam, false,
    ));
  }

  for (const result of await Promise.allSettled(jobs)) {
    if (result.status === 'rejected') logger.error('Failed to send offer notification', result.reason);
  }
}
