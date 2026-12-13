import { NextResponse } from 'next/server';
import { authedHandler } from '@/lib/api/route-handler';
import { getDbPool } from '@/lib/db';
import { sqlPatientEverTreated } from '@/lib/messaging/patient-message-scope';

export const dynamic = 'force-dynamic';

export const GET = authedHandler(async (req, { auth }) => {
  const q = (req.nextUrl.searchParams.get('q') ?? '').trim().slice(0, 120);
  const offset = Number(req.nextUrl.searchParams.get('offset') ?? '0');
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > 1000000) {
    return NextResponse.json({ error: 'Érvénytelen lapozás.' }, { status: 400 });
  }
  const params = ['%' + q.replace(/[\\%_]/g, '\\$&') + '%', String(offset)];
  const access = auth.role === 'admin' ? 'TRUE' : sqlPatientEverTreated('$3::uuid');
  if (auth.role !== 'admin') params.push(auth.userId);
  const { rows } = await getDbPool().query(
    `SELECT m.patient_id AS id, m.nev, m.email
       FROM (SELECT id AS patient_id, nev, email FROM patients) m
      WHERE (m.nev ILIKE $1 OR m.email ILIKE $1) AND ${access}
      ORDER BY m.nev, m.patient_id LIMIT 21 OFFSET $2`, params);
  return NextResponse.json({ patients: rows.slice(0, 20), hasMore: rows.length > 20 }, {
    headers: { 'Cache-Control': 'private, no-store' },
  });
});
