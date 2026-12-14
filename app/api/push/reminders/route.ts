import { NextResponse } from 'next/server';
import { getDbPool } from '@/lib/db';
import { sendPushNotification } from '@/lib/push-notifications';
import { sendAppointmentReminderEmail } from '@/lib/email';
import { formatDateForEmailShort } from '@/lib/email/templates';
import { apiHandler } from '@/lib/api/route-handler';
import { requireCronKey } from '@/lib/api/cron-auth';
import { logger } from '@/lib/logger';

const DEFAULT_CIM = '1088 Budapest, Szentkirályi utca 47';

export const dynamic = 'force-dynamic';

export const GET = apiHandler(async (req, { correlationId }) => {
  requireCronKey(req, 'APPOINTMENT_REMINDER_API_KEY');

  const pool = getDbPool();

  const now = new Date();
  const reminderStart = new Date(now.getTime() + 23 * 60 * 60 * 1000);
  const reminderEnd = new Date(now.getTime() + 25 * 60 * 60 * 1000);

  const appointmentsResult = await pool.query(
    `WITH due AS MATERIALIZED (
      SELECT a AS booking, ats.start_time, ats.cim, ats.teremszam, ats.user_id
      FROM appointments a
      JOIN available_time_slots ats ON a.time_slot_id = ats.id
      WHERE ats.start_time BETWEEN $1 AND $2
        AND a.appointment_status IS NULL
        AND (a.approval_status IS NULL OR a.approval_status = 'approved')
        AND ats.state = 'booked' AND ats.status = 'booked'
      ORDER BY a.id
      FOR SHARE OF a, ats
    )
    SELECT
      (d.booking).id,
      (d.booking).patient_id,
      d.start_time,
      d.cim,
      d.teremszam,
      p.nev as patient_name,
      p.email as patient_email,
      p.nem as patient_nem,
      u.email as dentist_email,
      u.doktor_neve as dentist_name,
      u.id as dentist_user_id
    FROM due d
    JOIN patients p ON (d.booking).patient_id = p.id
    JOIN users u ON d.user_id = u.id
    WHERE p.halal_datum IS NULL
      AND publish_appointment_chat(d.booking,'reminder') IS NOT NULL
    ORDER BY d.start_time`,
    [reminderStart, reminderEnd]
  );

  const appointments = appointmentsResult.rows;
  let successCount = 0;
  let errorCount = 0;

  for (const appointment of appointments) {
    try {
      const appointmentTime = new Date(appointment.start_time);
      const formattedDate = formatDateForEmailShort(appointmentTime);

      if (appointment.patient_email) {
        try {
          await sendAppointmentReminderEmail(
            appointment.patient_email,
            appointment.patient_name,
            appointment.patient_nem,
            appointmentTime,
            appointment.dentist_name || appointment.dentist_email,
            appointment.patient_id,
            appointment.cim || DEFAULT_CIM,
            appointment.teremszam,
          );
        } catch (emailError) {
          logger.error(`Failed to send email reminder to patient ${appointment.patient_email}:`, emailError);
        }
      }

      if (appointment.dentist_user_id) {
        try {
          await sendPushNotification(appointment.dentist_user_id, {
            title: "Időpont emlékeztető",
            body: `${appointment.patient_name || 'Beteg'} - ${formattedDate}`,
            icon: "/icon-192x192.png",
            tag: `reminder-dentist-${appointment.id}`,
            data: {
              url: `/calendar`,
              type: "reminder",
              id: appointment.id,
            },
          });
        } catch (pushError) {
          logger.error(`Failed to send push reminder to dentist ${appointment.dentist_user_id}:`, pushError);
        }
      }

      successCount++;
    } catch (error) {
      logger.error(`Error processing reminder for appointment ${appointment.id}:`, error);
      errorCount++;
    }
  }

  return NextResponse.json({
    success: true,
    processed: appointments.length,
    successCount,
    errorCount,
    message: `Emlékeztetők feldolgozva: ${successCount} sikeres, ${errorCount} hiba`,
  });
});
