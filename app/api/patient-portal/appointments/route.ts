import { NextResponse } from 'next/server';
import { createHash } from 'node:crypto';
import { getDbPool } from '@/lib/db';
import { purgeCancelledAppointmentsOnSlot } from '@/lib/appointment-slot-release';
import { getPatientPortalSessionInfo } from '@/lib/patient-portal-server';
import { isCrossOriginPortalPost } from '@/lib/patient-portal-session';
import { publishPatientInteraction } from '@/lib/messaging/patient-interactions';
import { sendEmail, sendAppointmentBookingNotification, sendAppointmentBookingNotificationToPatient, sendAppointmentBookingNotificationToAdmins } from '@/lib/email';
import { generateIcsFile } from '@/lib/calendar';
import { createGoogleCalendarEvent, deleteGoogleCalendarEvent } from '@/lib/google-calendar';
import { apiHandler } from '@/lib/api/route-handler';
import { logger } from '@/lib/logger';
import { isReadPlanItemsEnabled } from '@/lib/plan-items-flags';

/**
 * Get patient's appointments
 * GET /api/patient-portal/appointments
 */
export const dynamic = 'force-dynamic';

export const GET = apiHandler(async (req, { correlationId }) => {
  const session = await getPatientPortalSessionInfo(req);

  if (!session) {
    return NextResponse.json(
      { error: 'Bejelentkezés szükséges' },
      { status: 401 }
    );
  }

  const pool = getDbPool();
  const readPlanItems = isReadPlanItemsEnabled();

  const result = await pool.query(
    `SELECT 
      a.id,
      a.patient_id as "patientId",
      a.time_slot_id as "timeSlotId",
      a.created_by as "createdBy",
      a.dentist_email as "dentistEmail",
      a.created_at as "createdAt",
      CASE WHEN $2 AND a.approval_status = 'pending' AND a.appointment_status IS NULL
           AND ats.start_time > CURRENT_TIMESTAMP AND ats.status = 'booked' AND ats.state = 'booked'
           THEN a.offer_id END as "offerId",
      ($2 AND a.appointment_status IS NULL AND (a.approval_status IS NULL OR a.approval_status = 'approved')
          AND ats.start_time > CURRENT_TIMESTAMP) as "canCancel",
      a.appointment_status as "appointmentStatus",
      a.approval_status as "approvalStatus",
      ats.start_time as "startTime",
      a.previous_start_time AS "previousStartTime",
      ats.cim,
      ats.teremszam,
      u.doktor_neve as "dentistName"${readPlanItems ? ',\n      a.plan_item_id as "planItemId"' : ''}
    FROM appointments a
    JOIN available_time_slots ats ON a.time_slot_id = ats.id
    LEFT JOIN users u ON a.dentist_email = u.email
    WHERE a.patient_id = $1
    ORDER BY ats.start_time DESC`,
    [session.patientId, !session.impersonatedBy]
  );

  return NextResponse.json({
    appointments: result.rows,
    meta: { readPlanItemsEnabled: readPlanItems },
  });
});

/**
 * Request new appointment (without time slot selection) OR book appointment directly (with timeSlotId)
 * POST /api/patient-portal/appointments
 */
