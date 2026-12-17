import { getDbPool } from '@/lib/db';
import { probeColumnExists } from '@/lib/schema-probe';
import {
  REQUIRED_FIELDS,
  REQUIRED_DOC_RULES,
  RESEARCH_FIELD_WEIGHT,
  getMissingRequiredFields,
  requiredFieldSeverity,
  type RequiredField,
  type RequiredFieldSeverity,
} from '@/lib/clinical-rules';
import type { Patient } from '@/lib/types';
import { getPlausibilityWarnings, type PlausibilityWarning } from '@/lib/data-plausibility';
import { isDefectRasterEmpty } from '@/lib/defect-raster';

/** Mindig értelmezhető klinikai tételek száma: kötelező mezők + kötelező dokumentumok. */
const CLINICAL_APPLICABLE = REQUIRED_FIELDS.length + REQUIRED_DOC_RULES.length;

/** A klinikai minimum összsúlya (mezők + dokumentumok). */
const CLINICAL_APPLICABLE_WEIGHT =
  REQUIRED_FIELDS.reduce((sum, f) => sum + f.weight, 0) +
  REQUIRED_DOC_RULES.reduce((sum, r) => sum + r.weight, 0);

/** Tétel-kulcs → súly (klinikai mezők, kötelező dokumentumok). */
const WEIGHT_BY_KEY = new Map<string, number>([
  ...REQUIRED_FIELDS.map((f): [string, number] => [String(f.key), f.weight]),
  ...REQUIRED_DOC_RULES.map((r): [string, number] => [`doc:${r.tag}`, r.weight]),
]);

/** Egy hiányzó tétel súlya (kutatási mezőké egységes). */
export function completenessItemWeight(key: string): number {
  return WEIGHT_BY_KEY.get(key) ?? RESEARCH_FIELD_WEIGHT;
}

/**
 * Súlyozott adat-teljességi pontszám (0–100). A nevező az adott betegre
 * értelmezhető tételek összsúlya, a számláló a meglévők összsúlya — az
 * identitás/diagnózis hiánya (3×) többet nyom, mint egy kontakt-mezőé (1×).
 * Ha semmi nem értelmezhető (elvi eset), 100-at adunk vissza.
 */
export function computeCompletenessScore(input: {
  applicableWeight: number;
  missingWeight: number;
}): number {
  if (input.applicableWeight <= 0) return 100;
  const presentWeight = input.applicableWeight - input.missingWeight;
  const pct = (presentWeight / input.applicableWeight) * 100;
  return Math.max(0, Math.min(100, Math.round(pct)));
}

/**
 * Betegenkénti adat-teljességi (adathiány) riport a Vezetői nézethez.
 *
 * Két, külön kezelt mezőcsoport:
 *  - `clinical`  — NEAK/klinikai minimum protokoll (lib/clinical-rules.ts a forrás),
 *                  hogy a riport egyezzen a betegűrlap checklistájával.
 *  - `research`  — tudományos elemzéshez fontos, FELTÉTELES mezők
 *                  (csak ott hiány, ahol az adott betegre értelmezhető).
 */

export type MissingItemGroup = 'clinical' | 'research';

export type MissingItem = {
  key: string;
  label: string;
  group: MissingItemGroup;
  /**
   * Klinikai tételnél a szigorúság: 'error' = kötelező (alapértelmezés, blokkol),
   * 'warning' = ajánlott (pl. email — jelzés, nem blokkol). Kutatási tételnél nincs.
   */
  severity?: RequiredFieldSeverity;
  /** N/A-jelölt tételnél a hiányzás okkódja (lib/field-na-reasons). */
  reasonCode?: string;
};

/** Ajánlott (nem blokkoló) hiányzó tétel? Csak a `severity: 'warning'` jelölésűek. */
export function isRecommendedMissingItem(item: Pick<MissingItem, 'severity'>): boolean {
  return item.severity === 'warning';
}

/** Csak a szigorúan kötelező (blokkoló) tételek — a klinikai minimum kapujához. */
export function blockingClinicalMissing<T extends Pick<MissingItem, 'severity'>>(items: T[]): T[] {
  return items.filter((i) => !isRecommendedMissingItem(i));
}

