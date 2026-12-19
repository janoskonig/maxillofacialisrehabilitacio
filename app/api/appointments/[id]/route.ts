import { expectedSlotSchema, matchesOpening, conflictsWithVisit } from '@/lib/flow-booking-checks';
import { canCancelAppointment, canMoveAppointment, visitDuration } from '@/lib/appointment-actions';
import { withMailRetries } from '@/lib/appointment-notification-retry';
import { trackNotification } from '@/lib/appointment-notifications';
import type { PoolClient } from 'pg';
import { NextResponse } from 'next/server';
import { getDbPool } from '@/lib/db';
import { authedHandler } from '@/lib/api/route-handler';
import { sendAppointmentCancellationNotification, sendAppointmentCancellationNotificationToPatient, sendAppointmentModificationNotification, sendAppointmentModificationNotificationToPatient } from '@/lib/email';
import { generateIcsFile } from '@/lib/calendar';
import { deleteGoogleCalendarEvent, createGoogleCalendarEvent } from '@/lib/google-calendar';
import { logger } from '@/lib/logger';
import { logActivity } from '@/lib/activity';
import { isAppointmentType } from '@/lib/appointment-constants';
import { releaseGoogleCalendarEventForCancelledSlot } from '@/lib/appointment-calendar-release';
import { purgeCancelledAppointmentsOnSlot } from '@/lib/appointment-slot-release';
import {
  findEwpForAppointmentRevert,
  revertWorkPhaseLinkToPending,
} from '@/lib/episode-work-phase-revert-lookup';

// Recheck the visit and its slot together under lock. A completed outcome or
// a replacement offer arriving between the first read and the write wins.
async function lockOpenVisit(client: PoolClient, appointment: {
  id: string; old_time_slot_id?: string; time_slot_id?: string; patient_id: string;
  old_start_time?: string | Date; start_time?: string | Date;
  row_version: string; approval_status: string | null; time_slot_user_id: string;
}) {
  const locked = await client.query(
    `SELECT a.id FROM appointments a
       JOIN available_time_slots s ON s.id = a.time_slot_id
      WHERE a.id = $1 AND a.time_slot_id = $2 AND a.patient_id = $3
        AND a.xmin::text = $4
        AND a.approval_status IS NOT DISTINCT FROM $5::varchar
        AND s.user_id = $6 AND s.status = 'booked' AND s.start_time > NOW()
        AND date_trunc('milliseconds', s.start_time) = $7
        AND a.appointment_status IS NULL
        AND NOT EXISTS (SELECT 1 FROM retrospective_appointment_records hr WHERE hr.appointment_id = a.id)
        AND NOT EXISTS (SELECT 1 FROM episode_work_phases wp WHERE wp.appointment_id = a.id AND wp.status = 'completed')
      FOR UPDATE OF a, s`,
    [appointment.id, appointment.old_time_slot_id ?? appointment.time_slot_id, appointment.patient_id,
      appointment.row_version, appointment.approval_status, appointment.time_slot_user_id,
      appointment.old_start_time ?? appointment.start_time],
  );
  return !!locked.rowCount;
}

// Update an appointment (change time slot)
export const dynamic = 'force-dynamic';

