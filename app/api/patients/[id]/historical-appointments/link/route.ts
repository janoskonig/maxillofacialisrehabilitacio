import { NextResponse } from 'next/server';
import { roleHandler } from '@/lib/api/route-handler';
import { HttpError } from '@/lib/auth-server';
import { isValidUUID } from '@/lib/validation';
import { linkRetrospectiveAppointment, retrospectiveLinkSchema } from '@/lib/retrospective-appointments';

export const dynamic = 'force-dynamic';

export const POST = roleHandler(['admin', 'fogpótlástanász', 'beutalo_orvos'], async (req, { params, auth }) => {
  if (!isValidUUID(params.id)) throw new HttpError(400, 'Érvénytelen betegazonosító.');
  const input = retrospectiveLinkSchema.safeParse(await req.json().catch(() => null));
  if (!input.success) throw new HttpError(400, 'Válassz érvényes időpontot és kezelési lépést.');
  return NextResponse.json(await linkRetrospectiveAppointment(params.id, auth, input.data));
});
