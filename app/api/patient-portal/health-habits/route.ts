import { NextResponse } from 'next/server';
import { getPatientPortalSessionInfo } from '@/lib/patient-portal-server';
import { apiHandler } from '@/lib/api/route-handler';
import { loadPortalHabits, savePortalHabits } from '@/lib/portal-habits';

export const dynamic = 'force-dynamic';

export const GET = apiHandler(async (req) => {
  const session = await getPatientPortalSessionInfo(req);
  if (!session) return NextResponse.json({ error: 'Bejelentkezés szükséges' }, { status: 401 });
  const result = await loadPortalHabits(session.patientId);
  return NextResponse.json(
    { ...result, readOnly: !!session.impersonatedBy },
    { headers: { 'Cache-Control': 'private, no-store' } },
  );
});

export const PUT = apiHandler(async (req) => {
  const session = await getPatientPortalSessionInfo(req);
  if (!session) return NextResponse.json({ error: 'Bejelentkezés szükséges' }, { status: 401 });
  if (session.impersonatedBy) {
    return NextResponse.json({ error: 'A beteg nevében nem küldhető be válasz.' }, { status: 403 });
  }
  return NextResponse.json(await savePortalHabits(session.patientId, await req.json().catch(() => null)));
});
