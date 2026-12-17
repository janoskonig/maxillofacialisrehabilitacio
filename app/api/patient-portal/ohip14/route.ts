import { NextResponse } from 'next/server';
import { getDbPool } from '@/lib/db';
import { verifyPatientPortalSession } from '@/lib/patient-portal-server';
import { listOhipContexts, pendingOhipTimepoint } from '@/lib/ohip14-stage';
import { apiHandler } from '@/lib/api/route-handler';

export const dynamic = 'force-dynamic';

export const GET = apiHandler(async (req) => {
  const patientId = await verifyPatientPortalSession(req);
  if (!patientId) return NextResponse.json({ error: 'Bejelentkezés szükséges' }, { status: 401 });
  const pool = getDbPool();
  const requested = req.nextUrl.searchParams.get('episodeId');
  const episodes = await listOhipContexts(pool, patientId, requested);
  const choices = episodes.flatMap(ctx => {
    const timepoint = pendingOhipTimepoint(ctx);
    return timepoint ? [{ episodeId: ctx.episodeId, openedOn: ctx.openedOn, deliveryDate: ctx.deliveryDate, timepoint }] : [];
  });
  const selected = episodes.length === 1 ? episodes[0]
    : choices.length === 1 ? episodes.find(ctx => ctx.episodeId === choices[0].episodeId) : null;
  const responses = selected ? (await pool.query(
    `SELECT timepoint, completed_at AS "completedAt", true AS completed
       FROM ohip14_responses WHERE patient_id=$1 AND episode_id=$2 ORDER BY timepoint`,
    [patientId, selected.episodeId],
  )).rows : [];
  return NextResponse.json({
    choices, responses, reminderOptOut: episodes[0]?.reminderOptOut ?? false,
    context: selected ? {
      episodeId: selected.episodeId, openedOn: selected.openedOn, episodeStatus: selected.episodeStatus,
      stageCode: selected.stageCode, deliveryDate: selected.deliveryDate,
      isRepair: selected.isRepair, deceased: selected.deceased, pendingTimepoint: pendingOhipTimepoint(selected),
    } : null,
  }, { headers: { 'Cache-Control': 'private, no-store' } });
});