export const PUT = authedHandler(async (req, { auth, params }) => {
    const { id } = params;

    if (auth.restrictedView || !['beutalo_orvos', 'fogpótlástanász', 'admin'].includes(auth.role)) {
      return NextResponse.json(
        { error: 'Nincs jogosultsága az időpont módosításához' },
        { status: 403 }
      );
    }

    const body = await req.json();
    const { timeSlotId, startTime, teremszam, appointmentType } = body;
    const requested = expectedSlotSchema.optional().safeParse(body.expectedSlot);
    if (!requested.success || (requested.data && (!timeSlotId || startTime))) {
      return NextResponse.json({ error: 'Érvénytelen idősáv.' }, { status: 400 });
    }
    const expectedSlot = requested.data;

    if (appointmentType !== undefined && appointmentType !== null && !isAppointmentType(appointmentType)) {
      return NextResponse.json(
        { error: 'Érvénytelen időpont típus érték', code: 'INVALID_APPOINTMENT_TYPE' },
        { status: 400 }
      );
    }

    // Either timeSlotId or startTime must be provided
    if (!timeSlotId && !startTime) {
      return NextResponse.json(
        { error: 'Időpont ID vagy dátum/idő megadása kötelező' },
        { status: 400 }
      );
    }

    const pool = getDbPool();

    // Get current appointment details
    const appointmentResult = await pool.query(
      `SELECT 
        a.id,
        a.patient_id,
        a.time_slot_id as old_time_slot_id, a.episode_id, a.pool,
        a.created_by,
        a.dentist_email,
        a.google_calendar_event_id,
        a.appointment_type,
        a.approval_status, a.appointment_status, a.duration_minutes, a.xmin::text AS row_version,
        ats.teremszam as old_room, ats.cim as old_location,
        ats.duration_minutes as old_slot_duration,
        hr.recorded_at,
        EXISTS (
          SELECT 1 FROM episode_tasks et
           WHERE et.appointment_id = a.id AND et.task_type = 'recall_due'
        ) as is_recall_linked,
        ats.start_time as old_start_time,
        ats.user_id as time_slot_user_id,
        ats.source as old_time_slot_source,
        p.halal_datum, p.nev as patient_name,
        p.taj as patient_taj,
        p.email as patient_email,
        u.email as time_slot_user_email
      FROM appointments a
      JOIN available_time_slots ats ON a.time_slot_id = ats.id
      JOIN patients p ON a.patient_id = p.id
      LEFT JOIN retrospective_appointment_records hr ON hr.appointment_id = a.id
      JOIN users u ON ats.user_id = u.id
      WHERE a.id = $1`,
      [id]
    );

    if (appointmentResult.rows.length === 0) {
      return NextResponse.json(
        { error: 'Időpont nem található' },
        { status: 404 }
      );
    }

    const appointment = appointmentResult.rows[0];
    const expected = req.headers?.get?.('if-match');
    if (expected != null && expected !== `"${appointment.row_version}"`) {
      return NextResponse.json({ error: 'A foglalás megváltozott. Töltsd újra az időpontokat.', code: 'APPOINTMENT_CHANGED' }, { status: 409 });
    }

    if (appointment.is_recall_linked && appointmentType !== undefined && appointmentType !== 'recall') {
      return NextResponse.json(
        { error: 'Recall-feladathoz kapcsolt időpont típusa nem módosítható', code: 'RECALL_TYPE_LOCKED' },
        { status: 409 }
      );
    }

    if (auth.role === 'fogpótlástanász' && appointment.time_slot_user_email !== auth.email) {
      return NextResponse.json(
        { error: 'Nincs jogosultsága ezt az időpontot módosítani' },
        { status: 403 }
      );
    }

    const closedPatient = () => NextResponse.json({
      error: 'Elhunyt beteg időpontja nem helyezhető át.', code: 'PATIENT_DECEASED',
    }, { status: 409 });
    if (appointment.halal_datum != null) return closedPatient();
    if (appointment.approval_status === 'pending') {
      // The ordinary move sends a confirmed booking and a calendar event.
      // A replacement proposal must instead use cancel-and-offer.
      return NextResponse.json(
        { error: 'A páciens még nem fogadta el az időpontot. Módosításhoz vonja vissza az ajánlatot, és ajánljon fel új időpontot.', code: 'OFFER_PENDING' },
        { status: 409 }
      );
    }

    if (!canMoveAppointment({
      startTime: appointment.old_start_time, appointmentStatus: appointment.appointment_status,
      approvalStatus: appointment.approval_status, recordedAt: appointment.recorded_at,
    })) {
      return NextResponse.json({ error: 'Csak nyitott, jövőbeli foglalás helyezhető át.', code: 'APPOINTMENT_NOT_OPEN' }, { status: 409 });
    }
    const durationMinutes = visitDuration(expectedSlot?.durationMinutes ?? appointment.duration_minutes);
    let newTimeSlot: any;
    let newStartTime: Date;
    let finalTimeSlotId: string = timeSlotId;

    // If startTime is provided, create a new time slot
    if (startTime) {
      const startDate = new Date(startTime);
      const now = new Date();

      // Validate that start time is in the future
      if (!Number.isFinite(startDate.getTime()) || startDate <= now) {
        return NextResponse.json(
          { error: 'Az időpont csak jövőbeli dátum lehet' },
          { status: 400 }
        );
      }

      newStartTime = startDate;

      // Defer creating the new slot until the old visit is locked.
      newTimeSlot = {
        start_time: startTime, dentist_email: appointment.time_slot_user_email,
        dentist_user_id: appointment.time_slot_user_id,
        cim: appointment.old_location || '1088 Budapest, Szentkirályi utca 47',
        teremszam: teremszam === undefined ? appointment.old_room : teremszam || null,
      };
    } else if (timeSlotId) {
      // Use existing time slot (legacy support)
      const newTimeSlotResult = await pool.query(
        `SELECT ats.*, u.email as dentist_email, u.id as dentist_user_id
         FROM available_time_slots ats
         JOIN users u ON ats.user_id = u.id
         WHERE ats.id = $1`,
        [timeSlotId]
      );

      if (newTimeSlotResult.rows.length === 0) {
        return NextResponse.json(
          { error: 'Új időpont nem található' },
          { status: 404 }
        );
      }

      newTimeSlot = newTimeSlotResult.rows[0];
      if (expectedSlot && (!matchesOpening(expectedSlot, newTimeSlot) ||
          (newTimeSlot.slot_purpose && newTimeSlot.slot_purpose !== 'flexible' && appointment.pool &&
           newTimeSlot.slot_purpose !== appointment.pool))) {
        return NextResponse.json({ error: 'Az idősáv megváltozott vagy más célra használható. Frissítsd a listát.' }, { status: 409 });
      }
      newStartTime = new Date(newTimeSlot.start_time);
      finalTimeSlotId = timeSlotId;

      if (newTimeSlot.status !== 'available' || (newTimeSlot.state && newTimeSlot.state !== 'free')) {
        return NextResponse.json(
          { error: 'Az új időpont már le van foglalva' },
          { status: 400 }
        );
      }

      if (
        appointment.is_recall_linked &&
        newTimeSlot.slot_purpose != null &&
        newTimeSlot.slot_purpose !== 'control' &&
        newTimeSlot.slot_purpose !== 'flexible'
      ) {
        return NextResponse.json(
          { error: 'Recall-időpont csak kontroll kapacitásba helyezhető át', code: 'RECALL_CONTROL_SLOT_REQUIRED' },
          { status: 409 }
        );
      }

      // Check if new time slot is in the future
      if (newStartTime <= new Date()) {
        return NextResponse.json(
          { error: 'Csak jövőbeli időpontra lehet módosítani' },
          { status: 400 }
        );
      }

      // Don't allow changing to the same time slot
      if (appointment.old_time_slot_id === timeSlotId) {
        return NextResponse.json(
          { error: 'Az új időpont megegyezik a régi időponttal' },
          { status: 400 }
        );
      }
    } else {
      return NextResponse.json(
        { error: 'Időpont ID vagy dátum/idő megadása kötelező' },
        { status: 400 }
      );
    }

    const oldStartTime = new Date(appointment.old_start_time);

    // Start transaction
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const currentPatient = await client.query(
        expectedSlot ? 'SELECT halal_datum, email FROM patients WHERE id = $1 FOR NO KEY UPDATE'
          : 'SELECT halal_datum, email FROM patients WHERE id = $1 FOR SHARE', [appointment.patient_id],
      );
      if (!currentPatient.rows.length || currentPatient.rows[0].halal_datum != null ||
          currentPatient.rows[0].email !== appointment.patient_email) {
        await client.query('ROLLBACK');
        if (currentPatient.rows[0]?.halal_datum != null) return closedPatient();
        return NextResponse.json({ error: 'A beteg adatai megváltoztak. Frissítse az adatlapot.' }, { status: 409 });
      }
      if (expectedSlot && appointment.episode_id) {
        const ep = await client.query(`SELECT id FROM patient_episodes WHERE id=$1 AND patient_id=$2
          AND status='open' AND (assigned_provider_id IS NULL OR assigned_provider_id=$3) FOR UPDATE`,
          [appointment.episode_id, appointment.patient_id, expectedSlot.providerId]);
        if (!ep.rows.length) {
          await client.query('ROLLBACK');
          return NextResponse.json({ error: 'A kezelés már nem aktív, vagy másik orvoshoz tartozik.' }, { status: 409 });
        }
      }
      if (!await lockOpenVisit(client, appointment)) {
        await client.query('ROLLBACK');
        return NextResponse.json({ error: 'Az időpont megváltozott vagy lezárult. Frissítse a listát.' }, { status: 409 });
      }
      if (startTime) {
        const created = await client.query(
          `INSERT INTO available_time_slots (user_id, start_time, status, state, cim, teremszam, slot_purpose, duration_minutes)
           VALUES ($1, $2, 'booked', 'booked', $3, $4, $5, $6) RETURNING id`,
          [newTimeSlot.dentist_user_id, newStartTime, newTimeSlot.cim, newTimeSlot.teremszam,
            appointment.is_recall_linked ? 'control' : null, durationMinutes],
        );
        finalTimeSlotId = created.rows[0].id;
      } else {
        const target = await client.query(
          `SELECT id FROM available_time_slots WHERE id = $1 AND user_id = $2
            AND status = 'available' AND COALESCE(state, 'free') = 'free' AND start_time > NOW()
            AND date_trunc('milliseconds', start_time) = $3 AND slot_purpose IS NOT DISTINCT FROM $4 FOR UPDATE`,
          [finalTimeSlotId, newTimeSlot.dentist_user_id, newStartTime, newTimeSlot.slot_purpose],
        );
        if (!target.rowCount) {
          await client.query('ROLLBACK');
          return NextResponse.json({ error: 'A kiválasztott idősáv megváltozott. Frissítse a listát.' }, { status: 409 });
        }
        if (expectedSlot) {
          const locked = await client.query(
            'SELECT s.start_time, s.user_id, s.duration_minutes FROM available_time_slots s JOIN users u ON u.id=s.user_id WHERE s.id=$1 FOR UPDATE OF u',
            [finalTimeSlotId]);
          if (!locked.rows.length || !matchesOpening(expectedSlot, locked.rows[0]) ||
              await conflictsWithVisit(client, appointment.patient_id, expectedSlot, durationMinutes, id)) {
            await client.query('ROLLBACK');
            return NextResponse.json({ error: 'Az időpont megváltozott vagy más foglalással ütközik. Frissítsd a listát.' }, { status: 409 });
          }
        }
        await purgeCancelledAppointmentsOnSlot(client, finalTimeSlotId, {
          exceptAppointmentId: id,
          changedBy: auth.email,
        });
      }
      // Update appointment to new time slot
      // Build update query dynamically to handle optional appointmentType
      const updateFields: string[] = ['time_slot_id = $1', 'dentist_email = $2'];
      const updateValues: unknown[] = [finalTimeSlotId, newTimeSlot.dentist_email];
      let paramIndex = 3;
      
      if (expectedSlot) {
        updateFields.push('start_time = $3', 'end_time = $4', 'duration_minutes = $5');
        updateValues.push(newStartTime, new Date(+newStartTime + durationMinutes * 60_000), durationMinutes);
        paramIndex = 6;
      }
      if (appointmentType !== undefined) {
        updateFields.push(`appointment_type = $${paramIndex}`);
        updateValues.push(appointmentType || null);
        paramIndex++;
      }
      
      updateValues.push(id);
      
      const updateResult = await client.query(
        `UPDATE appointments
         SET ${updateFields.join(', ')}
         WHERE id = $${paramIndex}
         RETURNING 
           id,
           patient_id as "patientId",
           time_slot_id as "timeSlotId",
           created_by as "createdBy",
           dentist_email as "dentistEmail",
           created_at as "createdAt",
           appointment_type as "appointmentType"`,
        updateValues
      );

      // Update old time slot status and state back to available/free
      await client.query(
        `UPDATE available_time_slots SET status = 'available', state = 'free' WHERE id = $1`,
        [appointment.old_time_slot_id]
      );

      // New time slot is already booked (created as booked or updated to booked)
      if (!startTime) {
        // Only update status/state if using existing time slot
        await client.query(
          `UPDATE available_time_slots SET status = 'booked', state = 'booked' WHERE id = $1`,
          [finalTimeSlotId]
        );
      }

      await client.query('COMMIT');

      const updatedAppointment = updateResult.rows[0];

      // All post-commit results are independent. Mail failure must not undo the move.
      const newEndTime = new Date(newStartTime.getTime() + durationMinutes * 60_000);
      const icsFile = generateIcsFile({
        patientName: null, patientTaj: null, startTime: newStartTime, durationMinutes,
        surgeonName: appointment.created_by, dentistName: newTimeSlot.dentist_email,
      }).catch(error => {
        logger.error('Failed to generate appointment attachment:', error);
        return null;
      });
      const attachment = async () => {
        const file = await icsFile;
        if (!file) throw new Error('Appointment attachment unavailable');
        return file;
      };

      const [dentist, patient] = await Promise.all([
        trackNotification(newTimeSlot.dentist_email ? async onSkipped =>
          sendAppointmentModificationNotification(
            newTimeSlot.dentist_email, appointment.patient_name, appointment.patient_taj,
            oldStartTime, newStartTime, auth.email, await attachment(), onSkipped,
          ) : null),
        trackNotification(appointment.patient_email?.trim() ? async onSkipped =>
          sendAppointmentModificationNotificationToPatient(
            appointment.patient_email, appointment.patient_name, oldStartTime, newStartTime,
            newTimeSlot.dentist_email, await attachment(), appointment.patient_id, onSkipped,
          ) : null),
          // Google Calendar esemény frissítése
          (async () => {
            try {
              // Naptár ID-k lekérése a felhasználó beállításaiból
              const userCalendarResult = await pool.query(
                `SELECT google_calendar_enabled, google_calendar_target_calendar_id 
                 FROM users 
                 WHERE id = $1`,
                [newTimeSlot.dentist_user_id]
              );
              if (userCalendarResult.rows[0]?.google_calendar_enabled !== true) {
                logger.info('[Appointment Reschedule] Slot owner has Google Calendar disabled, skipping sync');
                return;
              }
              const targetCalendarId = userCalendarResult.rows[0]?.google_calendar_target_calendar_id || 'primary';
              
              // Ha van régi Google Calendar event ID, töröljük a cél naptárból, majd "szabad"-ot írunk vissza a régi slotra
              if (appointment.google_calendar_event_id && appointment.time_slot_user_id) {
                try {
                  await deleteGoogleCalendarEvent(
                    appointment.time_slot_user_id,
                    appointment.google_calendar_event_id,
                    targetCalendarId
                  );

                  // Recreate "szabad" event for the old (now freed) slot
                  const userCalResult = await pool.query(
                    `SELECT google_calendar_source_calendar_id FROM users WHERE id = $1`,
                    [appointment.time_slot_user_id]
                  );
                  const oldSourceCalId = userCalResult.rows[0]?.google_calendar_source_calendar_id || 'primary';
                  const szabadCalId = appointment.old_time_slot_source === 'google_calendar'
                    ? oldSourceCalId
                    : targetCalendarId;
                  const oldEndTime = new Date(oldStartTime.getTime() + visitDuration(appointment.old_slot_duration) * 60_000);
                  const szabadEventId = await createGoogleCalendarEvent(
                    appointment.time_slot_user_id,
                    {
                      summary: 'szabad',
                      description: 'Szabad időpont (áthelyezés után felszabadult)',
                      startTime: oldStartTime,
                      endTime: oldEndTime,
                      location: 'Maxillofaciális Rehabilitáció',
                      calendarId: szabadCalId,
                    }
                  );
                  if (szabadEventId) {
                    logger.info(`[Appointment Reschedule] Recreated "szabad" event for old slot in ${szabadCalId} calendar`);
                    await pool.query(
                      `UPDATE available_time_slots SET google_calendar_event_id = $1, source = 'google_calendar' WHERE id = $2`,
                      [szabadEventId, appointment.old_time_slot_id]
                    );
                  }
                } catch (error) {
                  logger.error('Failed to delete old Google Calendar event:', error);
                }
              }
              
              // Új esemény létrehozása az új időponttal a cél naptárban
              const newEventId = await createGoogleCalendarEvent(
                newTimeSlot.dentist_user_id,
                {
                  summary: 'Betegfogadás',
                  description: 'Maxillofaciális rehabilitáció',
                  startTime: newStartTime,
                  endTime: newEndTime,
                  location: 'Maxillofaciális Rehabilitáció',
                  calendarId: targetCalendarId,
                }
              );
              
              // Event ID mentése az appointments táblába
              if (newEventId) {
                await pool.query(
                  'UPDATE appointments SET google_calendar_event_id = $1 WHERE id = $2',
                  [newEventId, id]
                );
              }
            } catch (error) {
              logger.error('Failed to update Google Calendar event:', error);
              // Nem blokkolja az időpont módosítását
            }
          })(),
      ]);

      await logActivity(req, auth.email, 'appointment_modified', `Appointment ${id}: ${appointment.patient_name || 'N/A'}, old: ${oldStartTime.toISOString()}, new: ${newStartTime.toISOString()}`);

      const notifications = await withMailRetries(client, auth, { dentist, patient }, {
        kind: 'move', appointmentId: id, slotId: finalTimeSlotId, patientId: appointment.patient_id,
        dentistId: newTimeSlot.dentist_user_id, dentistEmail: newTimeSlot.dentist_email,
        patientEmail: appointment.patient_email, oldStart: oldStartTime, newStart: newStartTime,
      });
      return NextResponse.json({ appointment: updatedAppointment, notifications });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
});

