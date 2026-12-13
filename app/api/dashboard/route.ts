import { NextRequest, NextResponse } from 'next/server';
import { getDbPool } from '@/lib/db';
import { authedHandler } from '@/lib/api/route-handler';
import { fetchQualitySummary } from '@/lib/research-registry/quality-summary';
import { TODAYS_APPOINTMENTS_QUERY } from '@/lib/queries/todays-appointments';

export const dynamic = 'force-dynamic';

export const GET = authedHandler(async (req, { auth }) => {
  const pool = getDbPool();
  const now = new Date();
  const compact = req.nextUrl.searchParams.get('compact') === '1';

  const [nextAppointmentsResult, pendingAppointmentsResult, newRegistrationsResult, qualitySummary] =
    await Promise.all([
    compact ? Promise.resolve({ rows: [] }) : pool.query(
      TODAYS_APPOINTMENTS_QUERY,
      [now.toLocaleDateString('sv-SE', { timeZone: 'Europe/Budapest' })]
    ),
    pool.query(
      `SELECT 
        a.id,
        a.patient_id as "patientId",
        ats.start_time as "startTime",
        a.previous_start_time AS "previousStartTime",
        p.nev as "patientName",
        p.taj as "patientTaj",
        ats.cim,
        ats.teremszam,
        a.created_by as "createdBy",
        a.dentist_email as "dentistEmail",
        u.doktor_neve as "dentistName"
      FROM appointments a
      JOIN available_time_slots ats ON a.time_slot_id = ats.id
      JOIN patients p ON a.patient_id = p.id
      LEFT JOIN users u ON a.dentist_email = u.email
      WHERE a.approval_status = 'pending'
      AND ats.start_time >= NOW()
      ORDER BY ats.start_time ASC`
    ),
    compact ? Promise.resolve({ rows: [] }) : pool.query(
      `SELECT 
        p.id,
        p.nev,
        p.taj,
        p.email,
        p.telefonszam,
        p.szuletesi_datum,
        p.nem,
        p.cim,
        p.varos,
        p.iranyitoszam,
        r.beutalo_orvos,
        r.beutalo_indokolas,
        p.created_at,
        p.created_by
      FROM patients p
      LEFT JOIN patient_referral r ON r.patient_id = p.id
      WHERE p.kezeleoorvos_user_id IS NULL
        AND (p.kezeleoorvos IS NULL OR p.kezeleoorvos = '')
        AND p.created_by IS NULL
      ORDER BY p.created_at ASC`
    ),
    compact ? null : fetchQualitySummary(pool),
  ]);

  const tasks = compact ? (await pool.query(
    `SELECT t.id, t.title, t.due_at AS "dueAt", p.nev AS "patientName", t.patient_id AS "patientId"
     FROM user_tasks t LEFT JOIN patients p ON p.id = t.patient_id
     WHERE t.assignee_kind = 'staff' AND t.assignee_user_id = $1 AND t.status = 'open'
     ORDER BY t.due_at NULLS LAST, (t.viewed_at IS NULL) DESC, t.created_at DESC LIMIT 3`,
    [auth.userId]
  )).rows : undefined;
  return NextResponse.json({
    tasks,
    nextAppointments: nextAppointmentsResult.rows,
    pendingAppointments: pendingAppointmentsResult.rows,
    newRegistrations: newRegistrationsResult.rows,
    qualitySummary: qualitySummary?.enabled ? qualitySummary : null,
  });
});