export type PatientCompletenessRow = {
  patientId: string;
  patientName: string | null;
  kezeleoorvos: string | null;
  etiologia: string | null;
  /** Hiányzó klinikai tételek — a `severity` különíti el a kötelezőt az ajánlottól. */
  clinicalMissing: MissingItem[];
  researchMissing: MissingItem[];
  /** Klinikai minimum teljesül: nincs KÖTELEZŐ (error) klinikai hiány; az ajánlott nem számít. */
  clinicalComplete: boolean;
  researchComplete: boolean;
  /** Explicit N/A-ként ("nem értelmezhető / nem ismert") megjelölt mezők. */
  naMarked: MissingItem[];
  /** Plauzibilitási figyelmeztetések (pl. hibás TAJ-ellenőrzőszám, lehetetlen dátum). */
  warnings: PlausibilityWarning[];
  /** Az adott betegre értelmezhető (klinikai + kutatási) tételek száma. */
  applicableCount: number;
  /** Adat-teljességi pontszám 0–100 (a meglévő / értelmezhető tételek aránya). */
  completenessScore: number;
  /** Elemzésre kész: nincs sem klinikai, sem kutatási hiány. */
  researchReady: boolean;
  /** Publikációs készültség: elemzésre kész ÉS nincs plauzibilitási figyelmeztetés. */
  publicationReady: boolean;
};

export type FieldGapSummary = {
  key: string;
  label: string;
  group: MissingItemGroup;
  /** Klinikai tételnél: kötelező ('error') vagy ajánlott ('warning'). */
  severity?: RequiredFieldSeverity;
  count: number;
};

export type PatientCompletenessReport = {
  patients: PatientCompletenessRow[];
  summary: {
    total: number;
    clinicalComplete: number;
    clinicalIncomplete: number;
    researchComplete: number;
    /** Elemzésre kész betegek száma (sem klinikai, sem kutatási hiány). */
    researchReady: number;
    /** Publikációs készültség: elemzésre kész ÉS figyelmeztetés-mentes betegek. */
    publicationReady: number;
    /** Plauzibilitási figyelmeztetéssel rendelkező betegek száma. */
    withWarnings: number;
    /** Az összes beteg átlagos adat-teljességi pontszáma (0–100). */
    avgCompletenessScore: number;
    missingOhipT0: number;
    byField: FieldGapSummary[];
  };
};

const ONKO = 'onkológiai kezelés utáni állapot';

/** Kutatási mezők feltételes szabályai (cikkhez fontos változók). */
type ResearchRule = {
  key: string;
  label: string;
  /** Értelmezhető-e az adott betegre? */
  applicable: (r: Record<string, unknown>) => boolean;
  /** Hiányzik-e az adott betegnél? (csak ha applicable) */
  missing: (r: Record<string, unknown>) => boolean;
};

function isBlank(v: unknown): boolean {
  return v === null || v === undefined || (typeof v === 'string' && v.trim() === '');
}

