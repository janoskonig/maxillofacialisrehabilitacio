import { withMailRetries } from '@/lib/appointment-notification-retry';
import { trackNotification } from '@/lib/appointment-notifications';
import { isAppointmentType } from '@/lib/appointment-constants';
import { NextRequest, NextResponse } from 'next/server';
import { getDbPool } from '@/lib/db';
import { roleHandler } from '@/lib/api/route-handler';
import { sendConditionalAppointmentRequestToPatient, sendConditionalAppointmentNotificationToAdmin } from '@/lib/email';
import { translateUniqueViolation } from '@/lib/appointment-constraint-errors';
import { purgeCancelledAppointmentsOnSlot } from '@/lib/appointment-slot-release';
import { logger } from '@/lib/logger';
import { randomBytes } from 'crypto';

/**
 * Create a pending appointment (admin only)
 * This creates an appointment that requires patient approval via email
 */
export const dynamic = 'force-dynamic';

export const POST = roleHandler(['admin'], async (req, { auth }) => {
  const body = await req.json();
  const { patientId, timeSlotId, alternativeTimeSlotIds, appointmentType } = body;

  if (appointmentType != null && !isAppointmentType(appointmentType)) {
    return NextResponse.json({ error: 'Érvénytelen időponttípus.' }, { status: 400 });
  }
  if (!patientId || !timeSlotId) {
    return NextResponse.json(
      { error: 'Beteg ID és időpont ID megadása kötelező' },
      { status: 400 }
    );
  }

  const alternativeIds = Array.isArray(alternativeTimeSlotIds) 
    ? alternativeTimeSlotIds.filter((id: string) => id && id.trim() !== '')
    : [];

  const pool = getDbPool();

  const patientResult = await pool.query(
    'SELECT id, nev, taj, email, nem, halal_datum FROM patients WHERE id = $1',
    [patientId]
  );

  if (patientResult.rows.length === 0) {
    return NextResponse.json(
      { error: 'Beteg nem található' },
      { status: 404 }
    );
  }

  const patient = patientResult.rows[0];
  const closedPatient = () => NextResponse.json({
    error: 'Elhunyt betegnek nem küldhető időpontajánlat.', code: 'PATIENT_DECEASED',
  }, { status: 409 });
  if (patient.halal_datum != null) return closedPatient();

  if (!patient.email || patient.email.trim() === '') {
    return NextResponse.json(
      { error: 'A betegnek email címe szükséges a feltételes időpontválasztáshoz' },
      { status: 400 }
    );
  }

  const timeSlotResult = await pool.query(
    `SELECT ats.*, u.email as dentist_email, u.id as dentist_user_id, u.doktor_neve
     FROM available_time_slots ats
     JOIN users u ON ats.user_id = u.id
     WHERE ats.id = $1`,
    [timeSlotId]
  );

  if (timeSlotResult.rows.length === 0) {
    return NextResponse.json(
      { error: 'Időpont nem található' },
      { status: 404 }
    );
  }

  const timeSlot = timeSlotResult.rows[0];

  if (timeSlot.status !== 'available') {
    return NextResponse.json(
      { error: 'Ez az időpont már le van foglalva' },
      { status: 400 }
    );
  }

  const startTime = new Date(timeSlot.start_time);
  if (startTime <= new Date()) {
    return NextResponse.json(
      { error: 'Csak jövőbeli időpontot lehet lefoglalni' },
      { status: 400 }
    );
  }

  if (alternativeIds.length > 0) {
    const alternativeSlotsResult = await pool.query(
      `SELECT ats.id, ats.status, ats.start_time
       FROM available_time_slots ats
       WHERE ats.id = ANY($1::uuid[])`,
      [alternativeIds]
    );

    if (alternativeSlotsResult.rows.length !== alternativeIds.length) {
      return NextResponse.json(
        { error: 'Egy vagy több alternatív időpont nem található' },
        { status: 400 }
      );
    }

    const unavailableAlternatives = alternativeSlotsResult.rows.filter(
      (slot: { status: string; start_time: Date }) => slot.status !== 'available'
    );
    if (unavailableAlternatives.length > 0) {
      return NextResponse.json(
        { error: 'Egy vagy több alternatív időpont már le van foglalva' },
        { status: 400 }
      );
    }

    const pastAlternatives = alternativeSlotsResult.rows.filter(
      (slot: { start_time: Date }) => new Date(slot.start_time) <= new Date()
    );
    if (pastAlternatives.length > 0) {
      return NextResponse.json(
        { error: 'Egy vagy több alternatív időpont már elmúlt' },
        { status: 400 }
      );
    }
  }

  const approvalToken = randomBytes(32).toString('hex');

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const currentPatient = await client.query(
      'SELECT halal_datum, email FROM patients WHERE id = $1 FOR SHARE', [patientId],
    );
    if (!currentPatient.rows.length || currentPatient.rows[0].halal_datum != null ||
        currentPatient.rows[0].email !== patient.email) {
      await client.query('ROLLBACK');
      if (currentPatient.rows[0]?.halal_datum != null) return closedPatient();
      return NextResponse.json({ error: 'A beteg adatai megváltoztak. Frissítse az adatlapot.' }, { status: 409 });
    }

    // Re-lock the slot inside the transaction and re-check its canonical `state`
    // (not just the legacy `status`) to prevent a concurrent booking from racing
    // in between the pre-check above and the INSERT below.
    const lockedSlot = await client.query(
      `SELECT s.id,s.state,s.status,s.user_id,s.start_time,s.cim,s.teremszam,u.active
         FROM available_time_slots s JOIN users u ON u.id=s.user_id
        WHERE s.id = $1 FOR UPDATE OF s`,
      [timeSlotId],
    );
    if (lockedSlot.rows.length === 0) {
      await client.query('ROLLBACK');
      return NextResponse.json({ error: 'Időpont nem található' }, { status: 404 });
    }
    const locked = lockedSlot.rows[0];
    if ((locked.state ?? 'free') !== 'free' || locked.status !== 'available') {
      await client.query('ROLLBACK');
      return NextResponse.json(
        { error: 'Ezt az időpontot időközben más foglalta le.', code: 'SLOT_ALREADY_BOOKED' },
        { status: 409 },
      );
    }

    if (!locked.active || locked.user_id !== timeSlot.user_id ||
        +new Date(locked.start_time) !== +startTime || startTime.getTime() <= Date.now() ||
        locked.cim !== timeSlot.cim || locked.teremszam !== timeSlot.teremszam) {
      await client.query('ROLLBACK');
      return NextResponse.json({ error: 'Az időpont adatai megváltoztak. Kérjük, válasszon újra.' }, { status: 409 });
    }

    // A slot szabad, de egy korábbi, lemondott foglalás sora még rajta lehet
    // (UNIQUE time_slot_id) — az INSERT előtt el kell takarítani.
    await purgeCancelledAppointmentsOnSlot(client, timeSlotId, { changedBy: auth.email });

    const alternativeIdsJson = JSON.stringify(alternativeIds);
    const appointmentResult = await client.query(
      `INSERT INTO appointments (patient_id, time_slot_id, created_by, dentist_email, approval_status, approval_token, alternative_time_slot_ids, current_alternative_index, appointment_type)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, NULL, $8)
       RETURNING 
         id,
         patient_id as "patientId",
         time_slot_id as "timeSlotId",
         created_by as "createdBy",
         dentist_email as "dentistEmail",
         approval_status as "approvalStatus",
         alternative_time_slot_ids as "alternativeTimeSlotIds",
         current_alternative_index as "currentAlternativeIndex",
         appointment_type as "appointmentType",
         created_at as "createdAt"`,
      [patientId, timeSlotId, auth.email, timeSlot.dentist_email, 'pending', approvalToken, alternativeIdsJson, appointmentType || null]
    );

    const appointment = appointmentResult.rows[0];

    // Keep legacy `status` and canonical `state` in sync (the booking paths only
    // consume slots where `state='free'`, so leaving `state` stale would diverge).
    await client.query(
      "UPDATE available_time_slots SET status = 'booked', state = 'booked' WHERE id = $1",
      [timeSlotId]
    );

    await client.query('COMMIT');

    const baseUrl = process.env.NEXT_PUBLIC_BASE_URL || (req.headers.get('origin') || 'http://localhost:3000');
    const dentistFullName = timeSlot.doktor_neve || timeSlot.dentist_email;
    const patientMail = trackNotification(onSkipped => sendConditionalAppointmentRequestToPatient(
      patient.email, patient.nev, patient.nem, startTime, dentistFullName, approvalToken,
      baseUrl, patientId, [], timeSlot.cim, timeSlot.teremszam, false, onSkipped,
    ));
    // Digest preparation happens after commit and must not turn a booked slot
    // into an apparent failure that invites a second booking.
    try {
      const adminResult = await pool.query(
        'SELECT email FROM users WHERE role = $1 AND active = true',
        ['admin']
      );
      const adminEmails = adminResult.rows.map((row: { email: string }) => row.email);

      let alternativeSlots: Array<{ id: string; startTime: Date; cim: string | null; teremszam: string | null }> = [];
      if (alternativeIds.length > 0) {
        const altSlotsResult = await pool.query(
          `SELECT ats.id, ats.start_time, ats.cim, ats.teremszam
           FROM available_time_slots ats
           WHERE ats.id = ANY($1::uuid[])
           ORDER BY ats.start_time ASC`,
          [alternativeIds]
        );
        alternativeSlots = altSlotsResult.rows.map((row: any) => ({
          id: row.id,
          startTime: new Date(row.start_time),
          cim: row.cim,
          teremszam: row.teremszam,
        }));
      }

      if (adminEmails.length > 0) {
        await sendConditionalAppointmentNotificationToAdmin(
          adminEmails, patient.nev, patient.taj, patient.email, startTime, dentistFullName,
          timeSlot.cim, timeSlot.teremszam, alternativeSlots, auth.email,
        );
      }
    } catch (error) {
      logger.error('Failed to queue conditional appointment admin notification:', error);
    }

    return NextResponse.json({ 
      appointment,
      notifications: await withMailRetries(client, auth, { patient: await patientMail }, {
        kind: 'offer', appointmentId: appointment.id, slotId: timeSlotId, patientId,
        dentistId: timeSlot.user_id, patientEmail: patient.email, newStart: startTime, approvalToken,
      }),
      message: 'Az időpontajánlat elkészült.'
    }, { status: 201 });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    // A concurrent booking that beats us to the UNIQUE(time_slot_id) constraint
    // surfaces as a friendly 409 instead of a raw 500.
    const translated = translateUniqueViolation(error);
    if (translated) {
      return NextResponse.json(
        { error: translated.error, code: translated.code, hint: translated.hint },
        { status: translated.status },
      );
    }
    throw error;
  } finally {
    client.release();
  }
});
