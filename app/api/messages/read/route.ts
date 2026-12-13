import { NextResponse } from 'next/server';
import { apiHandler } from '@/lib/api/route-handler';
import { verifyAuth, HttpError } from '@/lib/auth-server';
import { verifyPatientPortalSession } from '@/lib/patient-portal-server';
import { readPatientRows, receiptId, receiptIds } from '@/lib/messaging/read-receipts';

export const PUT = apiHandler(async req => {
  const auth = req.headers.get('X-Chat-Portal') === '1' ? null : await verifyAuth(req);
  const session = !auth && req.headers.get('X-Chat-Portal') !== '0' ? await verifyPatientPortalSession(req) : null;
  if (!auth && !session) throw new HttpError(401, 'Bejelentkezés szükséges.');
  const body = await req.json();
  const patientId = receiptId(body?.patientId);
  if (!auth && session !== patientId) throw new HttpError(403, 'Csak saját üzenetek jelölhetők olvasottnak.');
  const ids = await readPatientRows(auth, patientId, receiptIds(body.ids), auth ? undefined : receiptId(body.doctorId));
  return NextResponse.json({ success: true, ids });
});