export const POST = apiHandler(async (req, { correlationId }) => {
  if (isCrossOriginPortalPost(req)) {
    return NextResponse.json({ error: 'Érvénytelen kérés' }, { status: 403 });
  }
  const session = await getPatientPortalSessionInfo(req);

  if (!session) {
    return NextResponse.json(
      { error: 'Bejelentkezés szükséges' },
      { status: 401 }
    );
  }
  if (session.impersonatedBy) {
    return NextResponse.json({ error: 'Csak a páciens kérhet vagy foglalhat időpontot.' }, { status: 403 });
  }
  const { patientId } = session;

  const body = await req.json();
  const { beutaloOrvos, beutaloIndokolas, timeSlotId } = body;

  if (timeSlotId) {
    return await handleDirectBooking(patientId, timeSlotId);
  }

  const pool = getDbPool();

  const patientResult = await pool.query(
    'SELECT id, email, nev, taj FROM patients WHERE id = $1 AND halal_datum IS NULL',
    [patientId]
  );

  if (patientResult.rows.length === 0) {
    return NextResponse.json(
      { error: 'Beteg nem található' },
      { status: 404 }
    );
  }

  const patient = patientResult.rows[0];

  if (!patient.email || patient.email.trim() === '') {
    return NextResponse.json(
      { error: 'Email cím szükséges az időpont kéréséhez' },
      { status: 400 }
    );
  }

  if (beutaloOrvos || beutaloIndokolas) {
    await pool.query(
      `INSERT INTO patient_referral (patient_id, beutalo_orvos, beutalo_indokolas)
       VALUES ($1, $2, $3)
       ON CONFLICT (patient_id) DO UPDATE SET
         beutalo_orvos = COALESCE(EXCLUDED.beutalo_orvos, patient_referral.beutalo_orvos),
         beutalo_indokolas = COALESCE(EXCLUDED.beutalo_indokolas, patient_referral.beutalo_indokolas)`,
      [patientId, beutaloOrvos?.trim() || null, beutaloIndokolas?.trim() || null]
    );
  }

  // Keep the request visible to staff even if the notification email fails.
  // Referral notes and other clinical details stay outside the conversation.
  await publishPatientInteraction(pool, {
    patientId,
    key: 'appointment-request:' + createHash('sha256').update(correlationId).digest('hex'),
    byPatient: true,
    interaction: { kind: 'activity', title: 'Időpontkérés rögzítve', channel: 'portal' },
  });

  try {
    const adminResult = await pool.query(
      'SELECT email FROM users WHERE role = $1 AND active = true',
      ['admin']
    );
    const adminEmails = adminResult.rows.map((row: { email: string }) => row.email);

    if (adminEmails.length > 0) {
      const html = `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
          <h2 style="color: #2563eb;">Új időpont kérés a páciens portálról</h2>
          <p>Kedves adminisztrátor,</p>
          <p>Egy páciens új időpontot kért a páciens portálon keresztül:</p>
          <ul>
            <li><strong>Beteg neve:</strong> ${patient.nev || 'Név nélküli'}</li>
            <li><strong>TAJ szám:</strong> ${patient.taj || 'Nincs megadva'}</li>
            <li><strong>Email cím:</strong> ${patient.email}</li>
            ${beutaloOrvos ? `<li><strong>Beutaló orvos:</strong> ${beutaloOrvos}</li>` : ''}
            ${beutaloIndokolas ? `<li><strong>Beutalás indoka:</strong> ${beutaloIndokolas}</li>` : ''}
          </ul>
          <p>Kérjük, jelentkezzen be a rendszerbe és válasszon időpontot a páciens számára.</p>
          <p>Üdvözlettel,<br>Maxillofaciális Rehabilitáció Rendszer</p>
        </div>
      `;

      await sendEmail({
        to: adminEmails,
        subject: 'Új időpont kérés a páciens portálról - Maxillofaciális Rehabilitáció',
        html,
      });
    }
  } catch (emailError) {
    logger.error('Hiba az értesítő email küldésekor:', emailError);
  }

  return NextResponse.json({
    success: true,
    message: 'Időpont kérés sikeresen elküldve. Az adminisztráció hamarosan felveszi Önnel a kapcsolatot.',
  });
});

/**
 * Handle direct booking of an appointment
 */
