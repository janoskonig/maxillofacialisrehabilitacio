import { getChecklistStatus, requiredFieldSeverity, REQUIRED_DOC_RULES } from '@/lib/clinical-rules';
import { normalizeTags } from '@/lib/utils';
import type { NeakTreatmentContent } from '@/lib/neak-treatment-content';
import type { buildDentalExportContent } from '@/lib/neak-dental-content';
import type { Patient, PatientDocument } from '@/lib/types';

export const NEAK_EXPORT_LIMITS = {
  maxDocs: 200,
  maxFileBytes: 50 * 1024 * 1024,
  maxTotalBytes: 200 * 1024 * 1024,
};

export interface NeakDocument {
  id: string;
  filename?: string;
  tags: unknown;
  fileSize?: number | string | null;
  filePath?: string;
  uploadedAt?: Date | string;
  createdAt?: Date | string;
  quote?: boolean;
}

export interface NeakIncludedDocument {
  id: string;
  filename?: string;
  tags: string[];
  sizeBytes: number;
  category: 'required' | 'quote' | 'allergy' | 'technikus_meltanyossagi' | 'other';
}

export const NEAK_GENERATED_FILES = [
  '01_Kiserolevel.pdf', '02_Kortortenet_es_szakorvosi_velemeny.pdf', '03_Fogazati_statusz.pdf',
  '04_Kezelesi_terv.pdf', '05_FNMT.150.K.pdf', '06_FNMT.152.K.pdf',
];

export interface NeakSelection {
  episodeId?: string;
  clinicalReviewId?: string;
  planVersionId?: string;
  documentIds?: string[];
  preprinted?: boolean;
  doctor?: { name: string; stamp: string };
}

export interface NeakCase {
  episodes: { id: string; title: string; day: string; status: string }[];
  reviews: { id: string; version: number; effectiveOn: string; baseline: string | null }[];
  versions: { id: string; version: number; day: string; baseline: string | null }[];
  available: { id: string; filename: string; day: string; linked: boolean; quote: boolean; op: boolean }[];
  selection: NeakSelection;
  suggestedDoctor: string;
  issues: { message: string; target: 'review' | 'plan' | 'episode' }[];
  verified?: string;
  previews?: { name: string; data: string }[];
}

/** One plan for the preview and export. No physical-file availability claim. */
export function buildNeakExportPlan(patient: Patient, documents: NeakDocument[], explicitlySelected = false) {
  const normalized = documents.map((doc) => ({
    ...doc,
    tags: Array.from(new Set(normalizeTags(doc.tags).map((tag) => tag.replace(/\./g, '')))),
  }));
  const checklist = getChecklistStatus(patient, normalized as unknown as PatientDocument[]);
  const missingFields = checklist.missingFields.filter((f) => requiredFieldSeverity(f) === 'error');
  const recommendedFields = checklist.missingFields.filter((f) => requiredFieldSeverity(f) === 'warning');
  const requiredTags = new Set(REQUIRED_DOC_RULES.flatMap((r) => normalizeTags(r.tag)));
  // No quote may be selected just because it was uploaded last.
  // The case resolver supplies the clinician's exact selection.
  const includedDocuments: NeakIncludedDocument[] = [];
  for (const doc of normalized) {
    let category: NeakIncludedDocument['category'] | undefined;
    if (doc.tags.some((tag) => requiredTags.has(tag))) category = 'required';
    else if (doc.tags.includes('technikusmeltanyossagi')) category = 'technikus_meltanyossagi';
    else if (explicitlySelected && (doc.quote || doc.tags.includes('arajanlat'))) category = 'quote';
    else if (doc.tags.includes('allergiavizsgalat')) category = 'allergy';
    else if (explicitlySelected) category = 'other';
    if (category) {
      const size = Number(doc.fileSize ?? 0);
      includedDocuments.push({
        id: doc.id, filename: doc.filename, tags: doc.tags,
        sizeBytes: Number.isFinite(size) && size >= 0 ? size : 0, category,
      });
    }
  }
  includedDocuments.sort((a, b) => a.id.localeCompare(b.id));
  const estimatedTotalBytes = includedDocuments.reduce((sum, doc) => sum + doc.sizeBytes, 0);
  const limitErrors: Array<{ code: string; message: string }> = [];
  if (includedDocuments.length > NEAK_EXPORT_LIMITS.maxDocs) {
    limitErrors.push({ code: 'TOO_MANY_DOCS', message: 'Legfeljebb 200 melléklet exportálható.' });
  }
  if (includedDocuments.some((doc) => doc.sizeBytes > NEAK_EXPORT_LIMITS.maxFileBytes)) {
    limitErrors.push({ code: 'FILE_TOO_LARGE', message: 'Egy melléklet mérete meghaladja az 50 MB-ot.' });
  }
  if (estimatedTotalBytes > NEAK_EXPORT_LIMITS.maxTotalBytes) {
    limitErrors.push({ code: 'ZIP_TOO_LARGE', message: 'A mellékletek összmérete meghaladja a 200 MB-ot.' });
  }
  const warnings = [
    ...recommendedFields.map((f) => `Ajánlott adat hiányzik: ${f.label}.`),
    'A páciensnyomtatványon a születési helyet és az anyja nevét kézzel kell kitölteni.',
    'A 152-es lapon az igazolt társbetegségek és a nyilatkozat kézzel pótolandók.',
  ];
  return {
    isReady: missingFields.length === 0 && checklist.missingDocs.length === 0 && limitErrors.length === 0,
    missingFields: missingFields.map(({ key, label }) => ({ key, label })),
    missingDocTags: checklist.missingDocs.map((r) => r.tag),
    missingDocRules: checklist.missingDocs,
    includedDocuments, estimatedTotalBytes, limitErrors, warnings,
    generatedFiles: NEAK_GENERATED_FILES,
    protocolVersion: checklist.protocolVersion,
    checklistSummary: {
      missingFields: missingFields.length, missingDocs: checklist.missingDocs.length,
      hasErrors: missingFields.length > 0 || checklist.missingDocs.length > 0 || limitErrors.length > 0,
    },
  };
}

export type NeakExportPlan = ReturnType<typeof buildNeakExportPlan> & {
  treatmentContent?: NeakTreatmentContent;
  request?: NeakCase;
  dentalContent?: ReturnType<typeof buildDentalExportContent>;
};

/** Clear the deadline even when a download fails or resolves immediately. */
export async function withNeakDownloadTimeout<T>(download: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      download,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('A melléklet letöltése túllépte az időkorlátot.')), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
