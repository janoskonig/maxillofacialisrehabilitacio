import { NextResponse } from 'next/server';
import { getDbPool } from '@/lib/db';
import { verifyPatientPortalSession } from '@/lib/patient-portal-server';
import { isOhip14Timepoint } from '@/lib/types';
import { listOhipContexts, pendingOhipTimepoint } from '@/lib/ohip14-stage';
import { saveOhipResponse } from '@/lib/ohip14-response';
import { isValidUUID } from '@/lib/validation';
import { apiHandler } from '@/lib/api/route-handler';

export const dynamic = 'force-dynamic';

export const GET = apiHandler(async (req, { params }) => {
  const patientId = await verifyPatientPortalSession(req);
  if (!patientId) return NextResponse.json({ error: 'Bejelentkezés szükséges' }, { status: 401 });
  const { timepoint } = params;
  if (!isOhip14Timepoint(timepoint)) return NextResponse.json({ error: 'Érvénytelen időpont.' }, { status: 400 });
  const pool = getDbPool();
  const episodes = await listOhipContexts(pool, patientId, req.nextUrl.searchParams.get('episodeId'));
  if (episodes.length !== 1) return NextResponse.json({ error: 'Válasszon kezelési epizódot.' }, { status: 409 });
  const ctx = episodes[0];
  const { rows } = await pool.query(
    `SELECT completed_at AS "completedAt" FROM ohip14_responses
      WHERE patient_id=$1 AND episode_id=$2 AND timepoint=$3`,
    [patientId, ctx.episodeId, timepoint],
  );
  return NextResponse.json({ response: {
    timepoint, episodeId: ctx.episodeId, completed: !!rows[0], completedAt: rows[0]?.completedAt,
    available: !rows[0] && pendingOhipTimepoint(ctx) === timepoint,
  } });
});

export const POST = apiHandler(async (req, { params }) => {
  const patientId = await verifyPatientPortalSession(req);
  if (!patientId) return NextResponse.json({ error: 'Bejelentkezés szükséges' }, { status: 401 });
  const { timepoint } = params;
  if (!isOhip14Timepoint(timepoint)) return NextResponse.json({ error: 'Érvénytelen időpont.' }, { status: 400 });
  const body = await req.json().catch(() => null);
  if (!isValidUUID(body?.episodeId)) return NextResponse.json({
    error: 'A kérdőívhez tartozó kezelési epizód már nem aktuális. Kérjük, ellenőrizze a feladatait.',
  }, { status: 409 });
  const response = await saveOhipResponse(getDbPool(), patientId, timepoint, body);
  return NextResponse.json({
    response: { timepoint, episodeId: response.episodeId, completedAt: response.completedAt, completed: true },
    message: 'Válaszok sikeresen mentve',
  }, { status: 201 });
});

export const PUT = POST;
