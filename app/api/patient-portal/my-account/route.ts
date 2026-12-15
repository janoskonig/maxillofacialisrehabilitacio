import { NextResponse } from 'next/server';
import { disconnectUserSockets } from '@/lib/socket-server';
import { isCrossOriginPortalPost } from '@/lib/patient-portal-session';
import { getDbPool } from '@/lib/db';
import { verifyPatientPortalSession, clearPatientPortalSession, getPatientPortalSessionInfo } from '@/lib/patient-portal-server';
import { apiHandler } from '@/lib/api/route-handler';
import { writeAuditEvent } from '@/lib/research-registry/audit-events';
import { logger } from '@/lib/logger';

export const dynamic = 'force-dynamic';

/**
 * GET - Retrieve account info with deletion eligibility
 */
export const GET = apiHandler(async (req) => {
  const patientId = await verifyPatientPortalSession(req);

  if (!patientId) {
    return NextResponse.json(
      { error: 'Bejelentkezés szükséges' },
      { status: 401 }
    );
  }

  const pool = getDbPool();

  const patientResult = await pool.query(
    `SELECT p.id, p.nev, p.taj, p.email, p.created_at,
            (SELECT COUNT(*) FROM appointments a 
             JOIN available_time_slots ats ON a.time_slot_id = ats.id 
             WHERE a.patient_id = p.id AND ats.start_time > NOW()
               AND a.appointment_status IS NULL
               AND a.approval_status IS DISTINCT FROM 'rejected') as upcoming_appointments
     FROM patients p WHERE p.id = $1`,
    [patientId]
  );

  if (patientResult.rows.length === 0) {
    return NextResponse.json({ error: 'Beteg nem található' }, { status: 404 });
  }

  const patient = patientResult.rows[0];

  return NextResponse.json({
    canDelete: true,
    upcomingAppointments: parseInt(patient.upcoming_appointments, 10),
    retentionNotice: 'A fiók törlése után a betegkarton és az ellátások dokumentációja megmarad.',
  });
});

/**
 * DELETE - Self-service account deletion (GDPR Art. 17)
 * Marks patient data as restricted and clears portal session.
 * Medical records are retained per Hungarian law but processing is restricted.
 */
export const DELETE = apiHandler(async (req) => {
  if (isCrossOriginPortalPost(req)) {
    return NextResponse.json({ error: 'Érvénytelen kérés' }, { status: 403 });
  }
  const session = await getPatientPortalSessionInfo(req);
  if (session?.impersonatedBy) {
    return NextResponse.json({ error: 'Csak a páciens törölheti a fiókját.' }, { status: 403 });
  }
  const patientId = session?.patientId;

  if (!patientId) {
    return NextResponse.json(
      { error: 'Bejelentkezés szükséges' },
      { status: 401 }
    );
  }

  const body = await req.json().catch(() => ({}));
  const { confirmDeletion } = body as { confirmDeletion?: boolean };

  if (confirmDeletion !== true) {
    return NextResponse.json(
      { error: 'A törlés megerősítése szükséges' },
      { status: 400 }
    );
  }

  const pool = getDbPool();

  try {
    const patientResult = await pool.query(
      'SELECT id, nev, taj, email FROM patients WHERE id = $1',
      [patientId]
    );

    if (patientResult.rows.length === 0) {
      return NextResponse.json({ error: 'Beteg nem található' }, { status: 404 });
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      // Cancel upcoming appointments and free time slots
      const appointmentResult = await client.query(
        `SELECT a.id, a.time_slot_id, a.slot_intent_id
         FROM appointments a
         JOIN available_time_slots ats ON a.time_slot_id = ats.id
         WHERE a.patient_id = $1 AND ats.start_time > NOW()
           AND a.appointment_status IS NULL
           AND a.approval_status IS DISTINCT FROM 'rejected'
         FOR UPDATE OF a, ats`,
        [patientId]
      );

      for (const appointment of appointmentResult.rows) {
        // Keep the appointment history and plan audit trail, as for individual cancellations.
        await client.query(
          `UPDATE appointments SET appointment_status = 'cancelled_by_patient',
             completion_notes = 'Páciensportál-fiók törlése', slot_intent_id = NULL,
             approval_token = NULL, hold_expires_at = NULL WHERE id = $1`,
          [appointment.id]
        );
        if (appointment.slot_intent_id) {
          await client.query(
            `UPDATE slot_intents SET state = 'expired', updated_at = NOW()
               WHERE id = $1 AND state = 'converted'`, [appointment.slot_intent_id]
          );
        }
        await client.query(
          `UPDATE available_time_slots SET status = 'available', state = 'free' WHERE id = $1`,
          [appointment.time_slot_id]
        );
      }

      // Anonymize contact data (retain medical records per Hungarian law)
      await client.query(
        `UPDATE patients SET
          email = NULL,
          telefonszam = NULL,
          cim = NULL,
          varos = NULL,
          iranyitoszam = NULL,
          intake_status = 'DELETED',
          updated_at = CURRENT_TIMESTAMP
        WHERE id = $1`,
        [patientId]
      );

      // Delete patient portal tokens
      await client.query(
        'DELETE FROM patient_portal_tokens WHERE patient_id = $1',
        [patientId]
      );

      // Record consent withdrawal
      await client.query(
        `UPDATE gdpr_consents SET withdrawn_at = CURRENT_TIMESTAMP
         WHERE patient_id = $1 AND withdrawn_at IS NULL`,
        [patientId]
      );

      // Append-only audit record of the self-service deletion (Art. 17 trail).
      await writeAuditEvent(client, {
        entityType: 'patient',
        entityId: patientId,
        action: 'patient_self_deletion',
        actorId: `patient:${patientId}`,
        reason: 'GDPR Art. 17 self-service account deletion',
        oldState: { intakeStatus: 'active' },
        newState: { intakeStatus: 'DELETED', contactDataAnonymized: true },
      });

      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }

    disconnectUserSockets(patientId);
    // Clear the portal session cookie
    await clearPatientPortalSession().catch(error => logger.error('Portal cookie could not be cleared after deletion:', error));

    logger.info(`Patient self-service deletion completed for patient ${patientId}`);

    return NextResponse.json({
      success: true,
      message: 'A portálfiókot töröltük. A betegkarton és a korábbi ellátások dokumentációja megmaradt.',
    });
  } catch (error) {
    logger.error('Error during patient self-service deletion:', error);
    return NextResponse.json(
      { error: 'A fiók törlése nem sikerült. Próbálja újra, vagy kérje a rendelő segítségét.' },
      { status: 500 }
    );
  }
});
