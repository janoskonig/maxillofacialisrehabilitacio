import { createHash } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { authedHandler } from '@/lib/api/route-handler';
import { getDbPool } from '@/lib/db';
import { downloadFile } from '@/lib/ftp-client';
import { safeFilename, ExportLimiter } from '@/lib/utils';
import { NEAK_EXPORT_LIMITS, NEAK_GENERATED_FILES, withNeakDownloadTimeout } from '@/lib/neak-export';
import { resolveNeakCase } from '@/lib/neak-case';
import { generateNeakLetters } from '@/lib/pdf/neak-clinical';
import { generateEquityRequestPDF } from '@/lib/pdf/equity-request';
import { generatePatientDataEquityPDF } from '@/lib/pdf/equity-request-patient';
import { canonical } from '@/lib/prosthesis-lifecycle/model';
import { preserveNeakExport, zipClinicalFiles } from '@/lib/prosthesis-lifecycle/packages';
import { treatmentContentToText } from '@/lib/neak-treatment-content';

const id = z.string().uuid();
const schema = z.object({
  action: z.enum(['check', 'preview', 'download']),
  selection: z.object({
    episodeId: id.optional(), clinicalReviewId: id.optional(), planVersionId: id.optional(),
    documentIds: z.array(id).max(NEAK_EXPORT_LIMITS.maxDocs).optional(),
    preprinted: z.boolean().optional(),
    doctor: z.object({ name: z.string().trim().min(2).max(120), stamp: z.string().trim().regex(/^\d{1,20}$/) }).optional(),
  }),
  verified: z.string().length(64).optional(),
  file: z.number().int().min(0).max(5).optional(),
});
const headers = { 'Cache-Control': 'private, no-store' };
const failure = (status: number, code: string, error: string) => NextResponse.json({ error, code }, { status, headers });

function legacyInput(req: NextRequest) {
  const params = new URL(req.url).searchParams;
  return {
    action: params.get('dryRun') === '1' ? 'check' : 'download',
    selection: {
      episodeId: params.get('episodeId') ?? undefined,
      clinicalReviewId: params.get('clinicalReviewId') ?? undefined,
      planVersionId: params.get('planVersionId') ?? undefined,
      documentIds: params.getAll('documentId'),
    },
    verified: params.get('verified') ?? undefined,
  };
}

