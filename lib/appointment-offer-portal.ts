import { NextResponse } from 'next/server';
import { apiHandler } from '@/lib/api/route-handler';
import { decideAppointmentOffer } from '@/lib/appointment-offer-decision';
import { getPatientPortalSessionInfo } from '@/lib/patient-portal-server';
import { isCrossOriginPortalPost } from '@/lib/patient-portal-session';
import { isValidUUID } from '@/lib/validation';

export function portalOfferDecision(decision: 'approve' | 'reject') {
  return apiHandler(async (req, { params }) => {
    if (isCrossOriginPortalPost(req)) {
      return NextResponse.json({ error: 'Érvénytelen kérés' }, { status: 403 });
    }
    const session = await getPatientPortalSessionInfo(req);
    if (!session) {
      return NextResponse.json({ error: 'Bejelentkezés szükséges' }, { status: 401 });
    }
    if (session.impersonatedBy) {
      return NextResponse.json({ error: 'Csak a páciens dönthet az ajánlatról.' }, { status: 403 });
    }
    const body = await req.json().catch(() => null);
    const channel = body?.channel ?? 'portal';
    // An older page without an offer ID must never decide on a later alternative.
    if (!isValidUUID(params.id) || !isValidUUID(body?.offerId) || !['chat', 'portal'].includes(channel)) {
      return NextResponse.json(
        { error: 'Az ajánlat azonosítása sikertelen. Kérjük, frissítse az oldalt.' },
        { status: 400 },
      );
    }
    const result = await decideAppointmentOffer({
      channel, patientId: session.patientId, appointmentId: params.id,
      offerId: body.offerId.trim(), decision,
    });
    return NextResponse.json(result);
  });
}
