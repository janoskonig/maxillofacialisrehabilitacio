import { expectedSlotSchema } from '@/lib/flow-booking-checks';
import { NextRequest, NextResponse } from 'next/server';
import { VISIT_PHASES_SQL } from '@/lib/queries/todays-appointments';
import { isValidUUID } from '@/lib/validation';
import { getDbPool } from '@/lib/db';
import { authedHandler, roleHandler } from '@/lib/api/route-handler';
import { logger } from '@/lib/logger';
import { createAppointment, sendAppointmentNotifications } from '@/lib/appointment-service';
import { recomputeKezeleoorvosSilent } from '@/lib/recompute-kezeleoorvos';
import { planSlideChanged, slidePlanOntoAppointmentsTx } from '@/lib/visit-appointment-sync';
import { projectRemainingSteps } from '@/lib/slot-intent-projector';

export const dynamic = 'force-dynamic';

export const GET = authedHandler(async (req, { auth }) => {
  const pool = getDbPool();

  const searchParams = req.nextUrl.searchParams;
  const page = parseInt(searchParams.get('page') || '1', 10);
  const limit = parseInt(searchParams.get('limit') || '50', 10);
  const offset = (page - 1) * limit;
  const patientId = searchParams.get('patientId');

  // A chart deep link is scoped to the patient as well as the appointment.
  // Never substitute another appointment from the patient's paginated history.
  const appointmentId = searchParams.get('appointmentId');
  if (appointmentId !== null) {
    if (!isValidUUID(patientId) || !isValidUUID(appointmentId)) {
      return NextResponse.json({error: 'Érvénytelen időpont vagy beteg.'}, { status: 400 });
    }
    const selected = await pool.query(`
      SELECT a.id, a.patient_id AS "patientId", a.episode_id AS "episodeId",
        ats.start_time AS "startTime", a.previous_start_time AS "previousStartTime",
        a.duration_minutes AS "durationMinutes",
        hr.time_precision AS "timePrecision", a.appointment_type AS "appointmentType",
        a.type_label AS "typeLabel", sc.label_hu AS "stepLabel", ${VISIT_PHASES_SQL}
      FROM appointments a
      JOIN available_time_slots ats ON ats.id = a.time_slot_id
      LEFT JOIN retrospective_appointment_records hr ON hr.appointment_id = a.id
      LEFT JOIN work_phase_catalog sc ON sc.work_phase_code = a.step_code AND sc.is_active
      WHERE a.patient_id = $1 AND a.id = $2
        AND (a.episode_id IS NULL OR EXISTS (
          SELECT 1 FROM patient_episodes ep WHERE ep.id = a.episode_id AND ep.patient_id = a.patient_id
        ))
    `, [patientId, appointmentId]);
    return NextResponse.json({appointments: selected.rows}, {headers: {'Cache-Control':'private, no-store'}});
  }

  let whereClause = '';
  const queryParams: unknown[] = [];
  let paramIndex = 1;

  if (patientId) {
    whereClause = `WHERE a.patient_id = $${paramIndex}`;
    queryParams.push(patientId);
    paramIndex++;
  }

  const offersOnly = searchParams.get('offersOnly') === 'true';
  if (offersOnly) {
    whereClause += (whereClause ? ' AND ' : 'WHERE ') + 'a.approval_status IS NOT NULL';
  }

  const countQuery = `
    SELECT COUNT(*) as total
    FROM appointments a
    JOIN available_time_slots ats ON a.time_slot_id = ats.id
    JOIN patients p ON a.patient_id = p.id
    LEFT JOIN users u ON a.dentist_email = u.email
    ${whereClause}
  `;
  const countResult = await pool.query(countQuery, queryParams);

  const query = `
    SELECT 
      a.id,
      a.xmin::text as "rowVersion",
      a.patient_id as "patientId",
      a.episode_id as "episodeId",
      a.time_slot_id as "timeSlotId",
      a.created_by as "createdBy",
      a.dentist_email as "dentistEmail",
      u.doktor_neve as "dentistName",
      a.created_at as "createdAt",
      hr.time_precision AS "timePrecision",hr.occurred_on::text AS "occurredOn",
      hr.recorded_at AS "recordedAt",hr.source AS "clinicalSource",recorder.email AS "recordedBy",
      a.approved_at as "approvedAt",
      a.approval_status as "approvalStatus",
      a.approval_token as "approvalToken",
      a.appointment_status as "appointmentStatus",
      a.completion_notes as "completionNotes",
      a.is_late as "isLate",
      a.appointment_type as "appointmentType",
      a.type_label AS "typeLabel",
      a.duration_minutes as "durationMinutes",
      EXISTS (SELECT 1 FROM episode_tasks et WHERE et.appointment_id = a.id AND et.task_type = 'recall_due') AS "isRecallLinked",
      a.step_code as "stepCode",
      a.step_seq as "stepSeq",
      a.work_phase_id as "workPhaseId",
      a.attempt_number as "attemptNumber",
      a.attempt_failed_reason as "attemptFailedReason",
      a.attempt_failed_at as "attemptFailedAt",
      a.pool,
      a.created_via as "createdVia",
      ats.start_time as "startTime",
      a.previous_start_time AS "previousStartTime",
      ats.status,
      ats.cim,
      ats.teremszam,
      ats.source as "timeSlotSource",
      (p.halal_datum IS NOT NULL) AS "patientDeceased",
      p.nev as "patientName",
      p.taj as "patientTaj",
      p.email as "patientEmail",
      sc.label_hu as "stepLabel"
    FROM appointments a
    JOIN available_time_slots ats ON a.time_slot_id = ats.id
    JOIN patients p ON a.patient_id = p.id
    LEFT JOIN users u ON a.dentist_email = u.email
    LEFT JOIN retrospective_appointment_records hr ON hr.appointment_id=a.id
    LEFT JOIN users recorder ON recorder.id=hr.recorded_by
    LEFT JOIN work_phase_catalog sc ON a.step_code = sc.work_phase_code AND sc.is_active = true
    ${whereClause}
    ORDER BY ${offersOnly ? 'a.created_at DESC, a.id DESC' : 'ats.start_time ASC, a.id ASC'}
    LIMIT $${paramIndex} OFFSET $${paramIndex + 1}
  `;
  queryParams.push(limit.toString(), offset.toString());

  const result = await pool.query(query, queryParams);
  
  const total = parseInt(countResult.rows[0].total, 10);
  const totalPages = Math.ceil(total / limit);
  
  return NextResponse.json({ 
    appointments: result.rows,
    pagination: {
      page,
      limit,
      total,
      totalPages,
    }
  });
});

