import { NextResponse } from 'next/server';
import { getDbPool } from '@/lib/db';
import { authedHandler } from '@/lib/api/route-handler';
import {
  blockingClinicalMissing,
  getPatientCompletenessRow,
} from '@/lib/patient-data-completeness';

export const dynamic = 'force-dynamic';

/**
 * GET /api/patients/[id]/completeness
 * Egy beteg adat-teljességi pontszáma + hiánylistája a betegkartonon
 * megjelenő finom mutatóhoz. (A vezetői, betegek közti riport az
 * /api/patients/data-completeness alatt, csak adminnak.)
 */
export const GET = authedHandler(async (_req, { params, auth }) => {
  const row = await getPatientCompletenessRow(params.id);
  if (!row) {
    return NextResponse.json({ error: 'Beteg nem található' }, { status: 404 });
  }

  const blocking = blockingClinicalMissing(row.clinicalMissing);

  // Match clinical GET permissions. Only finalized, non-superseded answers
  // are shared between episodes. A control without an answer is not a denial.
  const allowed = !auth.restrictedView && ['admin', 'fogpótlástanász', 'beutalo_orvos'].includes(auth.role);
  const allergy = allowed ? (await getDbPool().query(
    `SELECT r.effective_on::text AS day,
            r.content #>> '{guided,fields,allergy}' AS status,
            r.content #>> '{guided,fields,allergen}' AS detail
       FROM episode_clinical_reviews r
      WHERE r.patient_id = $1 AND r.content #>> '{guided,fields,allergy}' IN ('Nem jelez','Igazolt','Gyanú')
        AND NOT EXISTS (SELECT FROM episode_clinical_reviews later WHERE later.patient_id = r.patient_id
          AND later.content #>> '{guided,supersedesReviewId}' = r.id::text)
      ORDER BY r.effective_on DESC, r.recorded_at DESC, r.version DESC LIMIT 1`, [params.id],
  )).rows[0] : null;

  return NextResponse.json({
    ...(allergy && allergy.status !== 'Nem jelez' ? { allergy } : {}),
    score: row.completenessScore,
    // Kötelező klinikai hiányok száma — az ajánlott (pl. email) nem számít ide.
    clinicalMissing: blocking.length,
    // Ajánlott, nem kötelező hiányok (severity 'warning'): jelzés, nem kapu.
    recommendedMissing: row.clinicalMissing.length - blocking.length,
    researchMissing: row.researchMissing.length,
    clinicalComplete: row.clinicalComplete,
    // Tételes hiánylista a betegkartonon megjelenő, deep-linkelhető checklisthez.
    clinicalMissingItems: row.clinicalMissing.map((m) => ({
      key: m.key,
      label: m.label,
      severity: m.severity ?? 'error',
    })),
    researchMissingItems: row.researchMissing.map((m) => ({ key: m.key, label: m.label })),
  }, { headers: { 'Cache-Control': 'private, no-store' } });
});
