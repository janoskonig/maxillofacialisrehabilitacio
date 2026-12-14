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
      a.duration_minutes,
      ats.start_time,
      hr.time_precision,hr.occurred_on::text AS occurred_on,
      p.nev as patient_name,
      p.taj as patient_taj
    FROM appointments a
    JOIN available_time_slots ats ON a.time_slot_id = ats.id
    JOIN patients p ON a.patient_id = p.id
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

  const icsFile = await generateIcsFile({
    patientName: appointment.patient_name,
    patientTaj: appointment.patient_taj,
    startTime: new Date(appointment.start_time),
    durationMinutes: appointment.duration_minutes,
    surgeonName: appointment.created_by,
    dentistName: appointment.dentist_email || 'Fogpótlástanász',
    dayOnly: appointment.time_precision==='day'?appointment.occurred_on:undefined,
  });

  return new NextResponse(icsFile.toString('utf-8'), {
    headers: {
      'Content-Type': 'text/calendar',
      'Content-Disposition': `attachment; filename="appointment-${id}.ics"`,
    },
  });
});
