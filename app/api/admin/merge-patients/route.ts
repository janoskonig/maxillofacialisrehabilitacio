import { NextResponse } from 'next/server';
import { getDbPool } from '@/lib/db';
import { roleHandler } from '@/lib/api/route-handler';
import { mergeRequest, mergeRegistrations, MergeConflict } from '@/lib/patient-merge';
import { WRITE_STOP_PG_CODE } from '@/lib/clinical-write-stop';
import { logger } from '@/lib/logger';

export const dynamic = 'force-dynamic';

export const POST = roleHandler(['admin'], async (req, { auth }) => {
  const parsed = mergeRequest.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: 'Adj meg egy elsődleges és legalább egy különböző másodlagos profilt.' }, { status: 400 });
  }
  const client = await getDbPool().connect();
  try {
    await client.query('BEGIN');
    await mergeRegistrations(client, parsed.data, auth);
    await client.query('COMMIT');
    const { primaryPatientId, secondaryPatientIds } = parsed.data;
    return NextResponse.json({
      success: true,
      message: 'A hiányzó törzsadatokat átvettük, a másodlagos regisztrációkat archiváltuk.',
      primaryPatientId,
      archivedPatientIds: secondaryPatientIds,
      mergedCount: secondaryPatientIds.length,
    });
  } catch (error) {
    await client.query('ROLLBACK');
    if (error instanceof MergeConflict) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    const code = (error as { code?: string })?.code;
    if (code === WRITE_STOP_PG_CODE) throw error;
    if (code && ['23503', '23505', '23514', '40001', '40P01', '55P03'].includes(code)) {
      return NextResponse.json({ error: 'Adatütközés vagy párhuzamos módosítás történt. Frissítsd és ellenőrizd a kartonokat.' }, { status: 409 });
    }
    logger.error('[merge] Transaction failed', { code });
    return NextResponse.json({ error: 'Az összevonás nem sikerült.' }, { status: 500 });
  } finally {
    client.release();
  }
});
