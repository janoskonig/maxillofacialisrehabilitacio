import { NextResponse } from 'next/server';
import { getDbPool } from '@/lib/db';
import { createMagicLinkToken, checkRegistrationRateLimit } from '@/lib/patient-portal-auth';
import { sendPatientMagicLink } from '@/lib/patient-portal-email';
import { apiHandler } from '@/lib/api/route-handler';

export const dynamic = 'force-dynamic';

export const POST = apiHandler(async (req) => {
  const { email, taj } = await req.json();

  if (typeof email !== 'string' || typeof taj !== 'string' || !email || !taj) {
    return NextResponse.json(
      { error: 'Email cím és TAJ szám megadása kötelező' },
      { status: 400 }
    );
  }

  const cleanTaj = taj.replace(/[-\s]/g, '');

  if (!/^\d{9}$/.test(cleanTaj)) {
    return NextResponse.json(
      { error: 'Érvénytelen TAJ szám formátum' },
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
      { error: 'Túl sok kísérlet. Kérjük próbálja újra később.' },
      { status: 429 }
    );
  }

  const pool = getDbPool();

  const patientResult = await pool.query(
    `SELECT id, email, nev, halal_datum, intake_status
     FROM patients 
     WHERE REPLACE(REPLACE(taj, '-', ''), ' ', '') = $1`,
    [cleanTaj]
  );

  // Only registration creates patients. Updating a contact address requires
  // separate identity verification by the clinic, never a link request.
  const patient = patientResult.rows[0];
  const savedEmail: string = patient?.email?.trim() || '';
  const result = {
    success: true,
    message: 'Ha az adatok egyeznek, a belépési linket a nyilvántartott e-mail-címére küldtük.',
  };
  if (patientResult.rows.length !== 1 || patient.halal_datum || patient.intake_status === 'DELETED' || !savedEmail ||
      savedEmail.toLowerCase() !== email.trim().toLowerCase()) {
    return NextResponse.json(result);
  }

  const token = await createMagicLinkToken(patient.id, ipAddress);
  let baseUrl = process.env.NEXT_PUBLIC_BASE_URL;
  if (!baseUrl) {
    if (process.env.NODE_ENV === 'development') {
      const origin = req.headers.get('origin') || req.nextUrl.origin;
      baseUrl = origin;
    } else {
      baseUrl = 'https://rehabilitacios-protetika.hu';
    }
  }

  await sendPatientMagicLink(savedEmail, patient.nev, token, patient.id, baseUrl);
  return NextResponse.json(result);
});
