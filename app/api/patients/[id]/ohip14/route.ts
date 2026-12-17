import { NextResponse } from 'next/server';
import { getDbPool } from '@/lib/db';
import { roleHandler } from '@/lib/api/route-handler';
import { getOhipPatientContext, pendingOhipTimepoint } from '@/lib/ohip14-stage';
import { mapRowToResponse } from '@/lib/ohip14-response';
import { canConfirmOhip, getOhipAnchor } from '@/lib/ohip14-anchor';

export const dynamic = 'force-dynamic';

export const GET = roleHandler(['admin', 'fogpótlástanász', 'beutalo_orvos'], async (req, { params, auth }) => {
  const pool = getDbPool();
  const patientId = params.id;

  // Check if patient exists
  const patientCheck = await pool.query(
    'SELECT id FROM patients WHERE id = $1',
    [patientId]
  );

  if (patientCheck.rows.length === 0) {
    return NextResponse.json(
      { error: 'Beteg nem található' },
      { status: 404 }
    );
  }

  const ohipContext = await getOhipPatientContext(pool, patientId, req.nextUrl.searchParams.get('episodeId'));
  const { episodeId } = ohipContext;
  const result = await pool.query(
    `SELECT * FROM ohip14_responses WHERE patient_id=$1 AND episode_id IS NOT DISTINCT FROM $2
      ORDER BY timepoint, completed_at DESC`,
    [patientId, episodeId],
  );
  const responses = result.rows.map(mapRowToResponse);
  const anchor = await getOhipAnchor(pool, patientId, ohipContext);

  let reminderEmailLogs: Array<{
    timepoint: string | null;
    status: string;
    sentAt: string;
    sentBy: string | null;
    recipient: string;
    errorMessage: string | null;
  }> = [];

  try {
    const logRes = await pool.query(
      `SELECT
         metadata->>'timepoint' as timepoint,
         status,
         created_at as "sentAt",
         sent_by as "sentBy",
         recipient,
         error_message as "errorMessage"
       FROM outbound_email_log
       WHERE email_type = 'ohip_reminder'
         AND metadata->>'patientId' = $1
         AND metadata->>'episodeId' IS NOT DISTINCT FROM $2::text
       ORDER BY created_at DESC
       LIMIT 20`,
      [patientId, episodeId],
    );
    reminderEmailLogs = logRes.rows.map((row) => ({
      timepoint: row.timepoint ?? null,
      status: row.status,
      sentAt: row.sentAt?.toISOString?.() ?? String(row.sentAt),
      sentBy: row.sentBy ?? null,
      recipient: row.recipient,
      errorMessage: row.errorMessage ?? null,
    }));
  } catch {
    // Ha a tábla még nem létezik (migráció előtt), csendben kihagyjuk.
  }

  return NextResponse.json({
    responses,
    reminderEmailLogs,
    context: {
      activeEpisodeId: episodeId,
      episodeStatus: ohipContext.episodeStatus,
      isRepair: ohipContext.isRepair,
      deceased: ohipContext.deceased,
      pendingTimepoint: pendingOhipTimepoint(ohipContext),
      canConfirm: canConfirmOhip(auth) && !ohipContext.deceased,
      anchor,
      stageCode: ohipContext.stageCode,
      deliveryDate: ohipContext.deliveryDate?.toISOString() ?? null,
    },
  });
});
