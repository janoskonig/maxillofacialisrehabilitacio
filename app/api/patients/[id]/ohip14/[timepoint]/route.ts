import { NextResponse } from 'next/server';
import { getDbPool } from '@/lib/db';
import { roleHandler } from '@/lib/api/route-handler';
import { isOhip14Timepoint } from '@/lib/types';
import { getOhipPatientContext } from '@/lib/ohip14-stage';
import { mapRowToResponse, saveOhipResponse } from '@/lib/ohip14-response';
import { logActivity } from '@/lib/activity';

export const dynamic = 'force-dynamic';
const roles = ['admin', 'fogpótlástanász', 'beutalo_orvos'] as const;

export const GET = roleHandler([...roles], async (req, { params }) => {
  const { id, timepoint } = params;
  if (!isOhip14Timepoint(timepoint)) return NextResponse.json({ error: 'Érvénytelen időpont.' }, { status: 400 });
  const pool = getDbPool();
  const ctx = await getOhipPatientContext(pool, id, req.nextUrl.searchParams.get('episodeId'));
  const { rows } = await pool.query(
    `SELECT * FROM ohip14_responses WHERE patient_id=$1 AND timepoint=$2 AND episode_id IS NOT DISTINCT FROM $3
      ORDER BY completed_at DESC LIMIT 1`,
    [id, timepoint, ctx.episodeId],
  );
  return NextResponse.json({ response: rows[0] ? mapRowToResponse(rows[0]) : null });
});

export const POST = roleHandler([...roles], async (req, { auth, params }) => {
  if (auth.restrictedView) return NextResponse.json({ error: 'Nincs jogosultság.' }, { status: 403 });
  const { id, timepoint } = params;
  if (!isOhip14Timepoint(timepoint)) return NextResponse.json({ error: 'Érvénytelen időpont.' }, { status: 400 });
  const body = await req.json().catch(() => null);
  const response = await saveOhipResponse(getDbPool(), id, timepoint, body, auth.email);
  await logActivity(req, auth.email, 'ohip14_created', JSON.stringify({ patientId: id, timepoint, episodeId: response.episodeId }));
  return NextResponse.json({ response, message: 'Válaszok sikeresen mentve' }, { status: 201 });
});