const RESEARCH_RULES: ResearchRule[] = [
  {
    key: 'ohipT0',
    label: 'OHIP-14 kiindulási (T0) kitöltés',
    applicable: () => true,
    missing: (r) => r.has_ohip_t0 !== true,
  },
  {
    // Kódolt diagnózis: a szabad szöveges `diagnozis` (klinikai minimum)
    // mellett a BNO-kód a kutatási elemezhetőség feltétele — mindig
    // alkalmazható, de nem blokkol klinikai kaput.
    key: 'bno',
    label: 'BNO kód',
    applicable: () => true,
    missing: (r) => isBlank(r.bno),
  },
  {
    key: 'tnmStaging',
    label: 'TNM-staging',
    applicable: (r) => r.kezelesre_erkezes_indoka === ONKO,
    missing: (r) => isBlank(r.tnm_staging),
  },
  // Defektus-kiterjedés a raszteren (a Brown / Kovács–Dobák osztályok helyett):
  // ha van defektus, legalább egy bejelölt mező kell.
  {
    key: 'maxillaDefektusRaszter',
    label: 'Maxilladefektus kiterjedése (raszter)',
    applicable: (r) => r.maxilladefektus_van === true,
    missing: (r) => isDefectRasterEmpty('maxilla', r.maxilla_defektus_raszter),
  },
  {
    key: 'mandibulaDefektusRaszter',
    label: 'Mandibuladefektus kiterjedése (raszter)',
    applicable: (r) => r.mandibuladefektus_van === true,
    missing: (r) => isDefectRasterEmpty('mandibula', r.mandibula_defektus_raszter),
  },
  {
    key: 'radioterapiaDozis',
    label: 'Radioterápia dózis',
    applicable: (r) => r.radioterapia === true,
    missing: (r) => isBlank(r.radioterapia_dozis),
  },
  // --- Beutaló orvos által pótolható mezők (beutaló-routing;
  //     lib/missing-data-reminders REFERRER_FILLABLE_KEYS) ---
  {
    key: 'beutaloIndokolas',
    label: 'Beutaló indoklás',
    applicable: (r) => !isBlank(r.beutalo_orvos),
    missing: (r) => isBlank(r.beutalo_indokolas),
  },
  {
    key: 'mutetLeiras',
    label: 'Műtéti leírás',
    applicable: (r) => r.kezelesre_erkezes_indoka === ONKO,
    missing: (r) => isBlank(r.primer_mutet_leirasa) && !r.has_surgery,
  },
  {
    key: 'mutetIdeje',
    label: 'Műtét ideje',
    applicable: (r) => r.kezelesre_erkezes_indoka === ONKO,
    missing: (r) => !r.mutet_ideje && !r.has_surgery_date,
  },
  {
    key: 'szovettan',
    label: 'Szövettani diagnózis',
    applicable: (r) => r.kezelesre_erkezes_indoka === ONKO,
    missing: (r) => isBlank(r.szovettani_diagnozis),
  },
  // --- Beteg által önkitölthető mezők (portál-nudge; az orvost nem terheljük) ---
  // Életmód-adatok: a QoL-elemzések standard zavaró változói (confounderei).
  {
    key: 'dohanyzas',
    label: 'Dohányzási szokások',
    applicable: () => true,
    missing: (r) => isBlank(r.dohanyzas_szam),
  },
  {
    key: 'alkohol',
    label: 'Alkoholfogyasztás',
    applicable: () => true,
    missing: (r) => isBlank(r.alkoholfogyasztas),
  },
  {
    key: 'felsoFogpotlasElegedett',
    label: 'Felső fogpótlás — elégedettség',
    applicable: (r) => r.felso_fogpotlas_van === true,
    missing: (r) => r.felso_fogpotlas_elegedett === null || r.felso_fogpotlas_elegedett === undefined,
  },
  {
    key: 'alsoFogpotlasElegedett',
    label: 'Alsó fogpótlás — elégedettség',
    applicable: (r) => r.also_fogpotlas_van === true,
    missing: (r) => r.also_fogpotlas_elegedett === null || r.also_fogpotlas_elegedett === undefined,
  },
];

/**
 * N/A-ként megjelölhető mező-kulcsok (a feltételes kutatási mezők). A klinikai
 * minimum mezői (név, TAJ, email…) nem jelölhetők N/A-nak.
 */
export const NA_ELIGIBLE_KEYS: ReadonlySet<string> = new Set(
  RESEARCH_RULES.map((r) => r.key),
);

/** Egy N/A-jelölhető kulcs ember által olvasható címkéje (UI / API visszajelzéshez). */
export function naFieldLabel(key: string): string | null {
  return RESEARCH_RULES.find((r) => r.key === key)?.label ?? null;
}

