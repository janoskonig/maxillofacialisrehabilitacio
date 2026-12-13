import { NextResponse } from 'next/server';
import { getDbPool } from '@/lib/db';
import { roleHandler } from '@/lib/api/route-handler';
import { logActivityWithAuth } from '@/lib/activity';
import { buildWorkloadExclusionClause } from '@/lib/workload-exclusions';
import { intakePatients } from '@/lib/intake/patients';
import { projectIntake } from '@/lib/intake/queue';

export const dynamic = 'force-dynamic';

export const GET = roleHandler(['admin', 'fogpótlástanász', 'beutalo_orvos'], async (req, { auth }) => {
  const query = req.nextUrl.searchParams;
  // Older patient-list tabs expect a traffic-light recommendation and accept
  // null. They never send a scope. Keep them usable through a rolling deploy.
  if (!query.has('scope') && !query.has('details')) {
    return NextResponse.json(null, { headers: { 'Cache-Control': 'private, no-store' } });
  }
  const pool = getDbPool();
  const { clause, params } = buildWorkloadExclusionClause();
  const { rows: [team] } = await pool.query<{ today: string; ids: string[] }>(
    `SELECT (now() AT TIME ZONE 'Europe/Budapest')::date::text AS today,
            COALESCE(array_agg(id ORDER BY id), '{}'::uuid[]) AS ids
     FROM users WHERE active AND role IN ('fogpótlástanász', 'admin')
       AND NULLIF(trim(doktor_neve), '') IS NOT NULL AND ${clause}`,
    params,
  );
  const details = query.get('details') === '1' && auth.role !== 'beutalo_orvos' && !auth.restrictedView;
  const patients = await intakePatients(pool, team.ids, details);
  const projection = projectIntake({
    today: team.today,
    doctorIds: team.ids,
    patients,
    userId: auth.userId,
    personal: query.get('scope') !== 'all' && auth.role !== 'beutalo_orvos',
    details,
  });
  if (details) {
    await logActivityWithAuth(req, auth, 'patients_list_viewed',
      `Kezdésre váró betegek (${projection.waitingCount})`, { skipAdminNotificationQueue: true });
  }
  return NextResponse.json(projection, { headers: { 'Cache-Control': 'private, no-store' } });
});
