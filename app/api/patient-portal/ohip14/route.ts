import { NextResponse } from 'next/server';
import { getDbPool } from '@/lib/db';
import { verifyPatientPortalSession } from '@/lib/patient-portal-server';
import { getQuestionnaireReminderOptOut } from '@/lib/questionnaire-reminder-optout';
import { getCurrentEpisodeAndStage, pendingOhipQuestionnaire } from '@/lib/ohip14-stage';
import { apiHandler } from '@/lib/api/route-handler';

export const dynamic = 'force-dynamic';

export const GET = apiHandler(async (req) => {
  const patientId = await verifyPatientPortalSession(req);

  if (!patientId) {
    return NextResponse.json(
      { error: 'Bejelentkezés szükséges' },
      { status: 401 }
    );
  }

  const pool = getDbPool();
  const [current, preference] = await Promise.all([
    getCurrentEpisodeAndStage(pool, patientId),
    getQuestionnaireReminderOptOut(pool, patientId),
  ]);
  const { episodeId, stageCode, deliveryDate } = current;
  // The portal needs completion flags only. Do not fetch answers or scores.
  const result = await pool.query<{ timepoint: string; completedAt: Date }>(
    `SELECT timepoint, completed_at AS "completedAt"
       FROM ohip14_responses
      WHERE patient_id = $1 AND episode_id = $2
      ORDER BY timepoint, completed_at DESC`,
    [patientId, episodeId]
  );

  const responses = result.rows.map((row) => ({
    timepoint: row.timepoint,
    completedAt: row.completedAt?.toISOString(),
    completed: true as const,
  }));

  const pending = pendingOhipQuestionnaire(current, responses.map(row => row.timepoint));
  return NextResponse.json({
    remindersEnabled: preference?.optedOut === false,
    responses, episodeId, stageCode, deliveryDate, pendingTimepoint: pending?.timepoint ?? null,
  });
});