export const DELETE = authedHandler(async (req, { auth, params }) => {
    const { id } = params;

    if (auth.restrictedView || !['beutalo_orvos', 'fogpótlástanász', 'admin'].includes(auth.role)) {
      return NextResponse.json(
        { error: 'Nincs jogosultsága az időpont lemondásához' },
        { status: 403 }
      );
    }

    const pool = getDbPool();

    // Get appointment details with patient and time slot info
    const appointmentResult = await pool.query(
      `SELECT 
        a.id,
        a.patient_id,
        a.episode_id,
        a.time_slot_id,
        a.slot_intent_id,
        a.created_by,
        a.dentist_email,
        a.google_calendar_event_id,
        a.approval_status, a.appointment_status, hr.recorded_at,
        a.xmin::text AS row_version,
        a.alternative_time_slot_ids,
        a.step_code,
        a.work_phase_id,
        ats.start_time,
        ats.user_id as time_slot_user_id,
        ats.source as time_slot_source,
        ats.google_calendar_event_id as time_slot_google_calendar_event_id,
        p.nev as patient_name,
        p.taj as patient_taj,
        p.email as patient_email,
        u.email as time_slot_user_email
      FROM appointments a
      JOIN available_time_slots ats ON a.time_slot_id = ats.id
      JOIN patients p ON a.patient_id = p.id
      LEFT JOIN retrospective_appointment_records hr ON hr.appointment_id = a.id
      JOIN users u ON ats.user_id = u.id
      WHERE a.id = $1`,
      [id]
    );

    if (appointmentResult.rows.length === 0) {
      return NextResponse.json(
        { error: 'Időpont nem található' },
        { status: 404 }
      );
    }

    const appointment = appointmentResult.rows[0];
    const expected = req.headers?.get?.('if-match');
    if (expected != null && expected !== `"${appointment.row_version}"`) {
      return NextResponse.json({ error: 'A foglalás megváltozott. Töltsd újra az időpontokat.', code: 'APPOINTMENT_CHANGED' }, { status: 409 });
    }

    if (auth.role === 'fogpótlástanász' && appointment.time_slot_user_email !== auth.email) {
      return NextResponse.json(
        { error: 'Nincs jogosultsága ezt az időpontot lemondani' },
        { status: 403 }
      );
    }

    const startTime = new Date(appointment.start_time);
    if (!canCancelAppointment({
      startTime, appointmentStatus: appointment.appointment_status,
      approvalStatus: appointment.approval_status, recordedAt: appointment.recorded_at,
    })) {
      return NextResponse.json({ error: 'Csak nyitott, jövőbeli foglalás mondható le.', code: 'APPOINTMENT_NOT_OPEN' }, { status: 409 });
    }

    // Start transaction
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      if (!await lockOpenVisit(client, appointment)) {
        await client.query('ROLLBACK');
        return NextResponse.json({ error: 'Az időpont megváltozott. Frissítse a listát.' }, { status: 409 });
      }
      // A lemondott/törölt recall-időpont feladata újra foglalhatóvá válik.
      await client.query(
        `UPDATE episode_tasks
            SET appointment_id = NULL, completed_at = NULL
          WHERE appointment_id = $1 AND task_type = 'recall_due'`,
        [id]
      );
      // A törölt foglalás munkafázis-kötése: a fázis visszanyílik (pending) és
      // elengedi az appointment_id linket — enélkül a fázis „scheduled"
      // maradna egy már nem létező foglaláshoz láncolva
      // (EWP_DANGLING_APPOINTMENT_LINK), és a terv nem mutatná újra
      // foglalhatónak. Ugyanaz a helper, mint a státusz-lemondásnál.
      if (appointment.episode_id) {
        const ewp = await findEwpForAppointmentRevert(client, {
          episodeId: appointment.episode_id,
          stepCode: appointment.step_code ?? null,
          workPhaseId: appointment.work_phase_id ?? null,
          appointmentId: id,
        });
        if (
          ewp &&
          ewp.appointmentId === id &&
          ewp.status === 'scheduled'
        ) {
          await revertWorkPhaseLinkToPending(client, {
            ewpId: ewp.id,
            episodeId: appointment.episode_id,
            oldEwpStatus: ewp.status,
            changedBy: auth.email ?? auth.userId ?? 'unknown',
            reasonText: `appointment ${id} törölve (lemondás) — fázis visszanyitva`,
          });
        }
      }
      // Delete the appointment
      await client.query('DELETE FROM appointments WHERE id = $1', [id]);

      // Update time slot status and state back to available/free
      await client.query(
        `UPDATE available_time_slots SET status = 'available', state = 'free' WHERE id = $1`,
        [appointment.time_slot_id]
      );

      // If this was a conditional appointment (pending), also free any alternative time slots
      if (appointment.approval_status === 'pending' && appointment.alternative_time_slot_ids) {
        const alternativeIds = Array.isArray(appointment.alternative_time_slot_ids) 
          ? appointment.alternative_time_slot_ids 
          : (appointment.alternative_time_slot_ids ? [appointment.alternative_time_slot_ids] : []);
        
        if (alternativeIds.length > 0) {
          const validIds = alternativeIds.filter((id: any) => id && typeof id === 'string');
          if (validIds.length > 0) {
            await client.query(
              `UPDATE available_time_slots SET status = 'available', state = 'free' WHERE id = ANY($1::uuid[])`,
              [validIds]
            );
          }
        }
      }

      // Expire linked slot_intent so "Összes szükséges időpont lefoglalása" can recreate it
      if (appointment.slot_intent_id) {
        await client.query(
          `UPDATE slot_intents SET state = 'expired', updated_at = CURRENT_TIMESTAMP WHERE id = $1 AND state = 'converted'`,
          [appointment.slot_intent_id]
        );
      }
      if (appointment.episode_id) {
        await client.query(
          `INSERT INTO scheduling_events (entity_type, entity_id, event_type) VALUES ('episode', $1, 'REPROJECT_INTENTS')`,
          [appointment.episode_id]
        );
      }

      await client.query('COMMIT');

      const [dentist, patient] = await Promise.all([
        trackNotification(appointment.dentist_email ? onSkipped =>
          sendAppointmentCancellationNotification(
            appointment.dentist_email, appointment.patient_name, appointment.patient_taj,
            startTime, auth.email, null, onSkipped,
          ) : null),
        trackNotification(appointment.patient_email?.trim() ? onSkipped =>
          sendAppointmentCancellationNotificationToPatient(
            appointment.patient_email, appointment.patient_name, startTime,
            appointment.dentist_email, appointment.patient_id, onSkipped,
          ) : null),
          releaseGoogleCalendarEventForCancelledSlot(pool, {
            timeSlotId: appointment.time_slot_id,
            timeSlotUserId: appointment.time_slot_user_id,
            googleCalendarEventId: appointment.google_calendar_event_id,
            timeSlotSource: appointment.time_slot_source,
            startTime,
            logPrefix: '[Appointment Cancellation]',
            freedDescription: 'Szabad időpont (lemondás után felszabadult)',
          }),
      ]);

      await logActivity(req, auth.email, 'appointment_cancelled', `Appointment ${id}: ${appointment.patient_name || 'N/A'}, time: ${startTime.toISOString()}`);

      const notifications = await withMailRetries(client, auth, { dentist, patient }, {
        kind: 'cancel', appointmentId: id, slotId: appointment.time_slot_id, patientId: appointment.patient_id,
        dentistId: appointment.time_slot_user_id, dentistEmail: appointment.dentist_email,
        patientEmail: appointment.patient_email, oldStart: startTime,
      });
      return NextResponse.json({ success: true, notifications });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
});