export async function getPatientDataCompleteness(
  options?: { patientId?: string },
): Promise<PatientCompletenessReport> {
  const pool = getDbPool();

  const chartReady = await probeColumnExists(pool,'patient_chart_revisions','revision');
  const params: unknown[] = [];
  let whereClause = '';
  if (options?.patientId) {
    params.push(options.patientId);
    whereClause = `WHERE p.id = $1`;
  }

  const result = await pool.query(
    `SELECT
        p.id,
        p.nev,
        p.nem,
        p.szuletesi_datum,
        p.halal_datum,
        p.taj,
        p.email,
        ku.doktor_neve AS kezeleoorvos_name,
        p.kezeleoorvos AS kezeleoorvos_text,
        a.kezelesre_erkezes_indoka,
        CASE WHEN diagnosis.found THEN diagnosis.data->>'diagnozis' ELSE a.diagnozis END AS diagnozis,
        a.tnm_staging,
        CASE WHEN diagnosis.found THEN diagnosis.data->>'bno' ELSE a.bno END AS bno,
        a.alkoholfogyasztas,
        a.dohanyzas_szam,
        pr.beutalo_orvos,
        ${chartReady?`COALESCE(NULLIF(trim(pr.beutalo_indokolas),''), (
            SELECT c.command->>'indication' FROM patient_chart_revisions c
            WHERE c.patient_id=p.id AND c.kind='referral' ORDER BY c.revision DESC LIMIT 1
        ))`:'pr.beutalo_indokolas'} AS beutalo_indokolas,
        pr.primer_mutet_leirasa,
        pr.mutet_ideje,
        pr.szovettani_diagnozis,
        d.felso_fogpotlas_van,
        d.felso_fogpotlas_elegedett,
        d.also_fogpotlas_van,
        d.also_fogpotlas_elegedett,
        a.maxilla_defektus_raszter,
        a.mandibula_defektus_raszter,
        a.maxilladefektus_van,
        a.mandibuladefektus_van,
        a.radioterapia,
        a.radioterapia_dozis,
        COALESCE(dental.teeth,d.meglevo_fogak) AS meglevo_fogak,
        operations.has_surgery, operations.has_surgery_date,
        COALESCE(op.op_count, 0)::int AS op_count,
        EXISTS (
          SELECT 1 FROM ohip14_responses o
          WHERE o.patient_id = p.id AND o.timepoint = 'T0'
        ) AS has_ohip_t0,
        COALESCE(na.keys, ARRAY[]::text[]) AS na_keys,
        COALESCE(na.reason_map, '{}'::json) AS na_reason_map
     FROM patients p
     LEFT JOIN patient_anamnesis a ON a.patient_id = p.id
     LEFT JOIN patient_dental_status d ON d.patient_id = p.id
     LEFT JOIN patient_referral pr ON pr.patient_id = p.id
     LEFT JOIN users ku ON ku.id = p.kezeleoorvos_user_id
     LEFT JOIN LATERAL (
        SELECT true AS found, r.content->'anamnesis' AS data
        FROM episode_clinical_reviews r WHERE r.patient_id=p.id
          AND COALESCE(NULLIF(r.content#>>'{anamnesis,diagnozis}',''), NULLIF(r.content#>>'{anamnesis,bno}','')) IS NOT NULL
        ORDER BY r.effective_on DESC,r.recorded_at DESC,r.version DESC,r.id DESC LIMIT 1
     ) diagnosis ON true
     LEFT JOIN LATERAL (
        SELECT r.content#>'{dental,meglevoFogak}' AS teeth
        FROM episode_clinical_reviews r WHERE r.patient_id=p.id
          AND jsonb_typeof(r.content#>'{dental,meglevoFogak}')='object'
          AND r.content#>'{dental,meglevoFogak}' <> '{}'::jsonb
        ORDER BY r.effective_on DESC,r.recorded_at DESC,r.version DESC,r.id DESC LIMIT 1
     ) dental ON true
     LEFT JOIN LATERAL (
       SELECT bool_or(NULLIF(trim(op->>'procedure'),'') IS NOT NULL) AS has_surgery,
              bool_or(COALESCE(NULLIF(op->>'occurredOn',''),NULLIF(op->>'approximateDate','')) IS NOT NULL) AS has_surgery_date
       FROM (
         SELECT DISTINCT ON (op->>'id') op FROM (
           SELECT s.op, NULL::bigint AS revision,r.effective_on,r.version,r.recorded_at,r.id
           FROM episode_clinical_reviews r CROSS JOIN LATERAL jsonb_array_elements(r.content->'surgeries') s(op)
           WHERE r.patient_id=p.id
           ${chartReady?`UNION ALL
             SELECT c.command->'surgery',c.revision,NULL,NULL,c.recorded_at,NULL
             FROM patient_chart_revisions c WHERE c.patient_id=p.id AND c.kind='surgery'`:''}
         ) grouped_ops ORDER BY op->>'id', revision DESC NULLS LAST,effective_on DESC,recorded_at DESC,version DESC,id DESC
       ) chart_ops
     ) operations ON true
     LEFT JOIN LATERAL (
        SELECT array_agg(field_key) AS keys,
               json_object_agg(field_key, reason_code) AS reason_map
        FROM patient_field_na
        WHERE patient_id = p.id
     ) na ON true
     LEFT JOIN LATERAL (
        SELECT COUNT(*)::int AS op_count
        FROM patient_documents pd
        WHERE pd.patient_id = p.id
          AND EXISTS (
            SELECT 1
            FROM jsonb_array_elements_text(COALESCE(pd.tags, '[]'::jsonb)) tg
            WHERE lower(tg) = 'op'
          )
     ) op ON true
     ${whereClause}
     ORDER BY p.nev ASC NULLS LAST`,
    params,
  );

  const fieldGapMap = new Map<string, FieldGapSummary>();
  const bump = (item: MissingItem) => {
    const existing = fieldGapMap.get(item.key);
    if (existing) existing.count += 1;
    else
      fieldGapMap.set(item.key, {
        key: item.key,
        label: item.label,
        group: item.group,
        severity: item.severity,
        count: 1,
      });
  };

  let clinicalComplete = 0;
  let researchComplete = 0;
  let researchReadyCount = 0;
  let publicationReadyCount = 0;
  let withWarnings = 0;
  let scoreSum = 0;
  let missingOhipT0 = 0;

  const patients: PatientCompletenessRow[] = result.rows.map((row) => {
    // --- Klinikai minimum (clinical-rules.ts a forrás) ---
    const patientLike = {
      nev: row.nev,
      nem: row.nem,
      szuletesiDatum: row.szuletesi_datum,
      taj: row.taj,
      email: row.email,
      kezelesreErkezesIndoka: row.kezelesre_erkezes_indoka,
      diagnozis: row.diagnozis,
      meglevoFogak: normalizeFogak(row.meglevo_fogak),
    } as unknown as Patient;

    const clinicalMissing: MissingItem[] = getMissingRequiredFields(patientLike).map(
      (f: RequiredField) => ({
        key: String(f.key),
        label: f.label,
        group: 'clinical' as const,
        severity: requiredFieldSeverity(f),
      }),
    );

    // Az OP ajánlott, a lelet véglegesítését nem akadályozza.
    const opRule = REQUIRED_DOC_RULES.find((r) => r.tag === 'op');
    if (opRule && (row.op_count ?? 0) < opRule.minCount) {
      clinicalMissing.push({ key: 'doc:op', label: opRule.label, group: 'clinical', severity: 'warning' });
    }

    // --- Kutatási mezők (feltételes) ---
    // Egy mező "rendezett", ha ki van töltve VAGY explicit N/A-ként megjelölt.
    const naKeys = new Set<string>((row.na_keys as string[] | null) ?? []);
    const naReasonMap = (row.na_reason_map as Record<string, string> | null) ?? {};
    const researchMissing: MissingItem[] = [];
    const naMarked: MissingItem[] = [];
    let researchApplicable = 0;
    for (const rule of RESEARCH_RULES) {
      if (!rule.applicable(row)) continue;
      researchApplicable += 1;
      if (naKeys.has(rule.key)) {
        const reasonCode = naReasonMap[rule.key];
        naMarked.push({ key: rule.key, label: rule.label, group: 'research', reasonCode });
        // 'meg_nem_kerdeztek': dokumentált ok, de a mező elintézendő hiány
        // marad (score-ban, kapukban, emlékeztetőkben látszik). A többi kód
        // rendezetté teszi a mezőt.
        if (reasonCode !== 'meg_nem_kerdeztek') continue;
        if (rule.missing(row)) {
          researchMissing.push({ key: rule.key, label: rule.label, group: 'research', reasonCode });
        }
        continue;
      }
      if (rule.missing(row)) {
        researchMissing.push({ key: rule.key, label: rule.label, group: 'research' });
      }
    }

    clinicalMissing.forEach(bump);
    researchMissing.forEach(bump);

    // A klinikai minimum kapuja csak a KÖTELEZŐ tételeken múlik — az ajánlott
    // (pl. email) hiánya a pontszámban látszik, de nem teszi hiányossá a beteget.
    const isClinicalComplete = blockingClinicalMissing(clinicalMissing).length === 0;
    const isResearchComplete = researchMissing.length === 0;
    const isResearchReady = isClinicalComplete && isResearchComplete;
    const applicableCount = CLINICAL_APPLICABLE + researchApplicable;
    const missingWeight = [...clinicalMissing, ...researchMissing].reduce(
      (sum, item) => sum + completenessItemWeight(item.key),
      0,
    );
    const completenessScore = computeCompletenessScore({
      applicableWeight: CLINICAL_APPLICABLE_WEIGHT + researchApplicable * RESEARCH_FIELD_WEIGHT,
      missingWeight,
    });

    const warnings = getPlausibilityWarnings({
      taj: row.taj as string | null,
      szuletesiDatum: row.szuletesi_datum ? String(row.szuletesi_datum) : null,
      halalDatum: row.halal_datum ? String(row.halal_datum) : null,
      meglevoFogak: row.meglevo_fogak as Record<string, unknown> | null,
    });

    // Publikációs készültség: elemzésre kész ÉS nincs plauzibilitási gyanú.
    const isPublicationReady = isResearchReady && warnings.length === 0;

    if (isClinicalComplete) clinicalComplete += 1;
    if (isResearchComplete) researchComplete += 1;
    if (isResearchReady) researchReadyCount += 1;
    if (isPublicationReady) publicationReadyCount += 1;
    if (warnings.length > 0) withWarnings += 1;
    scoreSum += completenessScore;
    if (row.has_ohip_t0 !== true) missingOhipT0 += 1;

    return {
      patientId: row.id as string,
      patientName: (row.nev as string) ?? null,
      kezeleoorvos: (row.kezeleoorvos_name as string) || (row.kezeleoorvos_text as string) || null,
      etiologia: (row.kezelesre_erkezes_indoka as string) ?? null,
      clinicalMissing,
      researchMissing,
      clinicalComplete: isClinicalComplete,
      researchComplete: isResearchComplete,
      naMarked,
      warnings,
      applicableCount,
      completenessScore,
      researchReady: isResearchReady,
      publicationReady: isPublicationReady,
    };
  });

  const byField = Array.from(fieldGapMap.values()).sort(
    (a, b) => b.count - a.count || a.label.localeCompare(b.label, 'hu'),
  );

  return {
    patients,
    summary: {
      total: patients.length,
      clinicalComplete,
      clinicalIncomplete: patients.length - clinicalComplete,
      researchComplete,
      researchReady: researchReadyCount,
      publicationReady: publicationReadyCount,
      withWarnings,
      avgCompletenessScore: patients.length > 0 ? Math.round(scoreSum / patients.length) : 100,
      missingOhipT0,
      byField,
    },
  };
}

/**
 * Egyetlen beteg adat-teljességi sora (a teljes riporttal azonos logikából).
 * Mentés utáni tanácsadó visszajelzéshez — nem blokkol, csak jelez.
 */
export async function getPatientCompletenessRow(
  patientId: string,
): Promise<PatientCompletenessRow | null> {
  const report = await getPatientDataCompleteness({ patientId });
  return report.patients[0] ?? null;
}

/** JSONB-ből érkező fogazati státusz normalizálása a hiány-ellenőrzéshez. */
function normalizeFogak(v: unknown): Record<string, unknown> | undefined {
  if (v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v as object).length > 0) {
    return v as Record<string, unknown>;
  }
  return undefined; // null / {} → hiányzónak számít
}
