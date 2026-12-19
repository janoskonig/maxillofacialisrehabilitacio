import { NextResponse } from 'next/server';
import { roleHandler } from '@/lib/api/route-handler';
import { manageTimeSlot } from '@/lib/time-slot-management';

export const dynamic = 'force-dynamic';

export const PUT = roleHandler(['admin', 'fogpótlástanász'], async (req, { auth, params }) => {
  return NextResponse.json(await manageTimeSlot(auth, {
    kind: 'update', id: params.id, body: await req.json().catch(() => null),
  }));
});

export const DELETE = roleHandler(['admin', 'fogpótlástanász'], async (req, { auth, params }) => {
  return NextResponse.json(await manageTimeSlot(auth, {
    kind: 'delete', id: params.id, expectedVersion: req.nextUrl.searchParams.get('expectedVersion'),
  }));
});
