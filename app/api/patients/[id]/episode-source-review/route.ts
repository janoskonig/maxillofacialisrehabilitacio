import { NextResponse } from 'next/server';
import { roleHandler } from '@/lib/api/route-handler';
import { isValidUUID } from '@/lib/validation';
import { HttpError } from '@/lib/auth-server';
import { getDbPool } from '@/lib/db';
import {
  choiceSchema,
  inLedgerTransaction,
  listSourceReviews,
  recordSourceChoice,
} from '@/lib/episode-source-ledger/service';

export const dynamic = 'force-dynamic';
const roles = ['admin', 'fogpótlástanász'] as const;
const headers = { 'Cache-Control': 'private, no-store' };

function guard(patientId: string, restricted?: boolean) {
  if (restricted) throw new HttpError(403, 'Nincs jogosultság.');
  if (!isValidUUID(patientId)) throw new HttpError(400, 'Hibás betegazonosító.');
}

export const GET = roleHandler([...roles], async (_req, { params, auth }) => {
  guard(params.id, auth.restrictedView);
  return NextResponse.json(
    await inLedgerTransaction(getDbPool(), false, (db) => listSourceReviews(db, params.id)),
    { headers },
  );
});

export const POST = roleHandler([...roles], async (req, { params, auth }) => {
  guard(params.id, auth.restrictedView);
  const parsed = choiceSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) throw new HttpError(400, 'A döntéshez válasszon műveletet, és adjon meg indoklást.');
  const id = await inLedgerTransaction(getDbPool(), true, (db) =>
    recordSourceChoice(db, params.id, auth.userId, parsed.data),
  );
  return NextResponse.json({ id }, { headers });
});
