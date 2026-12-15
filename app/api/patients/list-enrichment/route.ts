import { NextResponse } from 'next/server';
import { NEXT_APPOINTMENT_PREDICATE } from '@/lib/queries/patient-next-appointment';
import { getDbPool } from '@/lib/db';
import { authedHandler } from '@/lib/api/route-handler';

export const dynamic = 'force-dynamic';

export const POST = authedHandler(async (req, { auth }) => {
  const body = await req.json();
  const { patientIds } = body;

  if (!Array.isArray(patientIds) || patientIds.length === 0) {
    return NextResponse.json({
      appointments: {},
      opDocuments: {},
      fotoDocuments: {},
      portraitDocumentIds: {},
      stages: {},
    });
  }

  const pool = getDbPool();

  const portraitTagSql = `
    EXISTS (
      SELECT 1 FROM jsonb_array_elements_text(COALESCE(pd.tags, '[]'::jsonb)) AS elem
      WHERE lower(elem) = 'portre'
    )
  `;

  const [appointmentResult, opResult, fotoResult, portraitResult, stagesResult] = await Promise.all([
    pool.query(
      `SELECT
         apt.patient_id as "patientId",
         apt.id,
         apt.dentist_email as "dentistEmail",
         apt.appointment_status as "appointmentStatus",
         apt.completion_notes as "completionNotes",
         apt.is_late as "isLate",
         ats.start_time as "startTime",
         apt.previous_start_time AS "previousStartTime",
         u.doktor_neve as "dentistName"
       FROM appointments apt
       JOIN available_time_slots ats ON apt.time_slot_id = ats.id
       LEFT JOIN users u ON apt.dentist_email = u.email
       WHERE apt.patient_id = ANY($1::uuid[])
         AND ${NEXT_APPOINTMENT_PREDICATE}
       ORDER BY ats.start_time ASC, apt.id ASC`,
      [patientIds]
    ),
    pool.query(
      `SELECT patient_id as "patientId", COUNT(*) as count
       FROM patient_documents
       WHERE patient_id = ANY($1::uuid[])
         AND (tags @> '["orthopantomogram"]'::jsonb OR tags @> '["OP"]'::jsonb
              OR tags::text ILIKE '%orthopantomogram%' OR tags::text ILIKE '%"OP"%')
       GROUP BY patient_id`,
      [patientIds]
    ),
    pool.query(
      `SELECT patient_id as "patientId", COUNT(*) as count
       FROM patient_documents
       WHERE patient_id = ANY($1::uuid[])
         AND (tags @> '["foto"]'::jsonb OR tags::text ILIKE '%"foto"%' OR tags::text ILIKE '%foto%')
       GROUP BY patient_id`,
      [patientIds]
    ),
    pool.query(
      `SELECT DISTINCT ON (patient_id)
         patient_id as "patientId",
         id as "documentId"
       FROM patient_documents pd
       WHERE patient_id = ANY($1::uuid[])
         AND mime_type LIKE 'image/%'
         AND ${portraitTagSql.replace(/\n/g, ' ')}
       ORDER BY patient_id, uploaded_at DESC NULLS LAST, created_at DESC NULLS LAST`,
      [patientIds]
    ),
    (async () => {
      const hasTable = await pool.query(
        `SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'stage_events'`
      );
      if (hasTable.rows.length === 0) return { rows: [], legacy: true };

      const r = await pool.query(
        `SELECT DISTINCT ON (se.patient_id)
           se.patient_id as "patientId",
           se.stage_code as "stageCode",
           se.at as "stageDate",
           se.note as "notes",
           se.episode_id as "episodeId",
           sc.label_hu as "stageLabel"
         FROM stage_events se
         JOIN patient_episodes e ON e.id = se.episode_id
         JOIN stage_catalog sc ON sc.code = se.stage_code AND sc.reason = e.reason
         WHERE se.patient_id = ANY($1::uuid[])
         ORDER BY se.patient_id, se.at DESC`,
        [patientIds]
      );
      return r;
    })(),
  ]);

  // Appointments: pick the next upcoming per patient
  const appointments: Record<string, unknown> = {};
  for (const apt of appointmentResult.rows) {
    if (!appointments[apt.patientId]) {
      appointments[apt.patientId] = {
        id: apt.id,
        startTime: apt.startTime,
        previousStartTime: apt.previousStartTime,
        dentistEmail: apt.dentistEmail,
        dentistName: apt.dentistName,
        appointmentStatus: apt.appointmentStatus,
        completionNotes: apt.completionNotes,
        isLate: apt.isLate,
      };
    }
  }

  // Document counts
  const opDocuments: Record<string, number> = {};
  for (const row of opResult.rows) {
    opDocuments[row.patientId] = parseInt(row.count, 10);
  }
  const fotoDocuments: Record<string, number> = {};
  for (const row of fotoResult.rows) {
    fotoDocuments[row.patientId] = parseInt(row.count, 10);
  }

  const portraitDocumentIds: Record<string, string> = {};
  for (const row of portraitResult.rows) {
    if (row.patientId && row.documentId) {
      portraitDocumentIds[row.patientId] = row.documentId;
    }
  }

  // Stages
  const stages: Record<string, unknown> = {};
  for (const row of stagesResult.rows) {
    stages[row.patientId] = {
      stage: row.stageCode ?? '',
      stageDate: row.stageDate?.toISOString?.() ?? undefined,
      notes: row.notes ?? undefined,
      stageLabel: row.stageLabel ?? undefined,
      episodeId: row.episodeId ?? undefined,
    };
  }

  // Legacy fallback for patients not in stage_events
  const missingStageIds = patientIds.filter((id: string) => !stages[id]);
  if (missingStageIds.length > 0) {
    try {
      const legacyResult = await pool.query(
        `SELECT patient_id as "patientId", episode_id as "episodeId", stage, stage_date as "stageDate", notes
         FROM patient_current_stage
         WHERE patient_id = ANY($1::uuid[])`,
        [missingStageIds]
      );
      for (const row of legacyResult.rows) {
        if (!stages[row.patientId]) {
          stages[row.patientId] = {
            stage: row.stage ?? '',
            stageDate: row.stageDate?.toISOString?.() ?? undefined,
            notes: row.notes ?? undefined,
            episodeId: row.episodeId ?? undefined,
          };
        }
      }
    } catch {
      // patient_current_stage may not exist
    }
  }

  return NextResponse.json({ appointments, opDocuments, fotoDocuments, portraitDocumentIds, stages });
});
