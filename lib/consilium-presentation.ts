import { getDbPool } from '@/lib/db';
import { getPatientChart } from '@/lib/patient-chart/service';
import { logger } from '@/lib/logger';
import { getBnoKodToNevMap, resolveBnoFieldToHungarianLabels } from '@/lib/bno-codes-data';
import { normalizeChecklist, normalizeSessionAttendees, type ChecklistEntry } from '@/lib/consilium';
import type { ConsiliumPrepCommentSnapshot } from '@/lib/consilium-view-helpers';

export type { ConsiliumPrepCommentSnapshot } from '@/lib/consilium-view-helpers';
import { patientStageOptions } from '@/lib/types/episode';
import { OHIP14_TIMEPOINTS, type OHIP14Timepoint } from '@/lib/types/ohip14';
import { legacyPatientStageToCode, LEGACY_MERGED_STAGE_EVENT_ID_PREFIX } from '@/lib/legacy-patient-stage-map';
import { stageTimelineDedupeKey } from '@/lib/stage-timeline-merge';

const OP_TAG_FILTER = `(
  tags @> '["orthopantomogram"]'::jsonb
  OR tags @> '["OP"]'::jsonb
  OR tags::text ILIKE '%orthopantomogram%'
  OR tags::text ILIKE '%"OP"%'
)`;

const FOTO_TAG_FILTER = `(
  tags @> '["foto"]'::jsonb
  OR tags::text ILIKE '%"foto"%'
  OR tags::text ILIKE '%foto%'
)`;

function isImageMime(mime: string | null | undefined): boolean {
  return !!mime && mime.startsWith('image/');
}

type PatientDocRow = {
  id: string;
  mimeType: string | null;
  filename: string | null;
  uploadedAt: Date | null;
};

export type MediaPreviewItem = {
  documentId: string;
  previewUrl: string;
  filename: string | null;
  uploadedAt: string | null;
};

type MediaBucketSummary = {
  totalCount: number;
  imageCount: number;
  previews: MediaPreviewItem[];
};

const MAX_TIMELINE_STAGE_ROWS = 500;
/** Vetítés: ennyi fotó meta + URL kerülhet egy payloadba (thumbnail inline URL). */
const MAX_PHOTO_PREVIEWS_IN_PRESENTATION = 800;

export type PresentationTimelineStage = {
  id: string;
  stageCode: string;
  stageLabel: string;
  at: string;
  note: string | null;
  authorDisplay: string | null;
  /** users.role, ha a szerző emailje egyezik egy aktív felhasználóval */
  authorRole: string | null;
};

export type PresentationTimelineEpisode = {
  id: string;
  reason: string | null;
  status: string | null;
  chiefComplaint: string | null;
  caseTitle: string | null;
  openedAt: string | null;
  closedAt: string | null;
  episodeCreatedBy: string | null;
  /** users.role, ha az epizód created_by emailje egyezik egy aktív felhasználóval */
  episodeCreatedByRole: string | null;
  stages: PresentationTimelineStage[];
};

export type PatientPresentationSummary = {
  patientId: string;
  visible: boolean;
  missingPatient: boolean;
  name: string | null;
  taj: string | null;
  birthYear: number | null;
  age: number | null;
  /** Irányítószám, város, közterület egy sorban; üres ha nincs adat. */
  addressDisplay: string | null;
  diagnozis: string | null;
  bnoDescription: string | null;
  beutaloOrvos: string | null;
  beutaloIntezmeny: string | null;
  tnmStaging: string | null;
  primerMutetLeirasa: string | null;
  chartReason?: string | null;
  chartSurgeries?: string | null;
  diagnosisDay?: string | null;
  radioterapia: boolean;
  radioterapiaDozis: string | null;
  radioterapiaDatumIntervallum: string | null;
  chemoterapia: boolean;
  chemoterapiaLeiras: string | null;
  ohip14Summary: Partial<
    Record<
      OHIP14Timepoint,
      {
        totalScore: number | null;
        completedAt: string | null;
        functionalLimitationScore: number | null;
        physicalPainScore: number | null;
        psychologicalDiscomfortScore: number | null;
        physicalDisabilityScore: number | null;
        psychologicalDisabilityScore: number | null;
        socialDisabilityScore: number | null;
        handicapScore: number | null;
      }
    >
  >;
  episodeLabel: string | null;
  stage: {
    stageCode: string | null;
    stageLabel: string | null;
    stageDate: string | null;
    notes: string | null;
    episodeId: string | null;
  } | null;
  meglevoFogak: Record<string, unknown>;
  meglevoImplantatumok: Record<string, string>;
  nemIsmertPoziciokbanImplantatum: boolean;
  nemIsmertPoziciokbanImplantatumReszletek: string | null;
  /** Epizódok és stádium napló (vetítés bal oszlop); üres tömb, ha nincs adat vagy hiba. */
  careTimeline: PresentationTimelineEpisode[];
};

export type ItemMediaSummary = {
  opPreview: MediaBucketSummary;
  photoPreview: MediaBucketSummary;
  error: string | null;
};

