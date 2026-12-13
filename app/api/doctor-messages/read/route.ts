import { NextResponse } from 'next/server';
import { authedHandler } from '@/lib/api/route-handler';
import { readDoctorRows, receiptId, receiptIds } from '@/lib/messaging/read-receipts';

export const PUT = authedHandler(async (req, { auth }) => {
  const body = await req.json();
  const ids = await readDoctorRows(auth.userId, receiptIds(body?.ids), receiptId(body.groupId || body.recipientId), !!body.groupId);
  return NextResponse.json({ success: true, ids });
});