async function handleDirectBooking(patientId: string, timeSlotId: string) {
  const pool = getDbPool();
  const DEFAULT_CIM = '1088 Budapest, Szentkirályi utca 47';

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const patientResult = await client.query(
      'SELECT id, email, nev, taj, nem FROM patients WHERE id = $1 AND halal_datum IS NULL',
      [patientId]
    );

    if (patientResult.rows.length === 0) {
      await client.query('ROLLBACK');
      return NextResponse.json(
        { error: 'Beteg nem található' },
        { status: 404 }
      );
    }

    const patient = patientResult.rows[0];

    const timeSlotResult = await client.query(
      `SELECT ats.*, u.email as dentist_email, u.id as dentist_user_id, u.doktor_neve as dentist_name
       FROM available_time_slots ats
       JOIN users u ON ats.user_id = u.id
       WHERE ats.id = $1 AND u.active
       FOR UPDATE OF ats`,
      [timeSlotId]
    );

    if (timeSlotResult.rows.length === 0) {
      await client.query('ROLLBACK');
      return NextResponse.json(
        { error: 'Időpont nem található' },
        { status: 404 }
      );
    }

    const timeSlot = timeSlotResult.rows[0];

    // G3: Patient portal — only consult/flexible slots
    const slotPurpose = timeSlot.slot_purpose;
    if (slotPurpose !== 'consult' && slotPurpose !== 'flexible') {
      await client.query('ROLLBACK');
      return NextResponse.json(
        {
          error: 'Ez az időpont típusa nem foglalható közvetlenül a páciens portálon. Kérjük, kérjen időpontot az adminisztrációtól.',
          code: 'WORK_CONTROL_SLOT_NOT_ALLOWED',
        },
        { status: 403 }
      );
    }

    const slotState = timeSlot.state ?? (timeSlot.status === 'available' ? 'free' : 'booked');
    if (slotState !== 'free' || timeSlot.status !== 'available') {
      await client.query('ROLLBACK');
      return NextResponse.json(
        { error: 'Ez az időpont már le van foglalva' },
        { status: 400 }
      );
    }

    const startTime = new Date(timeSlot.start_time);
    if (startTime <= new Date()) {
      await client.query('ROLLBACK');
      return NextResponse.json(
        { error: 'Csak jövőbeli időpontot lehet foglalni' },
        { status: 400 }
      );
    }

    // A previous patient's type, plan, reservation flags and history must
    // never transfer to a new self-booking or its chat message.
    await purgeCancelledAppointmentsOnSlot(client, timeSlotId, { changedBy: 'patient-portal' });
    const appointmentResult = await client.query(
      `INSERT INTO appointments (patient_id, time_slot_id, created_by, dentist_email, created_via)
       VALUES ($1, $2, $3, $4, 'patient_self')
       ON CONFLICT (time_slot_id) DO NOTHING
       RETURNING 
         id,
         patient_id as "patientId",
         time_slot_id as "timeSlotId",
         created_by as "createdBy",
         dentist_email as "dentistEmail",
         created_at as "createdAt"`,
      [patientId, timeSlotId, 'patient-portal', timeSlot.dentist_email]
    );

    const appointment = appointmentResult.rows[0];

    if (!appointment) {
      await client.query('ROLLBACK');
      return NextResponse.json(
        {
          error: 'Ez az időpont már le van foglalva egy aktív foglalással. Kérjük, válasszon másik időpontot.',
          code: 'SLOT_HAS_ACTIVE_APPOINTMENT',
        },
        { status: 409 }
      );
    }

    await client.query(
      `UPDATE available_time_slots SET status = 'booked', state = 'booked' WHERE id = $1`,
      [timeSlotId]
    );

    await client.query("SELECT publish_appointment_chat(a,'booked',true) FROM appointments a WHERE a.id=$1", [appointment.id]);
    await client.query('COMMIT');

    const appointmentCim = timeSlot.cim || DEFAULT_CIM;
    const appointmentTeremszam = timeSlot.teremszam || null;
    const dentistFullName = timeSlot.dentist_name || timeSlot.dentist_email;

    const endTime = new Date(startTime);
    endTime.setMinutes(endTime.getMinutes() + 30);

    const icsFileData = {
      patientName: patient.nev,
      patientTaj: patient.taj,
      startTime: startTime,
      surgeonName: 'Páciens portál',
      dentistName: dentistFullName,
    };
    const icsFile = await generateIcsFile(icsFileData);

    try {
      const [adminResult] = await Promise.all([
        pool.query('SELECT email FROM users WHERE role = $1 AND active = true', ['admin']),
      ]);

      const adminEmails = adminResult.rows.map((row: { email: string }) => row.email);
      const adminEmail = adminEmails.length > 0 ? adminEmails[0] : '';

      await Promise.all([
        sendAppointmentBookingNotification(
          timeSlot.dentist_email,
          patient.nev,
          patient.taj,
          startTime,
          'Páciens portál',
          icsFile,
          appointmentCim,
          appointmentTeremszam
        ),
        patient.email && patient.email.trim() !== ''
          ? sendAppointmentBookingNotificationToPatient(
              patient.email,
              patient.nev,
              patient.nem,
              startTime,
              dentistFullName,
              timeSlot.dentist_email,
              icsFile,
              patientId,
              appointmentCim,
              appointmentTeremszam,
              adminEmail,
            )
          : Promise.resolve(),
        adminEmails.length > 0
          ? sendAppointmentBookingNotificationToAdmins(
              adminEmails,
              patient.nev,
              patient.taj,
              startTime,
              'Páciens portál',
              timeSlot.dentist_email,
              icsFile,
              appointmentCim,
              appointmentTeremszam
            )
          : Promise.resolve(),
        (async () => {
          try {
            const googleCalendarEventId = timeSlot.google_calendar_event_id;
            const source = timeSlot.source;

            logger.info('[Patient Portal Booking] Time slot info:', {
              id: timeSlot.id,
              google_calendar_event_id: googleCalendarEventId,
              source: source,
              dentist_user_id: timeSlot.dentist_user_id,
              status: timeSlot.status
            });

            const isFromGoogleCalendar = googleCalendarEventId && source === 'google_calendar';

            let finalEventId: string | null = null;

            const userCalendarResult = await pool.query(
              `SELECT google_calendar_enabled, google_calendar_source_calendar_id, google_calendar_target_calendar_id 
               FROM users 
               WHERE id = $1`,
              [timeSlot.dentist_user_id]
            );
            if (userCalendarResult.rows[0]?.google_calendar_enabled !== true) {
              logger.info('[Patient Portal Booking] Slot owner has Google Calendar disabled, skipping sync');
              return;
            }
            const sourceCalendarId = userCalendarResult.rows[0]?.google_calendar_source_calendar_id || 'primary';
            const targetCalendarId = userCalendarResult.rows[0]?.google_calendar_target_calendar_id || 'primary';

            if (isFromGoogleCalendar) {
              logger.info('[Patient Portal Booking] Deleting "szabad" event from source calendar:', googleCalendarEventId);
              const deleteResult = await deleteGoogleCalendarEvent(
                timeSlot.dentist_user_id,
                googleCalendarEventId,
                sourceCalendarId
              );
              logger.info('[Patient Portal Booking] Delete result:', deleteResult);

              logger.info('[Patient Portal Booking] Creating new event with patient name in target calendar');
              const newEventId = await createGoogleCalendarEvent(
                timeSlot.dentist_user_id,
                {
                  summary: `${patient.nev || 'Név nélküli beteg'} - Betegfogadás`,
                  description: `Beteg: ${patient.nev || 'Név nélküli'}\nTAJ: ${patient.taj || 'Nincs megadva'}\nBeutaló orvos: Páciens portál`,
                  startTime: startTime,
                  endTime: endTime,
                  location: 'Maxillofaciális Rehabilitáció',
                  calendarId: targetCalendarId,
                }
              );
              finalEventId = newEventId;

              if (!newEventId) {
                logger.error('[Patient Portal Booking] Failed to create new Google Calendar event in target calendar');
              } else {
                logger.info('[Patient Portal Booking] Successfully created new event with patient name in target calendar');
              }
            } else {
              logger.info('[Patient Portal Booking] Time slot is not from Google Calendar, creating new event');
              const newEventId = await createGoogleCalendarEvent(
                timeSlot.dentist_user_id,
                {
                  summary: `${patient.nev || 'Név nélküli beteg'} - Betegfogadás`,
                  description: `Beteg: ${patient.nev || 'Név nélküli'}\nTAJ: ${patient.taj || 'Nincs megadva'}\nBeutaló orvos: Páciens portál`,
                  startTime: startTime,
                  endTime: endTime,
                  location: 'Maxillofaciális Rehabilitáció',
                  calendarId: targetCalendarId,
                }
              );
              finalEventId = newEventId;
            }

            logger.info('[Patient Portal Booking] Final event ID:', finalEventId);

            if (finalEventId) {
              await pool.query(
                'UPDATE appointments SET google_calendar_event_id = $1 WHERE id = $2',
                [finalEventId, appointment.id]
              );
            }
          } catch (error) {
            logger.error('[Patient Portal Booking] Failed to handle Google Calendar event:', error);
          }
        })(),
      ]);
    } catch (emailError) {
      logger.error('Hiba az értesítő email küldésekor:', emailError);
    }

    return NextResponse.json({
      success: true,
      appointment,
      message: 'Időpont sikeresen lefoglalva!',
    });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}
