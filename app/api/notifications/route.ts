import { NextResponse } from 'next/server';
import { authedHandler } from '@/lib/api/route-handler';
import { getStaffNotifications } from '@/lib/staff-notifications';

export const dynamic = 'force-dynamic';

export const GET = authedHandler(async (_req, { auth }) => {
  const notifications = await getStaffNotifications(auth);
  return NextResponse.json(notifications, { headers: { 'Cache-Control': 'private, no-store' } });
});