export const POST = roleHandler(['beutalo_orvos', 'admin', 'fogpótlástanász'], async (req, { auth }) => {
  if (auth.restrictedView) return NextResponse.json({ error: 'Korlátozott nézetből nem kezelhető időpont.' }, { status: 403 });
  const body = await req.json();
  const {
    patientId,
    timeSlotId,
    cim,
    teremszam,
    appointmentType,
    episodeId,
    pool = 'work',
    overrideReason,
    stepCode,
    createdVia: createdViaParam,
    slotIntentId,
    stepSeq,
    workPhaseId,
    expectedAppointmentId,
    recallTaskId,
  } = body;
  const expectedSlot = expectedSlotSchema.optional().safeParse(body.expectedSlot);
  if (!expectedSlot.success || (body.expectedVisitId !== undefined &&
      (!isValidUUID(body.expectedVisitId) || !workPhaseId || !episodeId || expectedAppointmentId !== null || !expectedSlot.data))) {
    return NextResponse.json({ error: 'Érvénytelen idősáv vagy kezelési alkalom.' }, { status: 400 });
  }
  const bodyRequiresPrecommit = body.requiresPrecommit === true;

  const validCreatedVia = ['worklist', 'patient_form', 'patient_self', 'admin_override', 'surgeon_override', 'migration', 'google_import'] as const;
  const createdVia = typeof createdViaParam === 'string' && validCreatedVia.includes(createdViaParam as (typeof validCreatedVia)[number])
    ? createdViaParam
    : 'worklist';

  if (!patientId || !timeSlotId) {
    return NextResponse.json(
      { error: 'Beteg ID és időpont ID megadása kötelező' },
      { status: 400 }
    );
  }

  if (expectedAppointmentId !== undefined && (
    !episodeId || typeof workPhaseId !== 'string' || !workPhaseId.trim() ||
    (expectedAppointmentId !== null && (typeof expectedAppointmentId !== 'string' || !expectedAppointmentId.trim()))
  )) {
    return NextResponse.json({ error: 'Érvénytelen munkafázis vagy korábbi foglalás.' }, { status: 400 });
  }

  const validPools = ['consult', 'work', 'control'];
  const poolValue = (validPools.includes(pool) ? pool : 'work') as 'consult' | 'work' | 'control';

  const db = getDbPool();

  const patientResult = await db.query(
    'SELECT id, nev, taj, email, nem, created_by, halal_datum FROM patients WHERE id = $1',
    [patientId]
  );

  if (patientResult.rows.length === 0) {
    return NextResponse.json(
      { error: 'Beteg nem található' },
      { status: 404 }
    );
  }

  const patient = patientResult.rows[0];
  if (patient.halal_datum != null) {
    return NextResponse.json({ error: 'Elhunyt betegnek nem foglalható időpont.', code: 'PATIENT_DECEASED' }, { status: 409 });
  }

  if (poolValue === 'work' && !episodeId) {
    return NextResponse.json(
      { error: 'Work pool foglaláshoz epizód ID kötelező (episodeId)', code: 'EPISODE_ID_REQUIRED' },
      { status: 400 }
    );
  }

  const outcome = await createAppointment(db, {
    requireActivePatient: true,
    expectedSlot: expectedSlot.data,
    expectedVisitId: body.expectedVisitId,
    patientId,
    timeSlotId,
    episodeId: episodeId || null,
    appointmentType: appointmentType || null,
    pool: poolValue,
    cim,
    teremszam,
    overrideReason,
    stepCode,
    createdVia,
    slotIntentId,
    stepSeq: typeof stepSeq === 'number' ? stepSeq : null,
    requiresPrecommit: bodyRequiresPrecommit,
    workPhaseId: typeof workPhaseId === 'string' && workPhaseId.length > 0 ? workPhaseId : null,
    expectedAppointmentId,
    recallTaskId: typeof recallTaskId === 'string' && recallTaskId.length > 0 ? recallTaskId : null,
  }, {
    email: auth.email,
    userId: auth.userId,
    role: auth.role,
  });

  if (!outcome.ok) {
    const { error, status, ...rest } = outcome.validationError;
    return NextResponse.json({ error, ...rest }, { status });
  }

  const { appointment, timeSlot, updatedTimeSlot, durationMinutes } = outcome.result;

  // WP-6.5: „a terv rácsúszik a foglalt időpontokra" — a naptárból fázis nélkül
  // foglalt időpontot az epizód első tervezett (időpont nélküli) alkalma kapja;
  // ha nincs ilyen, az időpont maga lesz egy üres, foglalt alkalom. Fázishoz
  // kötött foglalásnál a motor már átadta az alkalomnak, a menet nem ír semmit.
  if (episodeId) {
    try {
      const slide = await slidePlanOntoAppointmentsTx(db, episodeId, auth.email ?? auth.userId ?? 'unknown');
      if (planSlideChanged(slide)) {
        try {
          await projectRemainingSteps(episodeId);
        } catch {
          /* non-blocking */
        }
      }
    } catch (err) {
      logger.error('[appointments POST] a terv rácsúsztatása sikertelen:', err);
    }
  }

  sendAppointmentNotifications(db, {
    appointment,
    patient: { nev: patient.nev, taj: patient.taj, email: patient.email, nem: patient.nem },
    timeSlot,
    updatedTimeSlot,
    durationMinutes,
    bookerEmail: auth.email,
  }).catch((err) => {
    logger.error('Unexpected error in sendAppointmentNotifications:', err);
  });

  // Recompute kezelőorvos: új időpont megváltoztathatja az „A-eset" jelöltet,
  // illetve work-pool foglalásnál az epizód aktiválás is hathat. Fire-and-forget.
  recomputeKezeleoorvosSilent(patientId);

  return NextResponse.json({ appointment }, { status: 201 });
});
