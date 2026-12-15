import { canDownloadCalendar } from '@/lib/appointment-actions';
import { NextResponse } from 'next/server';
import { getDbPool } from '@/lib/db';
import { authedHandler } from '@/lib/api/route-handler';
import { generateIcsFile } from '@/lib/calendar';

export const dynamic = 'force-dynamic';

export const GET = authedHandler(async (req, { auth, params }) => {
  const { id } = params;
  const pool = getDbPool();

  const appointmentResult = await pool.query(
    `SELECT 
      a.id,
      a.patient_id,
      a.time_slot_id,
      a.created_by,
      a.dentist_email,
      a.duration_minutes, a.appointment_status, a.approval_status,
      ats.start_time, ats.status, (p.halal_datum IS NOT NULL) AS patient_deceased,
      hr.recorded_at
    FROM appointments a
    JOIN available_time_slots ats ON a.time_slot_id = ats.id
    JOIN patients p ON p.id = a.patient_id
    LEFT JOIN retrospective_appointment_records hr ON hr.appointment_id=a.id
    WHERE a.id = $1`,
    [id]
  );

  if (appointmentResult.rows.length === 0) {
    return NextResponse.json(
      { error: 'Foglalás nem található' },
      { status: 404 }
    );
  }

  const appointment = appointmentResult.rows[0];

  if (!canDownloadCalendar({
    startTime: appointment.start_time,
    appointmentStatus: appointment.appointment_status,
    approvalStatus: appointment.approval_status,
    recordedAt: appointment.recorded_at,
    patientDeceased: appointment.patient_deceased, slotStatus: appointment.status,
  })) {
    return NextResponse.json({ error: 'Csak megerősített, jövőbeli foglalás tölthető le.' }, { status: 409 });
  }

  const icsFile = await generateIcsFile({
    patientName: null,
    patientTaj: null,
    startTime: new Date(appointment.start_time),
    durationMinutes: appointment.duration_minutes,
    surgeonName: appointment.created_by,
    dentistName: appointment.dentist_email || 'Fogpótlástanász',
  });

  return new NextResponse(icsFile.toString('utf-8'), {
    headers: {
      'Content-Type': 'text/calendar',
      'Cache-Control': 'private, no-store',
      'Content-Disposition': `attachment; filename="appointment-${id}.ics"`,
    },
  });
});
