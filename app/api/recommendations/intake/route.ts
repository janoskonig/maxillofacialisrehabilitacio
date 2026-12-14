import { NextResponse } from 'next/server';
import { z } from 'zod';
import { MAX_INTAKE_SELECTION } from '@/lib/forecast-types';
import { getDbPool } from '@/lib/db';
import { roleHandler } from '@/lib/api/route-handler';
import { logActivityWithAuth } from '@/lib/activity';
import { buildWorkloadExclusionClause } from '@/lib/workload-exclusions';
import { intakePatients } from '@/lib/intake/patients';
import { isWaiting, projectIntake } from '@/lib/intake/queue';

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
      `Kezdésre váró betegek (${projection.waitingCount}), késznek jelölve (${projection.completedRows?.length})`,
      { skipAdminNotificationQueue: true });
  }
  return NextResponse.json(projection, { headers: { 'Cache-Control': 'private, no-store' } });
});

const changeSchema = z.object({
  action: z.enum(['complete', 'restore']),
  entries: z.array(z.object({
    patientId: z.string().uuid().toLowerCase(),
    version: z.string().regex(/^[0-9a-f]{32}$/),
  }).strict()).min(1).max(MAX_INTAKE_SELECTION)
    .refine(rows => new Set(rows.map(row => row.patientId)).size === rows.length),
}).strict();

export const POST = roleHandler(['admin', 'fogpótlástanász'], async (req, { auth }) => {
  if (auth.restrictedView) return NextResponse.json({ error: 'Nincs jogosultság.' }, { status: 403 });
  const parsed = changeSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Érvénytelen kijelölés.' }, { status: 400 });
  const { action, entries } = parsed.data;
  const versions = new Map(entries.map(row => [row.patientId, row.version]));
  const ids = entries.map(row => row.patientId);
  const client = await getDbPool().connect();
  try {
    await client.query('BEGIN');
    // Serialize overlapping selections in a consistent order. Re-read the
    // authoritative queue after locking, never trust submitted episode IDs.
    await client.query('SELECT id FROM patients WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE', [ids]);
    const patients = await intakePatients(client, [], true, ids);
    if (patients.length !== ids.length || patients.some(p =>
      versions.get(p.patientId) !== p.version || (action === 'complete' ? !isWaiting(p) : !p.markedAt)
    )) {
      await client.query('ROLLBACK');
      return NextResponse.json({ error: 'A várólista időközben változott. Frissítsd a listát.' }, { status: 409 });
    }

    if (action === 'complete') {
      const marks = patients.flatMap(p => p.waitingEpisodes!.map(episodeId => ({ patientId: p.patientId, episodeId })));
      await client.query(`
        INSERT INTO intake_completions (patient_id, episode_id, marked_by)
        SELECT patient_id, episode_id, $3 FROM unnest($1::uuid[], $2::uuid[]) AS mark(patient_id, episode_id)
      `, [marks.map(m => m.patientId), marks.map(m => m.episodeId), auth.userId]);
    } else {
      await client.query(`
        UPDATE intake_completions SET restored_at = statement_timestamp(), restored_by = $2
        WHERE id = ANY($1::uuid[]) AND restored_at IS NULL
      `, [patients.flatMap(p => p.completionIds!), auth.userId]);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
  await logActivityWithAuth(req, auth, action === 'complete' ? 'intake_completed' : 'intake_restored',
    `Várólista (${ids.length} fő)`, { skipAdminNotificationQueue: true });
  return NextResponse.json({ updated: ids.length });
});
