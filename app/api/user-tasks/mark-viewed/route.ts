import { NextResponse } from 'next/server';
import { authedHandler } from '@/lib/api/route-handler';
import { markOpenStaffTasksViewed } from '@/lib/user-tasks';
import { isValidUUID } from '@/lib/validation';

export const dynamic = 'force-dynamic';

export const POST = authedHandler(async (req, { auth }) => {
  const ids = req.nextUrl.searchParams.getAll('taskId');
  if (ids.length > 1 || (ids.length === 1 && !isValidUUID(ids[0]))) {
    return NextResponse.json({ error: 'Érvénytelen feladatazonosító' }, { status: 400 });
  }
  const updated = await markOpenStaffTasksViewed(auth.userId, ids[0]?.trim());
  return NextResponse.json({ success: true, updated });
});