export function neakHandler(standalone = false) {
  return authedHandler(async (req, { params, auth, correlationId }) => {
    if (!standalone && process.env.ENABLE_NEAK_EXPORT !== 'true') {
      return failure(404, 'FEATURE_DISABLED', 'A NEAK-csomag nincs engedélyezve.');
    }
    if (!['admin', 'fogpótlástanász', 'beutalo_orvos'].includes(auth.role) || auth.restrictedView) {
      return failure(403, 'FORBIDDEN', 'A kérelem összeállításához orvosi jogosultság szükséges.');
    }
    const input = schema.safeParse(req.method === 'POST' ? await req.json().catch(() => null) : legacyInput(req));
    if (!input.success || !id.safeParse(params.id).success) return failure(400, 'INVALID_REQUEST', 'Ellenőrizze a kiválasztott adatokat és az orvos pecsétszámát.');
    const { action, selection, verified } = input.data;
    const file = standalone ? 5 : input.data.file;
    const db = getDbPool();
    if (!(await db.query('SELECT id FROM patients WHERE id=$1', [params.id])).rows.length) {
      return failure(404, 'PATIENT_NOT_FOUND', 'A beteg nem található.');
    }
    const resolved = await resolveNeakCase(db, params.id, selection);
    const { patient, review, version, issuedOn, examinedOn, plan, included } = resolved;
    if (standalone) {
      plan.missingDocRules = [];
      plan.missingDocTags = [];
      plan.isReady = !plan.request.issues.length && !plan.missingFields.length && !plan.limitErrors.length;
      plan.generatedFiles = [NEAK_GENERATED_FILES[5]];
      plan.checklistSummary.missingDocs = 0;
      plan.checklistSummary.hasErrors = !plan.isReady;
    }
    if (action === 'check') return NextResponse.json({ ...plan, correlationId }, { headers });
    if (!review && selection.episodeId) {
      return failure(409, 'EPISODE_CLINICAL_REVIEW_REQUIRED', 'Előbb végezze el a kezeléshez tartozó adatfelülvizsgálatot.');
    }
    if (!plan.isReady || !review || !version) {
      const problem = plan.limitErrors[0];
      return NextResponse.json({
        error: problem?.message ?? 'A kérelemhez szükséges adatok vagy mellékletek hiányoznak.',
        code: problem?.code ?? 'EXPORT_NOT_READY', details: plan,
      }, { status: problem ? 413 : 422, headers });
    }
    if (action === 'download' && !verified) {
      return failure(409, 'PREVIEW_REQUIRED', 'Kiadás előtt ellenőrizze a dokumentumok nyomtatási képét.');
    }
    const forms = await generateEquityRequestPDF(patient, {
      treatmentPlanSummary: plan.treatmentContent.sections.flatMap(section => [section.title, ...section.lines]).join('\n'),
      hasQuote: included.some(d => d.quote), doctor: selection.doctor, date: issuedOn, clinicalAttachments: !standalone,
    });
    const files = standalone ? [{ name: NEAK_GENERATED_FILES[5], buffer: forms }] : [
      ...await generateNeakLetters({ patient, review, issuedOn, examinedOn, treatment: plan.treatmentContent, preprinted: !!selection.preprinted }),
      (await generatePatientDataEquityPDF(patient)).pdf, forms,
    ].map((buffer, i) => ({ name: NEAK_GENERATED_FILES[i], buffer }));

    const limiter = new ExportLimiter(NEAK_EXPORT_LIMITS);
    const attachments: typeof files = [];
    try {
      files.forEach(f => limiter.addFile(f.buffer.length));
      // Fail closed on missing source bytes even if an earlier check passed.
      for (const doc of included) {
        limiter.addDoc();
        if (!doc.filePath) return failure(422, 'DOCUMENT_UNAVAILABLE', 'A csatolmány nem érhető el. ' + doc.filename);
        let buffer: Buffer;
        try {
          buffer = await withNeakDownloadTimeout(downloadFile(doc.filePath, params.id), 30000);
        } catch {
          return failure(502, 'DOCUMENT_DOWNLOAD_FAILED', 'A csatolmány nem tölthető le. ' + doc.filename);
        }
        if (!buffer.length) return failure(422, 'DOCUMENT_EMPTY', 'A csatolmány üres. ' + doc.filename);
        limiter.addFile(buffer.length);
        const label = safeFilename(doc.filename.replace(/[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}/ig, ''));
        attachments.push({ name: `Mellekletek/${String(attachments.length + 1).padStart(2, '0')}_${label || 'dokumentum'}`, buffer });
      }
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      return failure(413, error.message.split(':')[0], ExportLimiter.formatError(error));
    }

    const outgoing = [...files, ...attachments];
    const hash = createHash('sha256');
    hash.update(canonical({ patientId: params.id, actor: auth.userId, request: plan.request, warnings: plan.warnings, issuedOn }));
    for (const { name, buffer } of outgoing) {
      hash.update(JSON.stringify([name, buffer.length]));
      hash.update(buffer);
    }
    const fingerprint = hash.digest('hex');
    if (action === 'preview') {
      plan.request.verified = fingerprint;
      plan.request.previews = files.map(f => ({ name: f.name, data: f.buffer.toString('base64') }));
      return NextResponse.json({ ...plan, correlationId }, { headers });
    }
    if (verified !== fingerprint) {
      return failure(409, 'PREVIEW_CHANGED', 'Az adatok vagy mellékletek megváltoztak. Frissítse és ellenőrizze újra az előnézetet.');
    }

    // Only the protected internal archive includes machine-readable evidence,
    // free-text copies, a checklist and the requests linked to selected quotes.
    const quoteRequests = included.some(d => d.quote) ? (await db.query(`SELECT DISTINCT q.id, q.datuma, q.szoveg
      FROM lab_quote_requests q JOIN patient_documents d ON d.lab_quote_request_id=q.id AND d.patient_id=q.patient_id
      WHERE q.patient_id=$1 AND d.id=ANY($2::uuid[])`, [params.id, included.filter(d => d.quote).map(d => d.id)])).rows : [];
    const evidence = { clinicalReview: review, version, selection: plan.request.selection, fingerprint, issuedOn, examinedOn, file };
    const external = file == null ? await zipClinicalFiles(outgoing) : files[standalone ? 0 : file].buffer;
    const internal = [
      ...outgoing,
      { name: 'episode_clinical_review.json', buffer: Buffer.from(JSON.stringify(review, null, 2)) },
      { name: 'treatment_plan.txt', buffer: Buffer.from(treatmentContentToText(patient, plan.treatmentContent)) },
      { name: 'quote_requests.txt', buffer: Buffer.from(quoteRequests.map(r => [r.datuma, r.szoveg].join('\n')).join('\n\n')) },
      { name: 'README.txt', buffer: Buffer.from([issuedOn, ...outgoing.map(f => f.name), ...plan.warnings].join('\n')) },
    ];
    const saved = await preserveNeakExport(params.id, auth.userId, internal, evidence);
    const filename = file == null ? `NEAK_${issuedOn}.zip` : NEAK_GENERATED_FILES[file];
    return new NextResponse(new Uint8Array(external), { headers: {
      ...headers, 'Content-Type': file == null ? 'application/zip' : 'application/pdf',
      'Content-Disposition': `attachment; filename="${filename}"`, 'x-clinical-package-id': saved.id,
    } });
  });
}
