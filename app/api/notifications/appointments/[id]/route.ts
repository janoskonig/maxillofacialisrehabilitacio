import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { roleHandler } from '@/lib/api/route-handler';
import type { AuthPayload } from '@/lib/auth-server';
import { getDbPool } from '@/lib/db';
import { isCrossOriginPortalPost } from '@/lib/patient-portal-session';
import { isValidUUID } from '@/lib/validation';

const calendarRoles: AuthPayload['role'][] = ['admin', 'fogpótlástanász', 'technikus', 'beutalo_orvos'];

const actionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('seen') }).strict(),
  z.object({ action: z.literal('clear') }).strict(),
  z.object({
    action: z.literal('remind'),
    remindAt: z.string().datetime({ offset: true }),
  }).strict(),
]);

const handleAction = roleHandler(calendarRoles, async (req, { auth, params }) => {
  // The custom server sits behind the same reverse proxy as the portal.
  if (isCrossOriginPortalPost(req)) {
    return NextResponse.json({ error: 'Érvénytelen kérés.' }, { status: 403 });
  }
  if (req.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    return NextResponse.json({ error: 'JSON formátumú kérés szükséges.' }, { status: 415 });
  }
  if (!isValidUUID(params.id)) {
    return NextResponse.json({ error: 'Érvénytelen értesítésazonosító.' }, { status: 400 });
  }

  const parsed = actionSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: 'Érvénytelen művelet vagy időpont.' }, { status: 400 });
  }
  const reminder = parsed.data.action === 'remind' ? new Date(parsed.data.remindAt) : null;
  if (reminder && !(reminder.getTime() > Date.now())) {
    return NextResponse.json({ error: 'Az emlékeztetőhöz jövőbeli időpontot válassz.' }, { status: 400 });
  }

  // A reminder snoozes the badge until remind_at. Both acknowledgement and
  // cancellation clear it. Recheck account access while updating the recipient's own row.
  const result = await getDbPool().query(
    `UPDATE public.staff_appointment_notifications AS n
        SET seen_at = statement_timestamp(), remind_at = $3::timestamptz
       FROM public.users AS u
      WHERE n.id = $1::uuid AND n.user_id = $2::uuid
        AND u.id = n.user_id AND u.active IS TRUE AND u.role = ANY($4::text[])`,
    [params.id.trim(), auth.userId, reminder?.toISOString() ?? null, calendarRoles],
  );
  if (result.rowCount !== 1) {
    return NextResponse.json({ error: 'Az értesítés nem található.' }, { status: 404 });
  }
  return NextResponse.json({ success: true });
});

export async function POST(req: NextRequest, ctx: Parameters<typeof handleAction>[1]) {
  const response = await handleAction(req, ctx);
  response.headers.set('Cache-Control', 'private, no-store');
  return response;
}