/** Egy konzílium-tétel a vetítés / előkészítő API válaszában. */
export type ConsiliumPresentationItem = {
  id: string;
  sortOrder: number;
  patientId: string;
  discussionState: { discussed: boolean; checklist: ChecklistEntry[] };
  patientSummary: PatientPresentationSummary;
  mediaSummary: ItemMediaSummary;
  /** Linkes előkészítőből; az éles vetítésen megjelenítve, nem írható felül a verdiktet. */
  prepComments: ConsiliumPrepCommentSnapshot[];
};

function parseJsonObjectRecord(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw === 'string') {
    try {
      const j = JSON.parse(raw) as unknown;
      if (j && typeof j === 'object' && !Array.isArray(j)) {
        return j as Record<string, unknown>;
      }
    } catch {
      /* ignore */
    }
  }
  return {};
}

function ageFromBirthDate(birth: Date | null | undefined): number | null {
  if (!birth) return null;
  const d = new Date(birth);
  if (Number.isNaN(d.getTime())) return null;
  const today = new Date();
  let age = today.getFullYear() - d.getFullYear();
  const m = today.getMonth() - d.getMonth();
  if (m < 0 || (m === 0 && today.getDate() < d.getDate())) age--;
  return age;
}

/** Irányítószám, város, utca egy sorban (vetítéshez). */
function formatHungarianAddress(
  zip: string | null | undefined,
  city: string | null | undefined,
  street: string | null | undefined,
): string | null {
  const z = zip?.trim() || '';
  const c = city?.trim() || '';
  const s = street?.trim() || '';
  const head = [z, c].filter(Boolean).join(' ');
  const parts = [head, s].filter(Boolean);
  return parts.length ? parts.join(', ') : null;
}

function legacyHungarianStageLabel(stageSlug: string): string {
  const o = patientStageOptions.find((x) => (x.value as string) === stageSlug);
  return o?.label ?? stageSlug;
}

function isoDate(d: Date | string | null | undefined): string | null {
  if (d == null) return null;
  const x = d instanceof Date ? d : new Date(d);
  if (Number.isNaN(x.getTime())) return null;
  return x.toISOString();
}

