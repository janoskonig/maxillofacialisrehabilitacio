import { NextResponse } from 'next/server';
import { getDbPool } from '@/lib/db';
import { authedHandler } from '@/lib/api/route-handler';
import { sendEmail } from '@/lib/email';
import { buildLabQuoteSendPlan, LabQuoteRecipientError } from '@/lib/email/lab-quote-recipients';
import { generateLabQuoteRequestPDF } from '@/lib/pdf/lab-quote-request';
import { HttpError } from '@/lib/auth-server';
import { Patient, patientSchema } from '@/lib/types';
import { getLabQuoteTargets, isLabQuoteTargetId } from '@/lib/email/lab-quote-targets';
import { createLabQuoteUploadLink, LAB_QUOTE_UPLOAD_DAYS } from '@/lib/lab-quote-upload';
import { getBaseUrlForEmail } from '@/lib/email/templates';
import { isNotificationOwner } from '@/lib/notification-window';

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[char]!));

/**
 * Árajánlatkérő PDF email küldése a laboratóriumnak
 */
export const dynamic = 'force-dynamic';

export const POST = authedHandler(async (req, { auth, params }) => {
  if (auth.role !== 'admin' && auth.role !== 'fogpótlástanász' && auth.role !== 'beutalo_orvos' && auth.role !== 'technikus') {
    return NextResponse.json(
      { error: 'Nincs jogosultsága email küldéséhez' },
      { status: 403 }
    );
  }

  const pool = getDbPool();
  const patientId = params.id;
  const quoteId = params.quoteId;

  // Címzettek: a kérés törzséből (recipients: string[] — első = To, többi = CC),
  // üres lista esetén az env-ből / alapértékből. Hibás cím → 400, még a PDF előtt.
  const body = await req.json().catch(() => ({}));
  let target = null;
  if (body?.targetId != null) {
    if (!isLabQuoteTargetId(body.targetId)) throw new HttpError(400, 'Érvénytelen célcsoport');
    target = (await getLabQuoteTargets()).find(item => item.id === body.targetId)!;
    if (!body.recipients || (Array.isArray(body.recipients) && body.recipients.length === 0)) {
      if (!target.email) throw new HttpError(400, 'Ehhez a célcsoporthoz még nincs e-mail cím megadva');
      body.recipients = [target.email];
    }
  }
  let plan;
  try {
    plan = buildLabQuoteSendPlan(body?.recipients);
  } catch (error) {
    if (error instanceof LabQuoteRecipientError) {
      throw new HttpError(400, error.message, 'INVALID_RECIPIENTS');
    }
    throw error;
  }
  if (target && plan.source === 'default') {
    throw new HttpError(400, 'Adja meg a kiválasztott célcsoport e-mail címét');
  }

  // Beteg adatainak lekérdezése
  const patientResult = await pool.query(
    `SELECT 
        id, nev, taj, telefonszam, szuletesi_datum as "szuletesiDatum", nem,
        email, cim, varos, iranyitoszam, kezeleoorvos
      FROM patients
      WHERE id = $1`,
    [patientId]
  );

  if (patientResult.rows.length === 0) {
    return NextResponse.json(
      { error: 'Beteg nem található' },
      { status: 404 }
    );
  }

  // Árajánlatkérő lekérdezése
  const quoteResult = await pool.query(
    `SELECT 
        id,
        patient_id as "patientId",
        szoveg,
        datuma,
        created_at as "createdAt",
        updated_at as "updatedAt",
        created_by as "createdBy",
        updated_by as "updatedBy"
      FROM lab_quote_requests
      WHERE id = $1 AND patient_id = $2`,
    [quoteId, patientId]
  );

  if (quoteResult.rows.length === 0) {
    return NextResponse.json(
      { error: 'Árajánlatkérő nem található' },
      { status: 404 }
    );
  }

  const patientData = patientResult.rows[0];
  const quoteData = quoteResult.rows[0];
  const senderResult = await pool.query(
    `SELECT doktor_neve, email FROM users WHERE id = $1`,
    [auth.userId]
  );
  const senderDoctorName =
    senderResult.rows[0]?.doktor_neve ||
    senderResult.rows[0]?.email ||
    patientData.kezeleoorvos ||
    auth.email;

  // Konvertáljuk a dátum mezőket string formátumba
  const normalizedPatientData = {
    ...patientData,
    szuletesiDatum: patientData.szuletesiDatum
      ? (patientData.szuletesiDatum instanceof Date
          ? patientData.szuletesiDatum.toISOString().split('T')[0]
          : String(patientData.szuletesiDatum))
      : null,
  };

  const normalizedQuoteData = {
    ...quoteData,
    datuma: quoteData.datuma
      ? (quoteData.datuma instanceof Date
          ? quoteData.datuma.toISOString().split('T')[0]
          : String(quoteData.datuma))
      : null,
  };

  // Validáljuk az adatokat
  const patient = patientSchema.parse(normalizedPatientData) as Patient;
  const quoteRequest = normalizedQuoteData as any;

  // PDF generálása
  const pdfBuffer = await generateLabQuoteRequestPDF(patient, quoteRequest, senderDoctorName);

  // Email küldése
  const patientName = patient.nev || 'Beteg';
  const formattedDate = quoteRequest.datuma
    ? new Date(quoteRequest.datuma).toLocaleDateString('hu-HU', {
        year: 'numeric',
        month: 'long',
        day: 'numeric'
      })
    : '';

  // Tárgy előkészítése (kevesebb ékezetes karakter a spam-szűrők miatt)
  const safeSubject = `Arajanlatkero - ${patientName}`;
  const greeting = target ? `Tisztelt ${target.recipientName}!` : 'Tisztelt Partnerünk!';
  const uploadLink = body?.includeUploadLink !== false ? await createLabQuoteUploadLink({
    patientId, quoteId, targetId: target?.id ?? null, recipientEmail: plan.to, createdBy: auth.email,
  }) : null;
  // The fragment keeps the secret out of request URLs and access logs.
  const uploadUrl = uploadLink
    ? `${getBaseUrlForEmail(req).replace(/\/$/, '')}/lab-quote-upload#token=${uploadLink.token}` : null;

  // HTML tartalom előkészítése (tisztább struktúra)
  const htmlContent = `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
          <h2 style="color: #2563eb;">Árajánlatkérő</h2>
          <p>${escapeHtml(greeting)}</p>
          <p>Mellékletben küldjük az árajánlatkérőt a következő beteg részére:</p>
          <ul style="line-height: 1.8;">
            <li><strong>Beteg neve:</strong> ${escapeHtml(patientName)}</li>
            ${patient.cim ? `<li><strong>Cím:</strong> ${escapeHtml(patient.cim)}</li>` : ''}
            ${patient.varos ? `<li><strong>Város:</strong> ${escapeHtml(patient.varos)}</li>` : ''}
            ${patient.iranyitoszam ? `<li><strong>Irányítószám:</strong> ${escapeHtml(patient.iranyitoszam)}</li>` : ''}
            ${formattedDate ? `<li><strong>Határidő:</strong> ${formattedDate}</li>` : ''}
          </ul>
          ${quoteRequest.szoveg ? `<p style="margin-top: 20px;"><strong>Kérés részletei:</strong></p><p style="white-space: pre-wrap; line-height: 1.6;">${escapeHtml(quoteRequest.szoveg)}</p>` : ''}
          ${uploadUrl ? `<p style="margin-top: 24px;"><a href="${escapeHtml(uploadUrl)}" style="display: inline-block; padding: 12px 18px; background: #2563eb; color: white; text-decoration: none; border-radius: 6px;">Elkészült dokumentumok feltöltése</a></p><p>A dokumentumokat ezen a linken közvetlenül feltölthetik hozzánk, bejelentkezés nélkül. A link ${LAB_QUOTE_UPLOAD_DAYS} napig érvényes, kizárólag ehhez az árajánlatkérőhöz használható.</p>` : ''}
          <p style="margin-top: 30px;">Üdvözlettel,<br><strong>${escapeHtml(senderDoctorName)}</strong></p>
          <p style="margin-top: 10px; color: #6b7280; font-size: 12px;">Semmelweis Egyetem<br>Fogorvostudományi Kar<br>Fogpótlástani Klinika</p>
        </div>
      `;

  let ownerDeferred = false;
  let fullyDeferred = false;
  try {
    await sendEmail({
    onOwnerDeferred: () => { ownerDeferred = true; },
    onSkipped: reason => { fullyDeferred = reason === 'deferred'; },
    to: plan.to,
    ...(plan.cc.length > 0 && { cc: plan.cc }),
    replyTo: plan.replyTo,
    subject: safeSubject,
    html: htmlContent,
    text: `
Árajánlatkérő

${greeting}

Mellékletben küldjük az árajánlatkérőt a következő beteg részére:

Beteg neve: ${patientName}
${patient.cim ? `Cím: ${patient.cim}` : ''}
${patient.varos ? `Város: ${patient.varos}` : ''}
${patient.iranyitoszam ? `Irányítószám: ${patient.iranyitoszam}` : ''}
${formattedDate ? `Határidő: ${formattedDate}` : ''}

${quoteRequest.szoveg ? `Kérés részletei:\n${quoteRequest.szoveg}` : ''}

${uploadUrl ? `Elkészült dokumentumok feltöltése (bejelentkezés nélkül, ${LAB_QUOTE_UPLOAD_DAYS} napig):\n${uploadUrl}` : ''}

Üdvözlettel,
${senderDoctorName}

Semmelweis Egyetem
Fogorvostudományi Kar
Fogpótlástani Klinika
      `,
    attachments: [
      {
        filename: `Arajanlatkero_${patientName.replace(/[^a-zA-Z0-9]/g, '_')}_${Date.now()}.pdf`,
        content: pdfBuffer,
        contentType: 'application/pdf',
      },
    ],
    emailType: 'lab_quote',
    sentBy: auth.email,
    metadata: {
      patientId,
      quoteId,
      recipientSource: plan.source,
      targetId: target?.id ?? null,
      uploadLinkId: uploadLink?.id ?? null,
    },
  });
    if (fullyDeferred) {
      throw new HttpError(409,
        'Az árajánlatkérőt nem küldtük el. A címzettnél értesítési szünet van. Kérjük, küldje el újra a szünet után, hétfőtől péntekig 8 és 16 óra között.',
        'NOTIFICATION_DEFERRED');
    }
  } catch (error) {
    if (uploadLink) {
      await pool.query('UPDATE lab_quote_upload_links SET revoked_at = now() WHERE id = $1', [uploadLink.id]);
    }
    throw error;
  }

  const included = (email: string) => !ownerDeferred || !isNotificationOwner(email);
  const cc = plan.cc.filter(included);
  // Uploaded documents are attributed to the recipient recorded on the link.
  if (uploadLink && !included(plan.to) && cc.length) {
    await pool.query('UPDATE lab_quote_upload_links SET recipient_email = $1 WHERE id = $2', [cc[0], uploadLink.id]);
  }
  return NextResponse.json(
    {
      success: true,
      message: ownerDeferred ? 'Az értesítési szünetet kérő címzett kimaradt a küldésből.' : 'Email sikeresen elküldve a kiválasztott címzettnek',
      recipient: included(plan.to) ? plan.to : null,
      cc,
      recipients: [plan.to, ...plan.cc].filter(included),
      emailLog: {
        status: 'sent' as const,
        sentAt: new Date().toISOString(),
        sentBy: auth.email,
      },
    },
    { status: 200 }
  );
});
