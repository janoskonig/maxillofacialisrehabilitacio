import { NextResponse } from 'next/server';
import { getDbPool } from '@/lib/db';
import { databaseWritePaused } from '@/lib/clinical-write-state';

export const dynamic = 'force-dynamic';

export async function GET() {
  const pool = getDbPool();
  let dbOk = false;
  let readOnly = true;

  try {
    readOnly = await databaseWritePaused(pool) || process.env.PATIENT_CHART_READ_ONLY === 'true';
    dbOk = true;
  } catch {
    // DB unreachable
  }

  const body = {
    status: dbOk ? 'ok' : 'degraded',
    db: dbOk,
    readOnly,
    uptime: process.uptime(),
    pool: {
      total: pool.totalCount,
      idle: pool.idleCount,
      waiting: pool.waitingCount,
    },
  };

  const response = NextResponse.json(body, { status: dbOk ? 200 : 503 });
  response.headers.set('Cache-Control', 'no-store');
  // Identify the instance serving traffic even during a rolling deployment.
  const revision = process.env.RENDER_GIT_COMMIT;
  if (revision && /^[0-9a-f]{40}$/i.test(revision)) {
    response.headers.set('X-App-Revision', revision.slice(0, 12));
  }
  return response;
}
