import { NextResponse } from 'next/server';
import { getDbPool } from '@/lib/db';
import { createEmailVerificationToken, checkRegistrationRateLimit } from '@/lib/patient-portal-auth';
import { sendPatientVerificationEmail } from '@/lib/patient-portal-email';
import { sendPatientRegistrationNotificationToAdmins } from '@/lib/email';
import { apiHandler } from '@/lib/api/route-handler';
import { logger } from '@/lib/logger';
import { markConsentPending } from '@/lib/research-registry/research-consent-service';
import { triggerConsentRequest } from '@/lib/consent-reminders';
import { CURRENT_PRIVACY_POLICY_VERSION } from '@/lib/legal/policy-version';
import { portalRequiresGuardian, validPortalBirthDate } from '@/lib/patient-portal-birth-date';

export const dynamic = 'force-dynamic';

export const POST = apiHandler(async (req, { correlationId }) => {
  const body = await req.json();
  const { 
    email, 
    taj, 
    nev,
    telefonszam,
    szuletesiDatum,
    nem,
    cim,
    varos,
    iranyitoszam,
    beutaloOrvos,
    beutaloIndokolas,
    privacyConsent,
    privacyPolicyVersion,
    torvenyesKepviseloNev,
    torvenyesKepviseloKapcsolat,
    torvenyesKepviseloEmail,
  } = body;

  if (!email || !taj) {
    return NextResponse.json(
      { error: 'Email cím és TAJ szám megadása kötelező' },
      { status: 400 }
    );
  }

  if (!nev || !nev.trim()) {
    return NextResponse.json(
      { error: 'Név megadása kötelező' },
      { status: 400 }
    );
  }

  if (!validPortalBirthDate(szuletesiDatum) || !['ferfi', 'no', 'nem_ismert'].includes(nem)) {
    return NextResponse.json({ error: 'Adja meg a születési dátumot és a nemet.' }, { status: 400 });
  }

  if (!privacyConsent) {
    return NextResponse.json(
      { error: 'Az adatvédelmi tájékoztató megismerése és tudomásulvétele kötelező a regisztrációhoz' },
      { status: 400 }
    );
  }

  // Minors require a legal guardian (törvényes képviselő) to declare on their behalf.
  const minor = portalRequiresGuardian(szuletesiDatum);
  if (minor && !torvenyesKepviseloNev?.trim()) {
    return NextResponse.json(
      { error: 'Kiskorú páciens esetén a törvényes képviselő nevének megadása kötelező.' },
      { status: 400 }
    );
  }

  const cleanTaj = taj.replace(/[-\s]/g, '');

  if (!/^\d{9}$/.test(cleanTaj)) {
    return NextResponse.json(
      { error: 'Érvénytelen TAJ szám formátum. A TAJ szám 9 számjegyből áll.' },
      { status: 400 }
    );
  }

  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!emailRegex.test(email.trim())) {
    return NextResponse.json(
      { error: 'Érvénytelen email cím formátum' },
      { status: 400 }
    );
  }

  const ipHeader = req.headers.get('x-forwarded-for') || '';
  const ipAddress = ipHeader.split(',')[0]?.trim() || null;

  if (ipAddress && !(await checkRegistrationRateLimit(ipAddress))) {
    return NextResponse.json(
      { error: 'Túl sok regisztrációs kísérlet. Kérjük próbálja újra később.' },
      { status: 429 }
    );
  }

  const pool = getDbPool();

  const existingByTajResult = await pool.query(
    `SELECT id, email, taj 
     FROM patients 
     WHERE REPLACE(REPLACE(taj, '-', ''), ' ', '') = $1`,
    [cleanTaj]
  );

  if (existingByTajResult.rows.length > 0) {
    return NextResponse.json(
      { error: 'Ez a TAJ szám már regisztrálva van. Használja a bejelentkezési oldalt.' },
      { status: 409 }
    );
  }

  const formattedTaj = `${cleanTaj.slice(0, 3)}-${cleanTaj.slice(3, 6)}-${cleanTaj.slice(6)}`;

  const insertResult = await pool.query(
    `INSERT INTO patients (
      email,
      taj,
      nev,
      telefonszam,
      szuletesi_datum,
      nem,
      cim,
      varos,
      iranyitoszam,
      torvenyes_kepviselo_nev,
      torvenyes_kepviselo_kapcsolat,
      torvenyes_kepviselo_email,
      created_at,
      updated_at
    )
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
    RETURNING id, email, nev, taj`,
    [
      email.trim(),
      formattedTaj,
      nev.trim() || null,
      telefonszam?.trim() || null,
      szuletesiDatum?.trim() || null,
      nem || null,
      cim?.trim() || null,
      varos?.trim() || null,
      iranyitoszam?.trim() || null,
      (minor && torvenyesKepviseloNev?.trim()) || null,
      (minor && torvenyesKepviseloKapcsolat?.trim()) || null,
      (minor && torvenyesKepviseloEmail?.trim()) || null,
    ]
  );

  const newPatient = insertResult.rows[0];

  // Record privacy-notice acknowledgement (Art. 13 information duty — NOT consent).
  // The lawful basis for clinical/health data processing is GDPR 9(2)(h) + 1997.
  // évi CLIV. tv., so we record that the patient was informed, not "consent".
  try {
    const onBehalf = minor
      ? {
          onBehalfOfMinor: true,
          guardianName: torvenyesKepviseloNev?.trim() || null,
          guardianRelation: torvenyesKepviseloKapcsolat?.trim() || null,
        }
      : {};
    await pool.query(
      `INSERT INTO privacy_notice_acknowledgements
         (patient_id, policy_version, ip_address, user_agent, on_behalf)
       VALUES ($1, $2, $3::inet, $4, $5::jsonb)`,
      [
        newPatient.id,
        privacyPolicyVersion || CURRENT_PRIVACY_POLICY_VERSION,
        ipAddress,
        req.headers.get('user-agent') || null,
        JSON.stringify(onBehalf),
      ]
    );
  } catch (consentError) {
    logger.error('Failed to record privacy notice acknowledgement:', consentError);
  }

  // Insert referral data into patient_referral if provided
  if (beutaloOrvos?.trim() || beutaloIndokolas?.trim()) {
    await pool.query(
      `INSERT INTO patient_referral (patient_id, beutalo_orvos, beutalo_indokolas)
       VALUES ($1, $2, $3)
       ON CONFLICT (patient_id) DO UPDATE SET
         beutalo_orvos = COALESCE(EXCLUDED.beutalo_orvos, patient_referral.beutalo_orvos),
         beutalo_indokolas = COALESCE(EXCLUDED.beutalo_indokolas, patient_referral.beutalo_indokolas)`,
      [newPatient.id, beutaloOrvos?.trim() || null, beutaloIndokolas?.trim() || null]
    );
  }

  let waitingTimeStats = null;
  try {
    const waitingTimeResult = await pool.query(`
      WITH first_appointments AS (
        SELECT DISTINCT ON (p.id)
          p.id as patient_id,
          ats.start_time as elso_idopont,
          a.created_at as idopont_letrehozas,
          EXTRACT(EPOCH FROM (ats.start_time - a.created_at)) / 86400 as varakozasi_ido_napokban
        FROM patients p
        JOIN appointments a ON p.id = a.patient_id
        JOIN available_time_slots ats ON a.time_slot_id = ats.id
        WHERE ats.start_time > a.created_at
          AND (a.appointment_type IS NULL OR a.appointment_type = 'elso_konzultacio')
        ORDER BY p.id, ats.start_time ASC, a.created_at ASC
      )
      SELECT 
        ROUND(AVG(varakozasi_ido_napokban)::numeric, 1) as atlag_varakozasi_ido_napokban,
        ROUND(STDDEV_POP(varakozasi_ido_napokban)::numeric, 1) as szoras_varakozasi_ido_napokban
      FROM first_appointments
    `);
    
    if (waitingTimeResult.rows.length > 0 && waitingTimeResult.rows[0].atlag_varakozasi_ido_napokban) {
      waitingTimeStats = {
        atlagNapokban: parseFloat(waitingTimeResult.rows[0].atlag_varakozasi_ido_napokban),
        szorasNapokban: parseFloat(waitingTimeResult.rows[0].szoras_varakozasi_ido_napokban) || 0,
      };
    }
  } catch (error) {
    logger.error('Error fetching waiting time stats:', error);
  }

  const token = await createEmailVerificationToken(newPatient.id, ipAddress);

  const baseUrl = process.env.NEXT_PUBLIC_BASE_URL || (process.env.NODE_ENV === 'development' ? req.nextUrl.origin : 'https://rehabilitacios-protetika.hu');

  await sendPatientVerificationEmail(
    newPatient.email,
    newPatient.nev,
    token,
    newPatient.id,
    baseUrl,
    waitingTimeStats,
  );

  try {
    await sendPatientRegistrationNotificationToAdmins(
      [],
      newPatient.email,
      newPatient.nev,
      newPatient.taj,
      new Date()
    );
  } catch (emailError) {
    logger.error('Failed to queue patient registration admin notification:', emailError);
  }

  // A GDPR hozzájárulás regisztrációkor rögzült; a kutatási hozzájárulásról a
  // páciensnek még nyilatkoznia kell. Felszólítás + a napi cron utánkövetés.
  try {
    await markConsentPending(newPatient.id, { email: `patient:${newPatient.id}` }, 'Regisztrációs felszólítás');
  } catch (consentErr) {
    logger.error('Failed to mark research consent pending:', consentErr);
  }
  await triggerConsentRequest(
    { id: newPatient.id, email: newPatient.email, nev: newPatient.nev, nem: nem || null },
    { needsNoticeAck: false, needsResearch: true }
  );

  return NextResponse.json({
    success: true,
    message: 'Regisztráció sikeres! Kérjük, ellenőrizze email címét a megerősítő linkhez.',
    patientId: newPatient.id,
  });
});
