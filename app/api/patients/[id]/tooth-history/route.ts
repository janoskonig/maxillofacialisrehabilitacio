import { NextResponse } from 'next/server';
import { roleHandler } from '@/lib/api/route-handler';
import { getDbPool } from '@/lib/db';
import { isValidUUID } from '@/lib/validation';
import { logActivityWithAuth } from '@/lib/activity';
import { loadToothEvents } from '@/lib/tooth-history/events';
import { loadToothStates } from '@/lib/tooth-history/states';
import { loadToothWork } from '@/lib/tooth-history/work';
import { newestFirst } from '@/lib/tooth-history/model';

export const dynamic = 'force-dynamic';

// Read once per open chart. Switching teeth is local, with no full workspace
// payload, appointment mutations or requests for a different patient's data.
export const GET = roleHandler(['admin', 'fogpótlástanász', 'beutalo_orvos'], async (req, { params, auth }) => {
  const patientId = params.id;
  if (!isValidUUID(patientId)) return NextResponse.json({ error: 'Érvénytelen betegazonosító.' }, { status: 400 });
  const db = getDbPool();
  const results = await Promise.allSettled([
    loadToothStates(db, patientId), loadToothEvents(db, patientId), loadToothWork(db, patientId),
  ]);
  const categories = ['státuszok', 'klinikai események', 'kezelések és időpontok'];
  const missing = results.flatMap((r, i) => r.status === 'rejected' ? [categories[i]] : []);
  if (missing.length === results.length) return NextResponse.json({ error: 'Az előzmények nem tölthetők be.' }, { status: 503 });
  const events = results.flatMap(r => r.status === 'fulfilled' ? r.value : []).sort(newestFirst);
  await logActivityWithAuth(req, auth, 'patient_viewed', 'Fogazati előzmények · ' + patientId, { skipAdminNotificationQueue: true });
  return NextResponse.json({ patientId, events, missing }, { headers: { 'Cache-Control': 'private, no-store' } });
});