export async function loadPatientCareTimeline(patientId: string): Promise<PresentationTimelineEpisode[]> {
  const pool = getDbPool();
  try {
    const tCheck = await pool.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public'
         AND table_name IN ('patient_episodes', 'stage_events', 'patient_stages')`,
    );
    const names = new Set(tCheck.rows.map((r) => r.table_name));
    if (!names.has('patient_episodes')) return [];
    if (!names.has('stage_events')) return [];

    const epResult = await pool.query(
      `SELECT e.id, e.reason, e.status,
              e.chief_complaint as "chiefComplaint",
              e.case_title as "caseTitle",
              e.opened_at as "openedAt",
              e.closed_at as "closedAt",
              e.created_by as "createdBy",
              u_ep.role as "episodeCreatedByRole"
       FROM patient_episodes e
       LEFT JOIN users u_ep ON lower(btrim(u_ep.email)) = lower(btrim(e.created_by))
       WHERE e.patient_id = $1::uuid
       ORDER BY COALESCE(e.opened_at, e.created_at) DESC NULLS LAST`,
      [patientId],
    );

    type RawEv = {
      id: string;
      episodeId: string;
      stageCode: string;
      stageLabel: string | null;
      at: Date;
      note: string | null;
      authorDisplay: string | null;
      authorRole: string | null;
    };

    const se = await pool.query(
      `SELECT se.id, se.episode_id as "episodeId", se.stage_code as "stageCode",
              se.at, se.note,
              sc.label_hu as "stageLabel",
              COALESCE(NULLIF(btrim(u.doktor_neve), ''), NULLIF(btrim(se.created_by), '')) as "authorDisplay",
              u.role as "authorRole"
       FROM stage_events se
       JOIN patient_episodes e ON e.id = se.episode_id
       LEFT JOIN stage_catalog sc ON sc.code = se.stage_code AND sc.reason = e.reason
       LEFT JOIN users u ON lower(btrim(u.email)) = lower(btrim(se.created_by))
       WHERE se.patient_id = $1::uuid
       ORDER BY se.at ASC`,
      [patientId],
    );

    const combined: RawEv[] = se.rows.map((row) => ({
      id: String(row.id),
      episodeId: row.episodeId,
      stageCode: String(row.stageCode),
      stageLabel: row.stageLabel ? String(row.stageLabel) : null,
      at: row.at instanceof Date ? row.at : new Date(row.at),
      note: row.note != null ? String(row.note) : null,
      authorDisplay: row.authorDisplay != null ? String(row.authorDisplay) : null,
      authorRole: row.authorRole != null ? String(row.authorRole) : null,
    }));

    const migratedKeys = new Set(
      combined.map((ev) => stageTimelineDedupeKey(ev.episodeId, ev.stageCode, ev.at)),
    );

    if (names.has('patient_stages')) {
      const ps = await pool.query(
        `SELECT ps.id, ps.episode_id as "episodeId", ps.stage,
                ps.stage_date as "at", ps.notes as "note",
                COALESCE(NULLIF(btrim(u.doktor_neve), ''), NULLIF(btrim(ps.created_by), '')) as "authorDisplay",
                u.role as "authorRole"
         FROM patient_stages ps
         LEFT JOIN users u ON lower(btrim(u.email)) = lower(btrim(ps.created_by))
         WHERE ps.patient_id = $1::uuid
           AND ps.episode_id IS NOT NULL
         ORDER BY ps.stage_date ASC`,
        [patientId],
      );
      for (const row of ps.rows) {
        const eid = row.episodeId as string;
        const at = row.at instanceof Date ? row.at : new Date(row.at);
        const legacyStage = String(row.stage);
        const mappedCode = legacyPatientStageToCode(legacyStage);
        const key = stageTimelineDedupeKey(eid, mappedCode, at);
        if (migratedKeys.has(key)) continue;
        combined.push({
          id: `${LEGACY_MERGED_STAGE_EVENT_ID_PREFIX}${row.id}`,
          episodeId: eid,
          stageCode: mappedCode,
          stageLabel: legacyHungarianStageLabel(legacyStage),
          at,
          note: row.note != null ? String(row.note) : null,
          authorDisplay: row.authorDisplay != null ? String(row.authorDisplay) : null,
          authorRole: row.authorRole != null ? String(row.authorRole) : null,
        });
      }
    }

    let merged = combined;
    if (merged.length > MAX_TIMELINE_STAGE_ROWS) {
      merged.sort((a, b) => b.at.getTime() - a.at.getTime());
      merged = merged.slice(0, MAX_TIMELINE_STAGE_ROWS);
      logger.warn('[consilium-presentation] timeline truncated', {
        patientId,
        kept: MAX_TIMELINE_STAGE_ROWS,
      });
    }
    merged.sort((a, b) => a.at.getTime() - b.at.getTime());

    const byEp = new Map<string, RawEv[]>();
    for (const ev of merged) {
      const list = byEp.get(ev.episodeId) ?? [];
      list.push(ev);
      byEp.set(ev.episodeId, list);
    }

    const toStage = (ev: RawEv): PresentationTimelineStage => ({
      id: ev.id,
      stageCode: ev.stageCode,
      stageLabel: (ev.stageLabel && ev.stageLabel.trim()) || ev.stageCode,
      at: isoDate(ev.at) ?? new Date(0).toISOString(),
      note: ev.note,
      authorDisplay: ev.authorDisplay,
      authorRole: ev.authorRole,
    });

    const episodeRows: PresentationTimelineEpisode[] = [];
    const seenEp = new Set<string>();

    const pushEpisode = (
      row: {
        id: string;
        reason: unknown;
        status: unknown;
        chiefComplaint: unknown;
        caseTitle: unknown;
        openedAt: unknown;
        closedAt: unknown;
        createdBy: unknown;
        episodeCreatedByRole?: unknown;
      },
      stages: RawEv[],
    ) => {
      seenEp.add(row.id);
      episodeRows.push({
        id: row.id,
        reason: row.reason != null ? String(row.reason) : null,
        status: row.status != null ? String(row.status) : null,
        chiefComplaint: row.chiefComplaint != null ? String(row.chiefComplaint) : null,
        caseTitle: row.caseTitle != null ? String(row.caseTitle) : null,
        openedAt: isoDate(row.openedAt as Date | null),
        closedAt: isoDate(row.closedAt as Date | null),
        episodeCreatedBy: row.createdBy != null ? String(row.createdBy) : null,
        episodeCreatedByRole:
          row.episodeCreatedByRole != null && String(row.episodeCreatedByRole).trim() !== ''
            ? String(row.episodeCreatedByRole)
            : null,
        stages: stages.map(toStage),
      });
    };

    for (const row of epResult.rows) {
      pushEpisode(row, byEp.get(row.id) ?? []);
    }

    for (const [eid, stages] of Array.from(byEp.entries())) {
      if (seenEp.has(eid)) continue;
      pushEpisode(
        {
          id: eid,
          reason: null,
          status: null,
          chiefComplaint: 'Régi stádium napló (epizód részletei nem elérhetők)',
          caseTitle: null,
          openedAt: null,
          closedAt: null,
          createdBy: null,
          episodeCreatedByRole: null,
        },
        stages,
      );
    }

    const latestTs = (ep: PresentationTimelineEpisode) => {
      let t = ep.openedAt ? new Date(ep.openedAt).getTime() : 0;
      for (const s of ep.stages) t = Math.max(t, new Date(s.at).getTime());
      return t;
    };
    episodeRows.sort((a, b) => latestTs(b) - latestTs(a));

    return episodeRows;
  } catch (e) {
    logger.warn('[consilium-presentation] care timeline failed', { patientId, error: String(e) });
    return [];
  }
}

async function latestStageSummary(patientId: string): Promise<{
  stageCode: string | null;
  stageLabel: string | null;
  stageDate: string | null;
  notes: string | null;
  episodeId: string | null;
}> {
  const pool = getDbPool();
  try {
    const hasEvents = await pool.query(
      `SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'stage_events'`,
    );
    const hasPs = await pool.query(
      `SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'patient_stages'`,
    );

    type SeRow = {
      stageCode: string;
      stageDate: Date;
      notes: string | null;
      episodeId: string;
      stageLabel: string | null;
    };
    let bestSe: SeRow | null = null;
    const eventDedupeKeys = new Set<string>();

    if (hasEvents.rows.length > 0) {
      const r = await pool.query(
        `SELECT
           se.stage_code as "stageCode",
           se.at as "stageDate",
           se.note as "notes",
           se.episode_id as "episodeId",
           sc.label_hu as "stageLabel"
         FROM stage_events se
         JOIN patient_episodes e ON e.id = se.episode_id
         LEFT JOIN stage_catalog sc ON sc.code = se.stage_code AND sc.reason = e.reason
         WHERE se.patient_id = $1`,
        [patientId],
      );
      for (const row of r.rows) {
        const at = row.stageDate instanceof Date ? row.stageDate : new Date(row.stageDate);
        const code = String(row.stageCode);
        const eid = String(row.episodeId);
        eventDedupeKeys.add(stageTimelineDedupeKey(eid, code, at));
        if (!bestSe || at.getTime() > bestSe.stageDate.getTime()) {
          bestSe = {
            stageCode: code,
            stageDate: at,
            notes: row.notes ?? null,
            episodeId: eid,
            stageLabel: row.stageLabel != null ? String(row.stageLabel) : null,
          };
        }
      }
    }

    let bestPs: {
      stageCode: string;
      stageDate: Date;
      notes: string | null;
      episodeId: string;
      stageLabel: string;
    } | null = null;

    if (hasPs.rows.length > 0) {
      const pr = await pool.query(
        `SELECT episode_id as "episodeId", stage, stage_date as "stageDate", notes
         FROM patient_stages
         WHERE patient_id = $1 AND episode_id IS NOT NULL`,
        [patientId],
      );
      for (const row of pr.rows) {
        const at = row.stageDate instanceof Date ? row.stageDate : new Date(row.stageDate);
        const legacyStage = String(row.stage);
        const code = legacyPatientStageToCode(legacyStage);
        const eid = String(row.episodeId);
        const key = stageTimelineDedupeKey(eid, code, at);
        if (eventDedupeKeys.has(key)) continue;
        const label = legacyHungarianStageLabel(legacyStage);
        if (!bestPs || at.getTime() > bestPs.stageDate.getTime()) {
          bestPs = {
            stageCode: code,
            stageDate: at,
            notes: row.notes ?? null,
            episodeId: eid,
            stageLabel: label,
          };
        }
      }
    }

    const pickPs = bestPs && (!bestSe || bestPs.stageDate.getTime() > bestSe.stageDate.getTime());
    if (pickPs && bestPs) {
      return {
        stageCode: bestPs.stageCode,
        stageLabel: bestPs.stageLabel,
        stageDate: bestPs.stageDate.toISOString(),
        notes: bestPs.notes,
        episodeId: bestPs.episodeId,
      };
    }
    if (bestSe) {
      return {
        stageCode: bestSe.stageCode,
        stageLabel: bestSe.stageLabel,
        stageDate: bestSe.stageDate.toISOString(),
        notes: bestSe.notes,
        episodeId: bestSe.episodeId,
      };
    }
  } catch (e) {
    logger.warn('[consilium-presentation] latestStageSummary failed', { patientId, error: String(e) });
  }

  try {
    const legacy = await pool.query(
      `SELECT episode_id as "episodeId", stage as "stageCode", stage_date as "stageDate", notes
       FROM patient_current_stage
       WHERE patient_id = $1
       LIMIT 1`,
      [patientId],
    );
    if (legacy.rows.length > 0) {
      const row = legacy.rows[0];
      return {
        stageCode: row.stageCode ?? null,
        stageLabel: null,
        stageDate: row.stageDate?.toISOString?.() ?? null,
        notes: row.notes ?? null,
        episodeId: row.episodeId ?? null,
      };
    }
  } catch {
    // patient_current_stage may not exist
  }

  return { stageCode: null, stageLabel: null, stageDate: null, notes: null, episodeId: null };
}

async function loadPatientOhip14Summary(
  patientId: string,
): Promise<PatientPresentationSummary['ohip14Summary']> {
  const pool = getDbPool();
  try {
    const hasTable = await pool.query(
      `SELECT 1
       FROM information_schema.tables
       WHERE table_schema = 'public' AND table_name = 'ohip14_responses'`,
    );
    if (hasTable.rows.length === 0) return {};
    const result = await pool.query<{
      timepoint: OHIP14Timepoint;
      totalScore: number | null;
      completedAt: Date | null;
      functionalLimitationScore: number | null;
      physicalPainScore: number | null;
      psychologicalDiscomfortScore: number | null;
      physicalDisabilityScore: number | null;
      psychologicalDisabilityScore: number | null;
      socialDisabilityScore: number | null;
      handicapScore: number | null;
    }>(
      `SELECT DISTINCT ON (timepoint)
         timepoint,
         total_score as "totalScore",
         completed_at as "completedAt",
         functional_limitation_score as "functionalLimitationScore",
         physical_pain_score as "physicalPainScore",
         psychological_discomfort_score as "psychologicalDiscomfortScore",
         physical_disability_score as "physicalDisabilityScore",
         psychological_disability_score as "psychologicalDisabilityScore",
         social_disability_score as "socialDisabilityScore",
         handicap_score as "handicapScore"
       FROM ohip14_responses
       WHERE patient_id = $1::uuid
         AND timepoint = ANY($2::text[])
       ORDER BY timepoint, completed_at DESC NULLS LAST, created_at DESC`,
      [patientId, [...OHIP14_TIMEPOINTS]],
    );
    const out: PatientPresentationSummary['ohip14Summary'] = {};
    for (const row of result.rows) {
      out[row.timepoint] = {
        totalScore: row.totalScore ?? null,
        completedAt: row.completedAt instanceof Date ? row.completedAt.toISOString() : null,
        functionalLimitationScore: row.functionalLimitationScore ?? null,
        physicalPainScore: row.physicalPainScore ?? null,
        psychologicalDiscomfortScore: row.psychologicalDiscomfortScore ?? null,
        physicalDisabilityScore: row.physicalDisabilityScore ?? null,
        psychologicalDisabilityScore: row.psychologicalDisabilityScore ?? null,
        socialDisabilityScore: row.socialDisabilityScore ?? null,
        handicapScore: row.handicapScore ?? null,
      };
    }
    return out;
  } catch (e) {
    logger.warn('[consilium-presentation] ohip14 summary failed', { patientId, error: String(e) });
    return {};
  }
}

async function mediaSummaryForPatient(patientId: string) {
  const pool = getDbPool();
  const imageClause = `mime_type IS NOT NULL AND mime_type ILIKE 'image/%'`;
  const [opList, fotoList, fotoCountRow] = await Promise.all([
    pool.query(
      `SELECT id, mime_type as "mimeType", filename, uploaded_at as "uploadedAt"
       FROM patient_documents
       WHERE patient_id = $1 AND ${imageClause} AND ${OP_TAG_FILTER}
       ORDER BY uploaded_at DESC
       LIMIT 50`,
      [patientId],
    ),
    pool.query(
      `SELECT id, mime_type as "mimeType", filename, uploaded_at as "uploadedAt"
       FROM patient_documents
       WHERE patient_id = $1 AND ${imageClause} AND ${FOTO_TAG_FILTER}
       ORDER BY uploaded_at DESC
       LIMIT $2`,
      [patientId, MAX_PHOTO_PREVIEWS_IN_PRESENTATION],
    ),
    pool.query<{ c: string }>(
      `SELECT COUNT(*)::text as c
       FROM patient_documents
       WHERE patient_id = $1::uuid AND ${imageClause} AND ${FOTO_TAG_FILTER}`,
      [patientId],
    ),
  ]);

  const mapOpPreviews = (rows: PatientDocRow[]) =>
    rows
      .filter((r) => isImageMime(r.mimeType))
      .slice(0, 4)
      .map((r) => ({
        documentId: r.id,
        previewUrl: `/api/patients/${patientId}/documents/${r.id}?inline=true`,
        filename: r.filename,
        uploadedAt: r.uploadedAt?.toISOString?.() ?? null,
      }));

  const mapFotoPreviews = (rows: PatientDocRow[]) =>
    rows
      .filter((r) => isImageMime(r.mimeType))
      .map((r) => ({
        documentId: r.id,
        previewUrl: `/api/patients/${patientId}/documents/${r.id}?inline=true`,
        filename: r.filename,
        uploadedAt: r.uploadedAt?.toISOString?.() ?? null,
      }));

  const fotoImageRows = fotoList.rows.filter((r) => isImageMime(r.mimeType));
  const fotoTotalImages = Number.parseInt(fotoCountRow.rows[0]?.c ?? '0', 10) || fotoImageRows.length;

  return {
    op: {
      totalCount: opList.rows.length,
      imageCount: opList.rows.filter((r) => isImageMime(r.mimeType)).length,
      previews: mapOpPreviews(opList.rows),
    },
    foto: {
      totalCount: fotoTotalImages,
      imageCount: fotoImageRows.length,
      previews: mapFotoPreviews(fotoList.rows),
    },
  };
}

type ItemRow = {
  id: string;
  patientId: string;
  sortOrder: number;
  discussed: boolean;
  checklist: unknown;
};

type DelegatedChecklistTaskSnapshot = {
  id: string;
  checklistKey: string;
  title: string;
  status: string;
  assigneeUserId: string;
  assigneeName: string;
  createdByUserId: string | null;
  createdByName: string | null;
  note: string | null;
  createdAt: string;
  completedAt: string | null;
  dueAt: string | null;
};

type DelegatedTasksByItem = Map<string, Map<string, DelegatedChecklistTaskSnapshot[]>>;

async function loadDelegatedTasksByItemIds(
  pool: ReturnType<typeof getDbPool>,
  itemIds: string[],
): Promise<DelegatedTasksByItem> {
  const byItem: DelegatedTasksByItem = new Map();
  if (itemIds.length === 0) return byItem;
  const tasks = await pool.query<{
    id: string;
    itemId: string;
    checklistKey: string;
    title: string;
    status: string;
    assigneeUserId: string;
    assigneeName: string;
    createdByUserId: string | null;
    createdByName: string | null;
    description: string | null;
    createdAt: Date;
    completedAt: Date | null;
    dueAt: Date | null;
  }>(
    `SELECT
       t.id,
       t.metadata->>'consiliumItemId' as "itemId",
       t.metadata->>'checklistKey' as "checklistKey",
       t.title,
       t.status,
       t.assignee_user_id as "assigneeUserId",
       COALESCE(NULLIF(btrim(au.doktor_neve), ''), NULLIF(btrim(au.email), ''), t.assignee_user_id::text) as "assigneeName",
       t.created_by_user_id as "createdByUserId",
       COALESCE(NULLIF(btrim(cu.doktor_neve), ''), NULLIF(btrim(cu.email), '')) as "createdByName",
       t.description,
       t.created_at as "createdAt",
       t.completed_at as "completedAt",
       t.due_at as "dueAt"
     FROM user_tasks t
     LEFT JOIN users au ON au.id = t.assignee_user_id
     LEFT JOIN users cu ON cu.id = t.created_by_user_id
     WHERE t.task_type = 'meeting_action'
       AND (t.metadata->>'source') = 'consilium_checklist'
       AND (t.metadata->>'consiliumItemId') = ANY($1::text[])
     ORDER BY t.created_at DESC`,
    [itemIds],
  );

  for (const row of tasks.rows) {
    const itemId = (row.itemId || '').trim();
    const checklistKey = (row.checklistKey || '').trim();
    if (!itemId || !checklistKey) continue;
    const note = (() => {
      const d = row.description?.trim();
      if (!d) return null;
      const hit = d.match(/(?:^|\n)Megjegyzés:\s*(.+)$/m);
      return hit?.[1]?.trim() || null;
    })();
    const byChecklist = byItem.get(itemId) ?? new Map<string, DelegatedChecklistTaskSnapshot[]>();
    const list = byChecklist.get(checklistKey) ?? [];
    list.push({
      id: row.id,
      checklistKey,
      title: row.title,
      status: row.status,
      assigneeUserId: row.assigneeUserId,
      assigneeName: row.assigneeName,
      createdByUserId: row.createdByUserId,
      createdByName: row.createdByName,
      note,
      createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt),
      completedAt:
        row.completedAt instanceof Date
          ? row.completedAt.toISOString()
          : row.completedAt
            ? String(row.completedAt)
            : null,
      dueAt:
        row.dueAt instanceof Date ? row.dueAt.toISOString() : row.dueAt ? String(row.dueAt) : null,
    });
    byChecklist.set(checklistKey, list);
    byItem.set(itemId, byChecklist);
  }
  return byItem;
}

async function buildConsiliumPresentationItemFromRow(
  pool: ReturnType<typeof getDbPool>,
  bnoMap: ReturnType<typeof getBnoKodToNevMap>,
  row: ItemRow,
  delegatedTasksByChecklist?: Map<string, DelegatedChecklistTaskSnapshot[]>,
): Promise<ConsiliumPresentationItem> {
  const patientId = row.patientId as string;
  let patientSummary: PatientPresentationSummary = {
    patientId,
    visible: false,
    missingPatient: true,
    name: null,
    taj: null,
    birthYear: null,
    age: null,
    addressDisplay: null,
    diagnozis: null,
    bnoDescription: null,
    beutaloOrvos: null,
    beutaloIntezmeny: null,
    tnmStaging: null,
    primerMutetLeirasa: null,
    radioterapia: false,
    radioterapiaDozis: null,
    radioterapiaDatumIntervallum: null,
    chemoterapia: false,
    chemoterapiaLeiras: null,
    ohip14Summary: {},
    episodeLabel: null,
    stage: null,
    meglevoFogak: {},
    meglevoImplantatumok: {},
    nemIsmertPoziciokbanImplantatum: false,
    nemIsmertPoziciokbanImplantatumReszletek: null,
    careTimeline: [],
  };

  try {
    const p = await pool.query(
      `SELECT
         pf.id,
         pf.nev,
         pf.taj,
         pf.szuletesi_datum as "szuletesiDatum",
         pf.iranyitoszam,
         pf.varos,
         pf.cim,
         pf.diagnozis,
         pf.kezelesre_erkezes_indoka AS "chartReason",
         pf.bno,
         pf.tnm_staging as "tnmStaging",
         pf.primer_mutet_leirasa as "primerMutetLeirasa",
         pf.radioterapia as "radioterapia",
         pf.radioterapia_dozis as "radioterapiaDozis",
         pf.radioterapia_datum_intervallum as "radioterapiaDatumIntervallum",
         pf.chemoterapia as "chemoterapia",
         pf.chemoterapia_leiras as "chemoterapiaLeiras",
         pf.beutalo_orvos as "beutaloOrvos",
         pf.beutalo_intezmeny as "beutaloIntezmeny",
         pf.meglevo_fogak as "meglevoFogak",
         pf.meglevo_implantatumok as "meglevoImplantatumok",
         pf.nem_ismert_poziciokban_implantatum as "nemIsmertPoziciokbanImplantatum",
         pf.nem_ismert_poziciokban_implantatum_reszletek as "nemIsmertPoziciokbanImplantatumReszletek"
       FROM patients_full pf
       WHERE pf.id = $1`,
      [patientId],
    );
    if (p.rows.length > 0) {
      const rowP = p.rows[0];
      const birth = rowP.szuletesiDatum ? new Date(rowP.szuletesiDatum) : null;
      const [stage, careTimeline, ohip14Summary, chart] = await Promise.all([
        latestStageSummary(patientId),
        loadPatientCareTimeline(patientId),
        loadPatientOhip14Summary(patientId),
        getPatientChart(patientId).catch(()=>null),
      ]);
      const episodeLabel =
        careTimeline[0] != null
          ? [careTimeline[0].reason, careTimeline[0].status].filter(Boolean).join(' · ') || null
          : null;
      const exam = chart?.exams.find(e=>e.diagnosis||e.bno);
      const bnoDescription = resolveBnoFieldToHungarianLabels(exam ? exam.bno : rowP.bno, bnoMap);
      const chartSurgeries = chart?.surgeries.map(({surgery:s})=>
        [s.occurredOn || s.approximateDate, s.procedure, s.source].filter(Boolean).join(' · ')
      ).join('\n\n');
      const fogRaw = parseJsonObjectRecord(rowP.meglevoFogak);
      const implantRaw = parseJsonObjectRecord(rowP.meglevoImplantatumok);
      const meglevoImplantatumok: Record<string, string> = {};
      for (const [k, v] of Object.entries(implantRaw)) {
        meglevoImplantatumok[k] = typeof v === 'string' ? v : v != null ? String(v) : '';
      }
      patientSummary = {
        patientId,
        visible: true,
        missingPatient: false,
        name: rowP.nev ?? null,
        taj: rowP.taj ?? null,
        birthYear: birth && !Number.isNaN(birth.getTime()) ? birth.getFullYear() : null,
        age: ageFromBirthDate(birth),
        addressDisplay: formatHungarianAddress(rowP.iranyitoszam, rowP.varos, rowP.cim),
        chartReason: chart ? chart.reason : rowP.chartReason ?? null,
        chartSurgeries: chartSurgeries || null,
        diagnosisDay: exam?.effectiveOn,
        diagnozis: exam ? exam.diagnosis : rowP.diagnozis ?? null,
        bnoDescription,
        beutaloOrvos: rowP.beutaloOrvos ?? null,
        beutaloIntezmeny: rowP.beutaloIntezmeny ?? null,
        tnmStaging: rowP.tnmStaging ?? null,
        primerMutetLeirasa: rowP.primerMutetLeirasa ?? null,
        radioterapia: !!rowP.radioterapia,
        radioterapiaDozis: rowP.radioterapiaDozis ?? null,
        radioterapiaDatumIntervallum: rowP.radioterapiaDatumIntervallum ?? null,
        chemoterapia: !!rowP.chemoterapia,
        chemoterapiaLeiras: rowP.chemoterapiaLeiras ?? null,
        ohip14Summary,
        episodeLabel,
        stage,
        meglevoFogak: fogRaw,
        meglevoImplantatumok,
        nemIsmertPoziciokbanImplantatum: !!rowP.nemIsmertPoziciokbanImplantatum,
        nemIsmertPoziciokbanImplantatumReszletek: rowP.nemIsmertPoziciokbanImplantatumReszletek
          ? String(rowP.nemIsmertPoziciokbanImplantatumReszletek)
          : null,
        careTimeline,
      };
    }
  } catch (e) {
    logger.warn('[consilium-presentation] patient summary failed', { patientId, error: String(e) });
  }

  let mediaSummary: ItemMediaSummary = {
    opPreview: { totalCount: 0, imageCount: 0, previews: [] },
    photoPreview: { totalCount: 0, imageCount: 0, previews: [] },
    error: null,
  };
  try {
    const m = await mediaSummaryForPatient(patientId);
    mediaSummary = {
      opPreview: m.op,
      photoPreview: m.foto,
      error: null,
    };
  } catch (e) {
    logger.warn('[consilium-presentation] media summary failed', { patientId, error: String(e) });
    mediaSummary.error = 'media_summary_failed';
  }

  const checklist: ChecklistEntry[] = normalizeChecklist(row.checklist).map((entry) => ({
    ...entry,
    delegatedTasks: delegatedTasksByChecklist?.get(entry.key) ?? [],
  }));

  return {
    id: row.id,
    sortOrder: row.sortOrder,
    patientId,
    discussionState: {
      discussed: !!row.discussed,
      checklist,
    },
    patientSummary,
    mediaSummary,
    prepComments: [],
  };
}

async function loadPrepCommentsByItemIds(
  pool: ReturnType<typeof getDbPool>,
  itemIds: string[],
): Promise<Map<string, ConsiliumPrepCommentSnapshot[]>> {
  const out = new Map<string, ConsiliumPrepCommentSnapshot[]>();
  if (itemIds.length === 0) return out;
  const r = await pool.query<{
    id: string;
    itemId: string;
    checklistKey: string;
    body: string;
    authorDisplay: string;
    createdAt: Date;
  }>(
    `SELECT id, item_id as "itemId", checklist_key as "checklistKey", body, author_display as "authorDisplay", created_at as "createdAt"
     FROM consilium_prep_comments
     WHERE item_id = ANY($1::uuid[])
     ORDER BY item_id, checklist_key, created_at ASC`,
    [itemIds],
  );
  for (const row of r.rows) {
    const list = out.get(row.itemId) ?? [];
    list.push({
      id: row.id,
      checklistKey: row.checklistKey,
      body: row.body,
      authorDisplay: row.authorDisplay,
      createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt),
    });
    out.set(row.itemId, list);
  }
  return out;
}

export type ConsiliumPresentationSession = {
  id: string;
  institutionId: string;
  title: string;
  scheduledAt: string;
  status: string;
  attendees: ReturnType<typeof normalizeSessionAttendees>;
  invitationSendCount: number;
  scheduledAtChangeCount: number;
};

async function loadConsiliumSessionForPresentation(
  pool: ReturnType<typeof getDbPool>,
  sessionId: string,
  institutionId: string,
): Promise<ConsiliumPresentationSession | null> {
  const sessionResult = await pool.query(
    `SELECT id, title, institution_id as "institutionId", scheduled_at as "scheduledAt", status, attendees,
            invitation_send_count as "invitationSendCount",
            scheduled_at_change_count as "scheduledAtChangeCount"
     FROM consilium_sessions
     WHERE id = $1::uuid
       AND btrim(coalesce(institution_id, '')) = btrim(coalesce($2::text, ''))`,
    [sessionId, institutionId],
  );
  if (sessionResult.rows.length === 0) {
    return null;
  }
  const row = sessionResult.rows[0];
  return {
    ...row,
    attendees: normalizeSessionAttendees(row.attendees),
    invitationSendCount: Number(row.invitationSendCount ?? 0) || 0,
    scheduledAtChangeCount: Number(row.scheduledAtChangeCount ?? 0) || 0,
  };
}

/** Egy tétel vetítés-payloadja (előkészítő link), vagy null ha nincs ilyen tétel az intézményben. */
export async function buildConsiliumPresentationItemPayload(
  sessionId: string,
  institutionId: string,
  itemId: string,
): Promise<{ session: ConsiliumPresentationSession; items: ConsiliumPresentationItem[] } | null> {
  const pool = getDbPool();
  const bnoMap = getBnoKodToNevMap();
  const session = await loadConsiliumSessionForPresentation(pool, sessionId, institutionId);
  if (!session) {
    return null;
  }

  const itemsResult = await pool.query(
    `SELECT
       i.id,
       i.session_id as "sessionId",
       i.patient_id as "patientId",
       i.sort_order as "sortOrder",
       i.discussed,
       i.checklist
     FROM consilium_session_items i
     WHERE i.session_id = $1::uuid AND i.id = $2::uuid`,
    [sessionId, itemId],
  );
  if (itemsResult.rows.length === 0) {
    return null;
  }

  const row = itemsResult.rows[0];
  const delegatedByItem = await loadDelegatedTasksByItemIds(pool, [row.id]);
  const itemBase = await buildConsiliumPresentationItemFromRow(pool, bnoMap, {
    id: row.id,
    patientId: row.patientId,
    sortOrder: row.sortOrder,
    discussed: !!row.discussed,
    checklist: row.checklist,
  }, delegatedByItem.get(row.id));
  const prepMap = await loadPrepCommentsByItemIds(pool, [row.id]);
  const item: ConsiliumPresentationItem = {
    ...itemBase,
    prepComments: prepMap.get(row.id) ?? [],
  };

  const payloadString = JSON.stringify({ session, items: [item] });
  if (payloadString.length > 1_500_000) {
    logger.warn('[consilium-presentation] large single-item payload', {
      sessionId,
      itemId,
      bytes: payloadString.length,
    });
  }

  return { session, items: [item] };
}

export async function buildConsiliumPresentationPayload(sessionId: string, institutionId: string) {
  const pool = getDbPool();
  const bnoMap = getBnoKodToNevMap();

  const session = await loadConsiliumSessionForPresentation(pool, sessionId, institutionId);
  if (!session) {
    return null;
  }

  const itemsResult = await pool.query(
    `SELECT
       i.id,
       i.session_id as "sessionId",
       i.patient_id as "patientId",
       i.sort_order as "sortOrder",
       i.discussed,
       i.checklist
     FROM consilium_session_items i
     WHERE i.session_id = $1
     ORDER BY i.sort_order ASC`,
    [sessionId],
  );

  const itemIds = itemsResult.rows.map((r) => r.id as string);
  const prepByItem = await loadPrepCommentsByItemIds(pool, itemIds);
  const delegatedByItem = await loadDelegatedTasksByItemIds(pool, itemIds);

  const items: ConsiliumPresentationItem[] = [];
  for (const row of itemsResult.rows) {
    const base = await buildConsiliumPresentationItemFromRow(pool, bnoMap, {
      id: row.id,
      patientId: row.patientId,
      sortOrder: row.sortOrder,
      discussed: !!row.discussed,
      checklist: row.checklist,
    }, delegatedByItem.get(row.id));
    items.push({
      ...base,
      prepComments: prepByItem.get(row.id) ?? [],
    });
  }

  const payloadString = JSON.stringify({ session, items });
  if (payloadString.length > 1_500_000) {
    logger.warn('[consilium-presentation] large payload', {
      sessionId,
      bytes: payloadString.length,
      itemCount: items.length,
    });
  }

  return { session, items };
}
