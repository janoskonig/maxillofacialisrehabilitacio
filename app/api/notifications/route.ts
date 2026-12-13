import { NextResponse } from 'next/server';
import { authedHandler } from '@/lib/api/route-handler';
import { getStaffNotifications } from '@/lib/staff-notifications';

export const dynamic = 'force-dynamic';

export const GET = authedHandler(async (req, { auth }) => {
  const search = req.nextUrl.searchParams;
  const page = search.get('appointmentPage') ?? '0';
  if (!/^\d{1,6}$/.test(page)) {
    return NextResponse.json({ error: 'Érvénytelen oldalszám.' }, { status: 400 });
  }
  const notifications = await getStaffNotifications(auth, {
    appointmentPage: Number(page),
    remindersOnly: search.get('reminders') === '1',
  });
  return NextResponse.json(notifications, { headers: { 'Cache-Control': 'private, no-store' } });
});
