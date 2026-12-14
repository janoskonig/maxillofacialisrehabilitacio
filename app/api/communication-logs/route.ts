import { NextResponse } from 'next/server';
import { verifyAuth, HttpError } from '@/lib/auth-server';
import { publishPatientInteraction } from '@/lib/messaging/patient-interactions';
import { getPatientCommunicationLogs, logCommunication, CommunicationType, CommunicationDirection } from '@/lib/communication-logs';
import { logActivityWithAuth } from '@/lib/activity';
import { getDbPool } from '@/lib/db';
import { apiHandler, authedHandler } from '@/lib/api/route-handler';
import { hasEverTreatedPatient } from '@/lib/patient-doctor-access';

export const dynamic = 'force-dynamic';

export const GET = apiHandler(async (req) => {
  const searchParams = req.nextUrl.searchParams;
  const patientId = searchParams.get('patientId');
  const communicationType = searchParams.get('communicationType') as CommunicationType | null;
  const limit = searchParams.get('limit') ? parseInt(searchParams.get('limit')!, 10) : undefined;
  const offset = searchParams.get('offset') ? parseInt(searchParams.get('offset')!, 10) : undefined;

  if (!patientId) {
    return NextResponse.json(
      { error: 'Beteg ID kötelező' },
      { status: 400 }
    );
  }

  const auth = await verifyAuth(req);
  // The log holds private notes. Patients only receive an explicitly shared
  // summary through their scoped chat, never the underlying staff log.
  if (!auth) {
    return NextResponse.json(
      { error: 'Nincs jogosultsága az érintkezési napló megtekintéséhez' },
      { status: 401 }
    );
  }

  const pool = getDbPool();
  const patientResult = await pool.query(
    `SELECT id FROM patients WHERE id = $1`,
    [patientId]
  );

  if (patientResult.rows.length === 0) {
    return NextResponse.json(
      { error: 'Beteg nem található' },
      { status: 404 }
    );
  }

  if (auth.role !== 'admin') {
    const allowed = await hasEverTreatedPatient(auth.userId, patientId);
    if (!allowed) {
      return NextResponse.json(
        { error: 'Nincs jogosultsága az érintkezési napló megtekintéséhez' },
        { status: 403 }
      );
    }
  }

  const logs = await getPatientCommunicationLogs(patientId, {
    communicationType: communicationType || undefined,
    limit,
    offset,
  });

  return NextResponse.json({
    success: true,
    logs,
  });
});

export const POST = authedHandler(async (req, { auth }) => {
  const body = await req.json();
  const { patientId, communicationType, direction, subject, content, metadata } = body;
  const summary = typeof body.patientSummary === 'string' ? body.patientSummary.trim() : '';
  if (summary && (summary.length > 2000 || !['phone', 'in_person', 'other'].includes(communicationType))) {
    return NextResponse.json({ error: 'Érvénytelen összefoglaló.' }, { status: 400 });
  }

  if (!patientId || !communicationType || !direction || !content) {
    return NextResponse.json(
      { error: 'Beteg ID, kommunikáció típusa, iránya és tartalma kötelező' },
      { status: 400 }
    );
  }

  const pool = getDbPool();
  const patientResult = await pool.query(
    `SELECT id FROM patients WHERE id = $1`,
    [patientId]
  );

  if (patientResult.rows.length === 0) {
    return NextResponse.json(
      { error: 'Beteg nem található' },
      { status: 404 }
    );
  }

  if (auth.role !== 'admin') {
    const allowed = await hasEverTreatedPatient(auth.userId, patientId);
    if (!allowed) {
      return NextResponse.json(
        { error: 'Nincs jogosultsága érintkezési bejegyzést létrehozni ennek a betegnek' },
        { status: 403 }
      );
    }
  }

  const doctorId = auth.userId;

  const entry = {
    patientId,
    doctorId,
    communicationType: communicationType as CommunicationType,
    direction: direction as CommunicationDirection,
    subject: subject || null,
    content: content.trim(),
    metadata: metadata || null,
    createdBy: auth.email,
  };
  let log;
  if (summary) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      log = await logCommunication(entry, client);
      const id = await publishPatientInteraction(client, {
        patientId, doctorId, key: 'summary:' + log.id,
        interaction: {
          kind: 'summary',
          title: communicationType === 'phone' ? 'Telefonos egyeztetés' : 'Egyeztetés összefoglalója',
          description: summary,
        },
      });
      if (!id) throw new HttpError(409, 'Az összefoglaló nem küldhető el. A bejegyzést nem mentettük.');
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  } else {
    log = await logCommunication(entry);
  }

  await logActivityWithAuth(
    req,
    auth,
    'communication_log_created',
    `Érintkezési bejegyzés létrehozva betegnek: ${patientId}, típus: ${communicationType}`
  );

  return NextResponse.json({
    success: true,
    log,
  });
});
