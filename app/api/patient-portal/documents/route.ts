import { NextResponse } from 'next/server';
import { getDbPool } from '@/lib/db';
import { verifyPatientPortalSession } from '@/lib/patient-portal-server';
import { isFtpConfigured, uploadFile, getMaxFileSize } from '@/lib/ftp-client';
import { apiHandler } from '@/lib/api/route-handler';
import { CHAT_IMAGE_DOCUMENT_TAG } from '@/lib/messaging/chat-image-marker';
import { isValidUUID } from '@/lib/validation';

export const dynamic = 'force-dynamic';

export const GET = apiHandler(async (req, { correlationId }) => {
  const patientId = await verifyPatientPortalSession(req);

  if (!patientId) {
    return NextResponse.json(
      { error: 'Bejelentkezés szükséges' },
      { status: 401 }
    );
  }

  const pool = getDbPool();

  const result = await pool.query(
    `SELECT 
      pd.id,
      pd.patient_id as "patientId",
      pd.filename,
      pd.file_path as "filePath",
      pd.file_size as "fileSize",
      pd.mime_type as "mimeType",
      pd.description,
      pd.tags,
      pd.uploaded_by as "uploadedBy",
      COALESCE(
        u.doktor_neve,
        p.nev,
        u_by_id.doktor_neve,
        p_by_id.nev,
        pd.uploaded_by
      ) as "uploadedByName",
      pd.uploaded_at as "uploadedAt",
      pd.created_at as "createdAt"
    FROM patient_documents pd
    LEFT JOIN users u ON u.email = pd.uploaded_by
    LEFT JOIN patients p ON p.email = pd.uploaded_by
    LEFT JOIN users u_by_id ON pd.uploaded_by ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' AND u_by_id.id::text = pd.uploaded_by
    LEFT JOIN patients p_by_id ON pd.uploaded_by ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' AND p_by_id.id::text = pd.uploaded_by
    WHERE pd.patient_id = $1
    ORDER BY pd.uploaded_at DESC`,
    [patientId]
  );

  return NextResponse.json({
    documents: result.rows,
  });
});

export const POST = apiHandler(async (req, { correlationId }) => {
  const patientId = await verifyPatientPortalSession(req);

  if (!patientId) {
    return NextResponse.json(
      { error: 'Bejelentkezés szükséges' },
      { status: 401 }
    );
  }

  if (!isFtpConfigured()) {
    return NextResponse.json(
      { error: 'Dokumentum feltöltés jelenleg nem elérhető' },
      { status: 500 }
    );
  }

  const pool = getDbPool();

  const patientCheck = await pool.query(
    'SELECT id, nev, email FROM patients WHERE id = $1',
    [patientId]
  );

  if (patientCheck.rows.length === 0) {
    return NextResponse.json(
      { error: 'Beteg nem található' },
      { status: 404 }
    );
  }

  const patientEmail = patientCheck.rows[0].email;

  const formData = await req.formData();
  const file = formData.get('file') as File;
  const description = formData.get('description') as string | null;
  const tagsStr = formData.get('tags') as string | null;

  if (!file) {
    return NextResponse.json(
      { error: 'Fájl kötelező' },
      { status: 400 }
    );
  }

  const maxSize = getMaxFileSize();
  if (file.size > maxSize) {
    return NextResponse.json(
      { error: `Fájlméret túllépi a maximumot (${Math.round(maxSize / 1024 / 1024)}MB)` },
      { status: 400 }
    );
  }

  let tags: string[] = [];
  if (tagsStr) {
    try {
      tags = JSON.parse(tagsStr);
      if (!Array.isArray(tags)) {
        tags = [];
      }
    } catch {
      tags = [];
    }
  }

  const { generateDocumentFilename } = await import('@/lib/ftp-client');
  const newFilename = generateDocumentFilename(
    file.name,
    tags,
    patientId,
    new Date()
  );

  const arrayBuffer = await file.arrayBuffer();
  const fileBuffer = Buffer.from(arrayBuffer);

  const filePath = await uploadFile(patientId, fileBuffer, newFilename);

  const tagsJsonb = JSON.stringify(tags);
  const source = formData.get('sourceMessageId');
  const sourceId = typeof source === 'string' && isValidUUID(source) ? source : null;
  const fromChat = formData.get('fromChat') === 'true' || tags.includes(CHAT_IMAGE_DOCUMENT_TAG);

  const result = await pool.query(
    `WITH uploaded AS (INSERT INTO patient_documents (
      patient_id, filename, file_path, file_size, mime_type,
      description, tags, uploaded_by
    ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)
    RETURNING 
      id,
      patient_id as "patientId",
      filename,
      file_path as "filePath",
      file_size as "fileSize",
      mime_type as "mimeType",
      description,
      tags,
      uploaded_by as "uploadedBy",
      uploaded_at as "uploadedAt",
      created_at as "createdAt",
      updated_at as "updatedAt"),
    fulfilled AS (
      UPDATE user_tasks SET status='done', completed_at=now()
        WHERE source_message_id=$9 AND task_type='document_upload' AND status='open'
          AND assignee_kind='patient' AND assignee_patient_id=$1 AND patient_id=$1
    )
    SELECT uploaded.*,
      CASE WHEN NOT $10::boolean THEN publish_patient_interaction(
        $1,'upload:'||uploaded.id,NULL,
        jsonb_build_object('kind','document','title','Dokumentum feltöltve',
          'action','documents','actionLabel','Dokumentumok megnyitása','href','/patient-portal/documents'),
        true) END AS receipt
    FROM uploaded`,
    [
      patientId,
      newFilename,
      filePath,
      file.size,
      file.type || null,
      description || null,
      tagsJsonb,
      patientEmail,
      sourceId,
      fromChat,
    ]
  );

  const { receipt: _receipt, ...document } = result.rows[0];

  return NextResponse.json({
    success: true,
    document: document,
    message: 'Dokumentum sikeresen feltöltve',
  });
});
