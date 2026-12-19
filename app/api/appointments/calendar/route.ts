import { VISIT_PHASES_SQL } from '@/lib/queries/todays-appointments';
import { NextResponse } from 'next/server';
import { getDbPool } from '@/lib/db';
import { clinicianAvailableSql } from '@/lib/queries/calendar-openings';
import { authedHandler } from '@/lib/api/route-handler';
import { fetchVirtualAppointments } from '@/lib/virtual-appointments-service';

export const dynamic = 'force-dynamic';

/** Extract YYYY-MM-DD in Europe/Budapest from ISO string (avoids UTC date shift) */
function toDateOnlyBudapest(s: string | null): string | null {
  if (!s) return null;
  const d = new Date(s);
  if (isNaN(d.getTime())) return null;
  return d.toLocaleDateString('en-CA', { timeZone: 'Europe/Budapest' }); // YYYY-MM-DD
}

export const GET = authedHandler(async (req, { auth }) => {
  const pool = getDbPool();
  const searchParams = req.nextUrl.searchParams;
  
  // Date range parameters
  const startDate = searchParams.get('startDate');
  const endDate = searchParams.get('endDate');
  const dentistEmail = searchParams.get('dentistEmail');
  const status = searchParams.get('status');
  const includeAvailableSlots = searchParams.get('includeAvailableSlots') === 'true';
  const includeVirtual = searchParams.get('includeVirtual') === 'true';

  // Civil day boundaries use the clinic time zone. Timestamp clients retain
  // their original instants. Both use a half-open [start, end) interval.
  const dayOnly = /^\d{4}-\d{2}-\d{2}$/;
  for (const date of [startDate, endDate]) {
    if (date && (Number.isNaN(Date.parse(date)) ||
      (dayOnly.test(date) && new Date(date).toISOString().slice(0, 10) !== date))) {
      return NextResponse.json({ error: 'Érvénytelen dátum.' }, { status: 400 });
    }
  }
  const boundary = (value: string, index: number) => dayOnly.test(value)
    ? `($${index}::date::timestamp AT TIME ZONE 'Europe/Budapest')`
    : `$${index}`;

  // Build WHERE clause
  const whereConditions: string[] = [];
  const queryParams: unknown[] = [];
  let paramIndex = 1;

  if (startDate) {
    whereConditions.push(`ats.start_time >= ${boundary(startDate, paramIndex)}`);
    queryParams.push(startDate);
    paramIndex++;
  }
  if (endDate) {
    whereConditions.push(`ats.start_time < ${boundary(endDate, paramIndex)}`);
    queryParams.push(endDate);
    paramIndex++;
  }

  // Sebészek (beutalo_orvos) minden időpontot lássanak — ne szűrjünk típus (konzultáció/munka/kontroll) szerint.
  if (dentistEmail) {
    whereConditions.push(`a.dentist_email = $${paramIndex}`);
    queryParams.push(dentistEmail);
    paramIndex++;
  }

  if (status) {
    if (['upcoming', 'late', 'approval_pending', 'rejected'].includes(status)) {
      whereConditions.push(`(a.appointment_status IS NULL OR a.appointment_status = '')`);
      if (status === 'approval_pending' || status === 'rejected') {
        whereConditions.push(`a.approval_status = $${paramIndex++}`);
        queryParams.push(status === 'approval_pending' ? 'pending' : 'rejected');
      } else {
        whereConditions.push(`COALESCE(a.approval_status, 'approved') NOT IN ('pending', 'rejected')`);
        whereConditions.push(status === 'late' ? 'a.is_late IS TRUE' : 'a.is_late IS NOT TRUE');
      }
    } else {
      whereConditions.push(`a.appointment_status = $${paramIndex}`);
      queryParams.push(status);
      paramIndex++;
    }
  }

  const whereClause = whereConditions.length > 0 
    ? `WHERE ${whereConditions.join(' AND ')}`
    : '';

  const appointmentsQuery = `
    SELECT 
      a.id,
      a.episode_id as "episodeId",
      a.duration_minutes as "durationMinutes",
      a.type_label as "typeLabel",
      ${VISIT_PHASES_SQL},
      a.patient_id as "patientId",
      a.work_phase_id as "workPhaseId",
      ats.user_id as "providerId",
      GREATEST(CASE WHEN a.start_time = ats.start_time THEN a.end_time END,
        ats.start_time + make_interval(mins => COALESCE(ats.duration_minutes, a.duration_minutes, 30))) as "endTime",
      a.time_slot_id as "timeSlotId",
      a.created_by as "createdBy",
      a.dentist_email as "dentistEmail",
      a.created_at as "createdAt",
      a.appointment_status as "appointmentStatus",
      a.approval_status as "approvalStatus",
      a.completion_notes as "completionNotes",
      a.is_late as "isLate",
      hr.time_precision AS "timePrecision",hr.occurred_on::text AS "occurredOn",
      hr.recorded_at AS "recordedAt",hr.source AS "clinicalSource",
      a.appointment_type as "appointmentType",
      ats.start_time as "startTime",
      a.previous_start_time AS "previousStartTime",
      ats.status as "slotStatus",
      ats.cim,
      ats.teremszam,
      p.nev as "patientName",
      p.taj as "patientTaj",
      p.email as "patientEmail",
      (p.halal_datum IS NOT NULL) AS "patientDeceased",
      u.doktor_neve as "dentistName"
    FROM appointments a
    JOIN available_time_slots ats ON a.time_slot_id = ats.id
    JOIN patients p ON a.patient_id = p.id
    LEFT JOIN users u ON a.dentist_email = u.email
    LEFT JOIN retrospective_appointment_records hr ON hr.appointment_id=a.id
    ${whereClause}
    ORDER BY ats.start_time ASC
  `;

  const appointmentsResult = await pool.query(appointmentsQuery, queryParams);

  let availableSlots: any[] = [];
  if (includeAvailableSlots) {
    const slotsWhereConditions: string[] = [];
    const slotsQueryParams: unknown[] = [];
    let slotsParamIndex = 1;

    if (startDate) {
      slotsWhereConditions.push(`ats.start_time >= ${boundary(startDate, slotsParamIndex)}`);
      slotsQueryParams.push(startDate);
      slotsParamIndex++;
    }
    if (endDate) {
      slotsWhereConditions.push(`ats.start_time < ${boundary(endDate, slotsParamIndex)}`);
      slotsQueryParams.push(endDate);
      slotsParamIndex++;
    }

    slotsWhereConditions.push(`ats.status = $${slotsParamIndex}`);
    slotsWhereConditions.push(`ats.state = 'free' AND ats.start_time > CURRENT_TIMESTAMP`);
    slotsWhereConditions.push(clinicianAvailableSql());
    slotsQueryParams.push('available');
    slotsParamIndex++;

    if (auth.role === 'fogpótlástanász') {
      slotsWhereConditions.push(`ats.user_id = (SELECT id FROM users WHERE email = $${slotsParamIndex})`);
      slotsQueryParams.push(auth.email);
      slotsParamIndex++;
    }
    if (dentistEmail) {
      slotsWhereConditions.push(`u.email = $${slotsParamIndex++}`);
      slotsQueryParams.push(dentistEmail);
    }

    const slotsWhereClause = slotsWhereConditions.length > 0
      ? `WHERE ${slotsWhereConditions.join(' AND ')}`
      : '';

    const slotsQuery = `
      SELECT 
        ats.id,
        ats.start_time as "startTime",
        ats.duration_minutes as "durationMinutes",
        ats.user_id as "providerId",
        ats.slot_purpose as "slotPurpose",
        ats.updated_at::text AS version,
        EXISTS (SELECT 1 FROM appointments past WHERE past.time_slot_id = ats.id) AS "hasHistory",
        ats.status,
        ats.cim,
        ats.teremszam,
        u.email as "dentistEmail",
        u.doktor_neve as "dentistName"
      FROM available_time_slots ats
      LEFT JOIN users u ON ats.user_id = u.id
      ${slotsWhereClause}
      ORDER BY ats.start_time ASC
    `;

    const slotsResult = await pool.query(slotsQuery, slotsQueryParams);
    availableSlots = slotsResult.rows;
  }

  const appointmentsByDate: Record<string, any[]> = {};
  appointmentsResult.rows.forEach((appointment: any) => {
    const dateKey = toDateOnlyBudapest(appointment.startTime);
    if (!dateKey) return;
    if (!appointmentsByDate[dateKey]) {
      appointmentsByDate[dateKey] = [];
    }
    appointmentsByDate[dateKey].push(appointment);
  });

  const slotsByDate: Record<string, any[]> = {};
  availableSlots.forEach((slot: any) => {
    const dateKey = toDateOnlyBudapest(slot.startTime);
    if (!dateKey) return;
    if (!slotsByDate[dateKey]) {
      slotsByDate[dateKey] = [];
    }
    slotsByDate[dateKey].push(slot);
  });

  let virtualAppointments: any[] = [];
  let virtualAppointmentsByDate: Record<string, any[]> = {};
  if (includeVirtual && startDate && endDate) {
    const rangeStart = toDateOnlyBudapest(startDate);
    const rangeEnd = dayOnly.test(endDate)
      ? toDateOnlyBudapest(new Date(Date.parse(endDate) - 86400000).toISOString())
      : toDateOnlyBudapest(endDate);
    if (rangeStart && rangeEnd && rangeEnd >= rangeStart) {
      const { items } = await fetchVirtualAppointments({
        rangeStartDate: rangeStart,
        rangeEndDate: rangeEnd,
        readyOnly: true,
      });
      virtualAppointments = items;
      items.forEach((v: any) => {
        const startStr = toDateOnlyBudapest(v.windowStartDate);
        const endStr = toDateOnlyBudapest(v.windowEndDate);
        if (!startStr || !endStr) return;
        let current = startStr;
        while (current <= endStr && current <= rangeEnd) {
          if (current >= rangeStart) {
            if (!virtualAppointmentsByDate[current]) virtualAppointmentsByDate[current] = [];
            virtualAppointmentsByDate[current].push(v);
          }
          const nextDate = new Date(current + 'T12:00:00Z');
          nextDate.setUTCDate(nextDate.getUTCDate() + 1);
          current = nextDate.toLocaleDateString('en-CA', { timeZone: 'Europe/Budapest' });
        }
      });
    }
  }

  const response: Record<string, unknown> = {
    appointments: appointmentsResult.rows,
    appointmentsByDate,
    availableSlots,
    slotsByDate,
  };
  if (includeVirtual) {
    response.virtualAppointments = virtualAppointments;
    response.virtualAppointmentsByDate = virtualAppointmentsByDate;
  }

  return NextResponse.json(response, { headers: { 'Cache-Control': 'private, no-store' } });
});
