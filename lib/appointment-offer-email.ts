import { NextRequest, NextResponse } from 'next/server';
import { decideAppointmentOffer } from '@/lib/appointment-offer-decision';
import { HttpError } from '@/lib/auth-server';
import { getDbPool } from '@/lib/db';
import { formatDateForEmailShort } from '@/lib/email/templates';
import { getPortalRequestBaseUrl } from '@/lib/patient-portal-session';
import { isValidUUID } from '@/lib/validation';

type Decision = 'approve' | 'reject';
const TOKEN_FORMAT = /^[a-f0-9]{64}$/i;

function page(title: string, message: string, status = 200, form = '') {
  return new NextResponse(`<!doctype html>
<html lang="hu">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title}</title>
  <style>
    body { font: 1rem/1.5 system-ui, sans-serif; background: #f1f5f9; color: #172554; margin: 0; display: grid; min-height: 100vh; place-items: center; }
    main { background: white; margin: 1rem; border-radius: 1rem; padding: 1.5rem; max-width: 28rem; text-align: center; }
    h1 { font-size: 1.4rem; margin: 0; }
    a { color: #1d4ed8; display: inline-block; padding: .65rem; }
    button { font: inherit; background: #1d4ed8; color: white; padding: .75rem 1rem; border-radius: .6rem; border: 0; cursor: pointer; }
    .reject { background: #b91c1c; }
  </style>
</head>
<body><main>
  <h1>${title}</h1>
  <p>${message}</p>
  ${form}
  <a href="/patient-portal">Páciensportál megnyitása</a>
</main></body></html>`, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'private, no-store',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      'X-Robots-Tag': 'noindex, nofollow',
    },
  });
}

function unavailable(status: number) {
  return page(
    'Az ajánlat már nem elérhető',
    'A hivatkozás érvénytelen, az időpont megváltozott, vagy már érkezett válasz. Az aktuális ajánlatokat a páciensportálon ellenőrizheti.',
    status,
  );
}

// A levél előnézetét a levelezőprogram is megnyithatja. A GET csak megjelenít.
export async function previewEmailOffer(req: NextRequest, decision: Decision) {
  const token = req.nextUrl.searchParams.get('token');
  if (!token || !TOKEN_FORMAT.test(token)) return unavailable(400);

  const { rows } = await getDbPool().query<{ offer_id: string; start_time: Date }>(
    `SELECT a.offer_id, s.start_time
       FROM appointments a
       JOIN appointment_offers o ON o.id = a.offer_id AND o.patient_id = a.patient_id AND o.appointment_id = a.id
       JOIN available_time_slots s ON s.id = a.time_slot_id AND s.id = o.time_slot_id
         AND s.start_time = o.start_time AND s.user_id = o.doctor_id
       JOIN patients p ON p.id = a.patient_id
      WHERE a.approval_token = $1 AND o.status = 'pending'
        AND a.approval_status = 'pending' AND a.appointment_status IS NULL
        AND s.state = 'booked' AND s.status = 'booked'
        AND s.start_time > NOW() AND p.halal_datum IS NULL`,
    [token],
  );
  const offer = rows[0];
  if (!offer || !isValidUUID(offer.offer_id)) return unavailable(404);

  // Only validated hex/UUID and a server-formatted date are interpolated.
  const approve = decision === 'approve';
  return page(
    approve ? 'Elfogadja ezt az időpontot?' : 'Elutasítja ezt az időpontot?',
    `<strong>${formatDateForEmailShort(new Date(offer.start_time))}</strong> (budapesti idő)<br>` +
      (approve ? 'Megerősítés után lefoglaljuk az időpontot.' : 'Megerősítés után az időpont felszabadul.'),
    200,
    `<form method="post" action="/api/appointments/${decision}">
      <input type="hidden" name="token" value="${token}">
      <input type="hidden" name="offerId" value="${offer.offer_id}">
      <button type="submit" class="${decision}">${approve ? 'Igen, elfogadom' : 'Igen, elutasítom'}</button>
    </form>`,
  );
}

export async function submitEmailOffer(req: NextRequest, decision: Decision) {
  const origin = req.headers.get('origin');
  // no-referrer may yield Origin: null for a same-origin form submission.
  if (req.headers.get('sec-fetch-site') === 'cross-site' ||
      (origin && origin !== 'null' && origin !== getPortalRequestBaseUrl(req).origin)) {
    return unavailable(403);
  }
  const form = await req.formData().catch(() => null);
  const token = form?.get('token');
  const offerId = form?.get('offerId');
  if (typeof token !== 'string' || !TOKEN_FORMAT.test(token) ||
      typeof offerId !== 'string' || !isValidUUID(offerId)) return unavailable(400);

  try {
    const result = await decideAppointmentOffer({ channel: 'email', token, offerId, decision });
    if (decision === 'approve') {
      return page('Időpont elfogadva', 'Köszönjük! Az időpontot rögzítettük.');
    }
    if (result.hasMoreAlternatives) {
      return page('Alternatív időpont', 'Az elutasítást rögzítettük. A következő ajánlatot a páciensportálon tekintheti meg.');
    }
    return page('Időpont elvetve', 'Az elutasítást rögzítettük. Ha másik időpontot szeretne, írjon a rendelőnek.');
  } catch (error) {
    if (error instanceof HttpError && error.status >= 400 && error.status < 500) {
      return unavailable(error.status);
    }
    throw error;
  }
}
