import { NextRequest, NextResponse } from 'next/server';
import { getDbPool, queryWithRetry } from '@/lib/db';
import { clinicalWritePaused } from '@/lib/clinical-write-stop';
import { authedHandler } from '@/lib/api/route-handler';
import {
  allPendingStepsWithData,
  isBlockedAll,
  type EpisodeBatchData,
  type PathwayWorkPhaseTemplate,
} from '@/lib/next-step-engine';
import { normalizePathwayWorkPhaseArray } from '@/lib/pathway-work-phases-for-episode';
import { extractSuggestedTreatmentTypeCodes } from '@/lib/treatment-type-normalize';
import { WIP_STAGE_CODES } from '@/lib/wip-stage';
import {
  computeInputsHashBatch,
  refreshEpisodeForecastCache,
} from '@/lib/episode-forecast';
import type { WorklistItemBackend, WorklistMergedPhasePart, WorklistPhaseJaw } from '@/lib/worklist-types';
import { isReadPlanItemsEnabled } from '@/lib/plan-items-flags';
import { sqlBookedFutureAppointmentsWithEffectiveStep } from '@/lib/episode-plan-read-model';
import { chainBookingRequiredFromCounts } from '@/lib/chain-booking-status';
import { enrichWorklistBookableWindows } from '@/lib/worklist-bookable-windows';
import { enrichWorklistPriorAttempts } from '@/lib/worklist-prior-attempts';
import { probeColumnExists } from '@/lib/schema-probe';
import { rankSlot, readRankingSlot, slotEpisodeFilter, type RankingPhase } from '@/lib/treatment-flow/slot-ranking';
import { z } from 'zod';

export const dynamic = 'force-dynamic';

function worklistSiteFromRow(row: {
  siteToothNumber?: number | string | null;
  siteJaw?: string | null;
}): { toothNumber: number | null; jaw: WorklistPhaseJaw | null } {
  const raw = row.siteToothNumber;
  let toothNumber: number | null = null;
  if (raw != null && raw !== '') {
    const n = typeof raw === 'number' ? raw : parseInt(String(raw), 10);
    if (Number.isFinite(n) && n >= 11 && n <= 48) toothNumber = n;
  }
  const j = row.siteJaw;
  const jaw = j === 'felso' || j === 'also' ? j : null;
  return { toothNumber, jaw };
}

export const GET = authedHandler(async (req, { auth }) => {
  return queryWithRetry(async () => {
  const pool = getDbPool();

  const { searchParams } = new URL(req.url);
  const patientId = searchParams.get('patientId');
  const patientIdsParam = searchParams.get('patientIds');
  const patientIds = patientIdsParam === null ? null : z.array(z.string().uuid()).min(1).max(25).safeParse(patientIdsParam.split(','));
  if (patientIds && !patientIds.success) {
    return NextResponse.json({ error: 'Legfeljebb 25 érvényes betegazonosító adható meg.' }, { status: 400 });
  }

  const slotId = searchParams.get('slotId');
  if (slotId !== null && (patientId !== null || patientIdsParam !== null || !z.string().uuid().safeParse(slotId).success)) {
    return NextResponse.json({ error: 'Érvénytelen időablak.' }, { status: 400 });
  }
  const slot = slotId ? await readRankingSlot(pool, slotId, auth) : null;
  const rankResponse = (result: ReturnType<typeof rankSlot>) =>
    NextResponse.json(result, { headers: { 'Cache-Control': 'private, no-store' } });
  const serverNow = new Date();
  const serverNowISO = serverNow.toISOString();

  const queryParams: (string | string[])[] = [];
  let paramIndex = 1;
  const extraConditions: string[] = [];
  if (patientId) {
    extraConditions.push(`pe.patient_id = $${paramIndex}`);
    queryParams.push(patientId);
    paramIndex++;
  }
  if (patientIds?.success) {
    extraConditions.push(`pe.patient_id = ANY($${paramIndex}::uuid[])`);
    queryParams.push(patientIds.data);
    paramIndex++;
  }
  if (slot) {
    queryParams.push(slot.id);
    extraConditions.push(slotEpisodeFilter);
  }
  // An explicit treatment plan may exist before the first stage transition
  // or during control. Use the same episode scope in the linked Flow planner.
  const explicitPlans = (patientId || patientIds) && searchParams.get('readOnly') === '1';
  // All authenticated users can see all worklist items
  const extraWhere = extraConditions.length ? ' AND ' + extraConditions.join(' AND ') : '';

  const wipStageList = WIP_STAGE_CODES.map((c) => `'${c}'`).join(',');
  const episodesResult = await pool.query(
    `SELECT DISTINCT pe.id as "episodeId", pe.patient_id as "patientId", pe.assigned_provider_id as "assignedProviderId",
            p.nev as "patientName", pe.opened_at as "openedAt"
     FROM patient_episodes pe
     JOIN patients p ON pe.patient_id = p.id
     ${slot ? 'JOIN available_time_slots ats ON ats.id = $1::uuid' : `LEFT JOIN (
       SELECT DISTINCT ON (episode_id) episode_id, stage_code
       FROM stage_events ORDER BY episode_id, at DESC
     ) se ON pe.id = se.episode_id`}
     WHERE pe.status = 'open'
     ${slot ? '' : `AND (se.stage_code IS NULL OR se.stage_code IN (${wipStageList})
       ${explicitPlans ? 'OR EXISTS (SELECT 1 FROM episode_work_phases wp WHERE wp.episode_id = pe.id AND wp.visit_id IS NOT NULL)' : ''})`}
     ${extraWhere}
     ORDER BY pe.opened_at ASC`,
    queryParams
  );

  if (episodesResult.rows.length === 0) {
    if (slot) return rankResponse({ slot, items: [] });
    return NextResponse.json({ items: [], serverNowISO, chainBookingRequiredByEpisodeId: {} });
  }

  // ── Batch pre-fetch: ~11 parallel queries instead of N×(6-13) sequential ──
  const allEpisodeIds = episodesResult.rows.map((r: any) => r.episodeId);
  const allPatientIds = Array.from(new Set(episodesResult.rows.map((r: any) => r.patientId))) as string[];
  const readPlanItems = isReadPlanItemsEnabled();

  let episodeWorkPhasesMergedFilter = '';
  let episodeWorkPhasesMergedFilterEwp = '';
  let ewpOptionalCols = '';
  let ewpSiteJoins = '';
  let ewpSiteSelect = '';
  let ewpColumnNames = new Set<string>();
  try {
    const epCols = await pool.query(
      `SELECT column_name FROM information_schema.columns
       WHERE table_name = 'episode_work_phases' AND column_name IN (
         'merged_into_episode_work_phase_id', 'default_days_offset', 'custom_label',
         'tooth_treatment_id', 'source_episode_pathway_id', 'visit_id', 'clinical_scope'
       )`
    );
    const names = new Set(epCols.rows.map((r: { column_name: string }) => r.column_name));
    ewpColumnNames = names;
    if (names.has('merged_into_episode_work_phase_id')) {
      episodeWorkPhasesMergedFilter = 'AND merged_into_episode_work_phase_id IS NULL';
      episodeWorkPhasesMergedFilterEwp = 'AND ewp.merged_into_episode_work_phase_id IS NULL';
    }
    if (names.has('default_days_offset')) ewpOptionalCols += ', ewp.default_days_offset';
    if (names.has('custom_label')) ewpOptionalCols += ', ewp.custom_label';
    if ((slot || explicitPlans) && names.has('clinical_scope')) {
      ewpOptionalCols += `, ewp.clinical_scope, ARRAY(
        SELECT d.requires_phase_id FROM clinical_work_dependencies d WHERE d.work_phase_id=ewp.id
      ) AS requires_phase_ids`;
    }
    if (names.has('tooth_treatment_id')) {
      ewpSiteJoins += ' LEFT JOIN tooth_treatments ewp_tt ON ewp.tooth_treatment_id = ewp_tt.id';
      ewpSiteSelect += ', ewp_tt.tooth_number AS "siteToothNumber"';
    }
    if (names.has('source_episode_pathway_id')) {
      ewpSiteJoins += ' LEFT JOIN episode_pathways ewp_ep ON ewp.source_episode_pathway_id = ewp_ep.id';
      ewpSiteSelect += ', ewp_ep.jaw AS "siteJaw"';
    }
    // WP-4.2: vizit-tagság + vizit-szintű days_offset a lánc-ablakhoz
    // (egy vizit fázisai EGY alkalom; a vizitek között a vizit offsetje lép).
    if (names.has('visit_id')) {
      // The outer query excludes merged children, but their minutes belong
      // to the visit. Match durationMinutesForEpisodeStep in next-step-engine.
      ewpOptionalCols += `, ewp.visit_id, ewp_v.days_offset AS visit_days_offset,
        ewp_v.planned_duration_minutes AS visit_planned_minutes,
        (SELECT SUM(x.duration_minutes) FROM episode_work_phases x
         WHERE x.visit_id = ewp.visit_id AND x.status IN ('pending', 'scheduled')) AS visit_block_minutes`;
      ewpSiteJoins += ' LEFT JOIN episode_visits ewp_v ON ewp.visit_id = ewp_v.id AND ewp_v.episode_id = ewp.episode_id';
      if (slot) ewpOptionalCols += ', ewp.appointment_id, ewp_v.seq AS visit_seq, ewp_v.appointment_id AS visit_appointment_id';
    }
  } catch {
    /* columns may not exist */
  }

  const episodeWorkPhasesSql = `SELECT ewp.id, ewp.episode_id, ewp.work_phase_code, ewp.pathway_order_index, ewp.seq, ewp.status, ewp.completed_at, ewp.pool, ewp.duration_minutes${ewpOptionalCols}${ewpSiteSelect}
     FROM episode_work_phases ewp
     ${ewpSiteJoins}
     WHERE ewp.episode_id = ANY($1) ${episodeWorkPhasesMergedFilterEwp}
     ORDER BY ewp.episode_id, COALESCE(ewp.seq, ewp.pathway_order_index), ewp.pathway_order_index`;

  const [
    stageRows,
    noShowRows,
    blockRows,
    completedStatsRows,
    episodeWorkPhaseRows,
    multiPathwayRows,
    legacyPathwayRows,
    episodeTreatmentRows,
    patientDataRows,
    treatmentTypesRows,
    episodeOpenedRows,
    openWorkIntentCountRows,
    pendingPhaseCountRows,
  ] = await Promise.all([
    pool.query(
      `SELECT DISTINCT ON (episode_id) episode_id, stage_code
       FROM stage_events WHERE episode_id = ANY($1)
       ORDER BY episode_id, at DESC`,
      [allEpisodeIds]
    ),
    pool.query(
      `SELECT patient_id, COUNT(*)::int as cnt
       FROM appointments
       WHERE patient_id = ANY($1) AND appointment_status = 'no_show'
         AND created_at > CURRENT_TIMESTAMP - INTERVAL '12 months'
       GROUP BY patient_id`,
      [allPatientIds]
    ),
    pool.query(
      `SELECT episode_id, key, expires_at, waiting_on
       FROM episode_blocks
       WHERE episode_id = ANY($1) AND active = true
         AND (expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP)`,
      [allEpisodeIds]
    ),
    pool.query(
      `SELECT a.episode_id,
              COUNT(*)::int as completed_count,
              MAX(COALESCE(a.start_time, a.created_at)) as last_completed_at
       FROM appointments a
       WHERE a.episode_id = ANY($1) AND a.appointment_status = 'completed'
       GROUP BY a.episode_id`,
      [allEpisodeIds]
    ),
    pool.query(episodeWorkPhasesSql, [allEpisodeIds]),
    pool.query(
      `SELECT ep.episode_id, cp.work_phases_json, cp.steps_json
       FROM episode_pathways ep
       JOIN care_pathways cp ON ep.care_pathway_id = cp.id
       WHERE ep.episode_id = ANY($1)
       ORDER BY ep.episode_id, ep.ordinal`,
      [allEpisodeIds]
    ).catch(() => ({ rows: [] as any[] })),
    pool.query(
      `SELECT pe.id as episode_id, cp.work_phases_json, cp.steps_json
       FROM patient_episodes pe
       JOIN care_pathways cp ON pe.care_pathway_id = cp.id
       WHERE pe.id = ANY($1)`,
      [allEpisodeIds]
    ),
    pool.query(
      `SELECT pe.id as episode_id, pe.treatment_type_id, cp.treatment_type_id as pathway_treatment_type_id
       FROM patient_episodes pe
       LEFT JOIN care_pathways cp ON pe.care_pathway_id = cp.id
       WHERE pe.id = ANY($1)`,
      [allEpisodeIds]
    ),
    pool.query(
      `SELECT p.id, t.kezelesi_terv_felso as "kezelesiTervFelso", t.kezelesi_terv_also as "kezelesiTervAlso"
       FROM patients p
       LEFT JOIN patient_treatment_plans t ON t.patient_id = p.id
       WHERE p.id = ANY($1)`,
      [allPatientIds]
    ),
    pool.query(`SELECT id, code, label_hu FROM treatment_types`),
    (async () => {
      const hasPlanStart = await probeColumnExists(pool, 'patient_episodes', 'plan_start_date');
      const cols = hasPlanStart ? 'id, opened_at, plan_start_date' : 'id, opened_at';
      return pool.query(`SELECT ${cols} FROM patient_episodes WHERE id = ANY($1)`, [allEpisodeIds]);
    })(),
    pool.query(
      `SELECT episode_id,
              COUNT(*) FILTER (WHERE state = 'open' AND pool = 'work')::int AS cnt
       FROM slot_intents
       WHERE episode_id = ANY($1)
       GROUP BY episode_id`,
      [allEpisodeIds]
    ),
    pool.query(
      `SELECT episode_id, COUNT(*)::int AS cnt
       FROM episode_work_phases
       WHERE episode_id = ANY($1)
         AND status IN ('pending', 'scheduled')
         ${episodeWorkPhasesMergedFilter}
       GROUP BY episode_id`,
      [allEpisodeIds]
    ),
  ]);

  let planItemByEwpId = new Map<string, string>();
  if (readPlanItems && episodeWorkPhaseRows.rows.length > 0) {
    const ewpIds = Array.from(
      new Set(
        (episodeWorkPhaseRows.rows as { id?: string }[])
          .map((r) => r.id)
          .filter((id): id is string => typeof id === 'string' && id.length > 0)
      )
    );
    if (ewpIds.length > 0) {
      const pip = await pool.query(
        `SELECT id, legacy_episode_work_phase_id AS "legacyEwpId"
         FROM episode_plan_items
         WHERE legacy_episode_work_phase_id = ANY($1::uuid[]) AND archived_at IS NULL`,
        [ewpIds]
      );
      for (const row of pip.rows as { id: string; legacyEwpId: string }[]) {
        planItemByEwpId.set(row.legacyEwpId, row.id);
      }
    }
  }

  // ── Build lookup Maps ──
  const stageMap = new Map<string, string>(
    stageRows.rows.map((r: any) => [r.episode_id, r.stage_code])
  );
  const noShowMap = new Map<string, number>(
    noShowRows.rows.map((r: any) => [r.patient_id, r.cnt])
  );

  // Blocks grouped by episode
  const blocksMap = new Map<string, EpisodeBatchData['blocks']>();
  for (const r of blockRows.rows) {
    const arr = blocksMap.get(r.episode_id) ?? [];
    arr.push({ key: r.key, expires_at: r.expires_at, waiting_on: r.waiting_on });
    blocksMap.set(r.episode_id, arr);
  }

  // Completed stats by episode
  const completedStatsMap = new Map<string, { completedCount: number; lastCompletedAt: Date | null }>(
    completedStatsRows.rows.map((r: any) => [
      r.episode_id,
      { completedCount: r.completed_count, lastCompletedAt: r.last_completed_at ? new Date(r.last_completed_at) : null },
    ])
  );

  const episodeWorkPhasesMap = new Map<string, RankingPhase[]>();
  for (const r of episodeWorkPhaseRows.rows) {
    const arr = episodeWorkPhasesMap.get(r.episode_id) ?? [];
    arr.push(r as RankingPhase);
    episodeWorkPhasesMap.set(r.episode_id, arr);
  }

  const multiPathwayMap = new Map<string, PathwayWorkPhaseTemplate[]>();
  for (const r of (multiPathwayRows as any).rows) {
    const existing = multiPathwayMap.get(r.episode_id) ?? [];
    const chunk =
      normalizePathwayWorkPhaseArray(r.work_phases_json) ?? normalizePathwayWorkPhaseArray(r.steps_json);
    if (chunk) existing.push(...chunk);
    multiPathwayMap.set(r.episode_id, existing);
  }
  const legacyPathwayMap = new Map<string, PathwayWorkPhaseTemplate[]>();
  for (const r of legacyPathwayRows.rows as any[]) {
    const templates =
      normalizePathwayWorkPhaseArray(r.work_phases_json) ?? normalizePathwayWorkPhaseArray(r.steps_json);
    if (templates && templates.length > 0) legacyPathwayMap.set(r.episode_id, templates);
  }
  function getPathwayWorkPhasesForEpisodeBatch(episodeId: string): PathwayWorkPhaseTemplate[] | null {
    const multi = multiPathwayMap.get(episodeId);
    if (multi && multi.length > 0) return multi;
    const legacy = legacyPathwayMap.get(episodeId);
    return legacy && legacy.length > 0 ? legacy : null;
  }

  // Episode treatment type IDs
  const episodeTreatmentMap = new Map<string, { treatmentTypeId: string | null; pathwayTreatmentTypeId: string | null }>(
    episodeTreatmentRows.rows.map((r: any) => [r.episode_id, {
      treatmentTypeId: r.treatment_type_id,
      pathwayTreatmentTypeId: r.pathway_treatment_type_id,
    }])
  );

  // Patient data
  const patientDataMap = new Map<string, { kezelesiTervFelso: any; kezelesiTervAlso: any }>(
    patientDataRows.rows.map((r: any) => [r.id, {
      kezelesiTervFelso: r.kezelesiTervFelso,
      kezelesiTervAlso: r.kezelesiTervAlso,
    }])
  );

  // Treatment types by ID and by code
  const ttById = new Map<string, { code: string; label_hu: string }>(
    treatmentTypesRows.rows.map((r: any) => [r.id, { code: r.code, label_hu: r.label_hu }])
  );
  const ttByCode = new Map<string, { id: string; label_hu: string }>(
    treatmentTypesRows.rows.map((r: any) => [r.code, { id: r.id, label_hu: r.label_hu }])
  );

  // Episode opened_at + plan_start_date
  const openedAtMap = new Map<string, Date>(
    episodeOpenedRows.rows.map((r: any) => [r.id, r.opened_at ? new Date(r.opened_at) : new Date()])
  );
  const planStartDateMap = new Map<string, Date | null>(
    episodeOpenedRows.rows.map((r: any) => [
      r.id,
      r.plan_start_date ? new Date(r.plan_start_date) : null,
    ])
  );

  const openWorkIntentByEpisode = new Map<string, number>(
    openWorkIntentCountRows.rows.map((r: { episode_id: string; cnt: number }) => [r.episode_id, r.cnt])
  );
  const pendingPhaseByEpisode = new Map<string, number>(
    pendingPhaseCountRows.rows.map((r: { episode_id: string; cnt: number }) => [r.episode_id, r.cnt])
  );
  const chainBookingRequiredByEpisodeId: Record<string, boolean> = {};
  for (const id of allEpisodeIds) {
    chainBookingRequiredByEpisodeId[id] = chainBookingRequiredFromCounts(
      openWorkIntentByEpisode.get(id) ?? 0,
      pendingPhaseByEpisode.get(id) ?? 0
    );
  }

  /** Összevont blokk: gyerek sorok részletei primary `episode_work_phases.id` szerint. */
  const mergedPartsByPrimaryId = new Map<string, WorklistMergedPhasePart[]>();
  if (allEpisodeIds.length > 0 && episodeWorkPhasesMergedFilter) {
    const hasTtCol = ewpColumnNames.has('tooth_treatment_id');
    const hasSpCol = ewpColumnNames.has('source_episode_pathway_id');
    const childSiteSelect =
      (hasTtCol ? ', tt_m.tooth_number AS "siteToothNumber"' : '') +
      (hasSpCol ? ', epw_m.jaw AS "siteJaw"' : '');
    const ttJoin = hasTtCol
      ? `LEFT JOIN tooth_treatments tt_m ON c.tooth_treatment_id = tt_m.id
       LEFT JOIN tooth_treatment_catalog ttc_m ON tt_m.treatment_code = ttc_m.code`
      : '';
    const treatmentSelect = hasTtCol ? ', ttc_m.label_hu AS treatment_label_hu' : ', NULL::text AS treatment_label_hu';
    const epwJoin = hasSpCol
      ? 'LEFT JOIN episode_pathways epw_m ON c.source_episode_pathway_id = epw_m.id'
      : '';
    const mergedRes = await pool.query(
      `SELECT c.merged_into_episode_work_phase_id AS primary_id,
              c.work_phase_code, c.custom_label, sc.label_hu
              ${treatmentSelect}
              ${childSiteSelect}
       FROM episode_work_phases c
       LEFT JOIN work_phase_catalog sc ON c.work_phase_code = sc.work_phase_code AND sc.is_active = true
       ${ttJoin}
       ${epwJoin}
       WHERE c.episode_id = ANY($1) AND c.merged_into_episode_work_phase_id IS NOT NULL
       ORDER BY c.merged_into_episode_work_phase_id, COALESCE(c.seq, c.pathway_order_index), c.pathway_order_index`,
      [allEpisodeIds]
    );
    for (const row of mergedRes.rows as Array<{
      primary_id: string;
      work_phase_code: string;
      custom_label: string | null;
      label_hu: string | null;
      treatment_label_hu: string | null;
      siteToothNumber?: number | string | null;
      siteJaw?: string | null;
    }>) {
      const label =
        (row.custom_label && String(row.custom_label).trim())
        || (row.treatment_label_hu && String(row.treatment_label_hu).trim())
        || (row.label_hu && String(row.label_hu).trim())
        || String(row.work_phase_code).replace(/_/g, ' ');
      const site = worklistSiteFromRow(row);
      const pid = String(row.primary_id);
      const arr = mergedPartsByPrimaryId.get(pid) ?? [];
      arr.push({ label, toothNumber: site.toothNumber, jaw: site.jaw });
      mergedPartsByPrimaryId.set(pid, arr);
    }
  }

  // Jövőbeli foglalások — munkafázis ablak láncoláshoz (előző tényleges dátum).
  // WP-4.2: work_phase_id-elsődleges kulcsolás; a step_code térképbe CSAK a
  // work_phase_id nélküli (legacy) sorok kerülnek — duplikált kódnál a
  // testvér-fázis foglalása nem hat a másik sorra.
  const futureBookedByEpisode = new Map<string, Map<string, Date>>();
  const futureBookedByWpByEpisode = new Map<string, Map<string, Date>>();
  if (allEpisodeIds.length > 0) {
    const bookedFutureBatch = await pool.query(
      sqlBookedFutureAppointmentsWithEffectiveStep(),
      [allEpisodeIds]
    );
    for (const row of bookedFutureBatch.rows as Array<{
      episode_id: string;
      step_code: string | null;
      work_phase_id: string | null;
      effective_start: Date | string;
    }>) {
      const start = new Date(row.effective_start);
      if (row.work_phase_id) {
        const inner = futureBookedByWpByEpisode.get(row.episode_id) ?? new Map<string, Date>();
        const existing = inner.get(row.work_phase_id);
        if (!existing || start.getTime() < existing.getTime()) {
          inner.set(row.work_phase_id, start);
        }
        futureBookedByWpByEpisode.set(row.episode_id, inner);
        continue;
      }
      if (!row.step_code) continue;
      const inner = futureBookedByEpisode.get(row.episode_id) ?? new Map<string, Date>();
      const existing = inner.get(row.step_code);
      if (!existing || start.getTime() < existing.getTime()) {
        inner.set(row.step_code, start);
      }
      futureBookedByEpisode.set(row.episode_id, inner);
    }
  }

  // BOOKED state is derived solely from the `bookedAppointmentId` enrichment
  // below (`sqlBookedFutureAppointmentsWithEffectiveStep`). The previously
  // computed completedApptSteps / activeApptSteps maps were unused half-protection
  // and have been removed — see lib/active-appointment.ts for the canonical
  // predicate now shared with the booking guards.

  // ── Process episodes using batch data (no per-episode DB queries) ──
  const items: WorklistItemBackend[] = [];

  for (let epIdx = 0; epIdx < episodesResult.rows.length; epIdx++) {
    const row = episodesResult.rows[epIdx];
    const episodeId = row.episodeId;

    const batchData: EpisodeBatchData = {
      blocks: blocksMap.get(episodeId) ?? [],
      pathwayWorkPhases: getPathwayWorkPhasesForEpisodeBatch(episodeId),
      completedStats: completedStatsMap.get(episodeId) ?? { completedCount: 0, lastCompletedAt: null },
      episodeWorkPhases: episodeWorkPhasesMap.get(episodeId) ?? null,
      openedAt: openedAtMap.get(episodeId) ?? new Date(),
      planStartDate: planStartDateMap.get(episodeId) ?? null,
      futureBookedStartByStepCode: futureBookedByEpisode.get(episodeId) ?? new Map(),
      futureBookedStartByWorkPhaseId: futureBookedByWpByEpisode.get(episodeId) ?? new Map(),
      currentStage: stageMap.get(episodeId) ?? null,
    };

    const result = allPendingStepsWithData(episodeId, batchData);

    if (isBlockedAll(result)) {
      const currentStage = stageMap.get(episodeId) ?? 'STAGE_0';
      let suggestedTreatmentTypeCode: string | null = null;
      let suggestedTreatmentTypeLabel: string | null = null;
      if (result.code === 'NO_CARE_PATHWAY') {
        const pData = patientDataMap.get(row.patientId);
        const suggested = extractSuggestedTreatmentTypeCodes(
          pData?.kezelesiTervFelso,
          pData?.kezelesiTervAlso
        );
        if (suggested.length > 0) {
          suggestedTreatmentTypeCode = suggested[0];
          const ttRow = ttByCode.get(suggestedTreatmentTypeCode);
          suggestedTreatmentTypeLabel = ttRow?.label_hu ?? suggestedTreatmentTypeCode;
        }
      }
      items.push({
        episodeId,
        patientId: row.patientId,
        patientName: row.patientName ?? null,
        currentStage,
        nextStep: '-',
        stepCode: undefined,
        overdueByDays: 0,
        windowStart: null,
        windowEnd: null,
        durationMinutes: 0,
        pool: 'work',
        priorityScore: 0,
        noShowRisk: 0,
        status: 'blocked',
        blockedReason: result.reason,
        episodeOrder: epIdx,
        ...(result.code && { blockedCode: result.code }),
        ...(suggestedTreatmentTypeCode && { suggestedTreatmentTypeCode }),
        ...(suggestedTreatmentTypeLabel && { suggestedTreatmentTypeLabel }),
      });
      continue;
    }

    if (result.length === 0) continue;

    const currentStage = stageMap.get(episodeId) ?? 'STAGE_0';
    const noShowCount = noShowMap.get(row.patientId) ?? 0;
    const noShowRisk = Math.min(0.95, 0.05 + noShowCount * 0.15);

    let treatmentTypeCode: string | undefined;
    let treatmentTypeLabel: string | undefined;
    let treatmentTypeSource: 'episode' | 'pathway' | 'patient' | undefined;
    if (currentStage === 'STAGE_5') {
      const epTt = episodeTreatmentMap.get(episodeId);
      const pData = patientDataMap.get(row.patientId);

      if (epTt?.treatmentTypeId) {
        const tt = ttById.get(epTt.treatmentTypeId);
        if (tt) {
          treatmentTypeCode = tt.code;
          treatmentTypeLabel = tt.label_hu;
          treatmentTypeSource = 'episode';
        }
      }
      if (!treatmentTypeCode && epTt?.pathwayTreatmentTypeId) {
        const tt = ttById.get(epTt.pathwayTreatmentTypeId);
        if (tt) {
          treatmentTypeCode = tt.code;
          treatmentTypeLabel = tt.label_hu;
          treatmentTypeSource = 'pathway';
        }
      }
      if (!treatmentTypeCode && pData) {
        const codes = extractSuggestedTreatmentTypeCodes(
          pData.kezelesiTervFelso,
          pData.kezelesiTervAlso
        );
        if (codes.length > 0) {
          const tt = ttByCode.get(codes[0]);
          if (tt) {
            treatmentTypeCode = codes[0];
            treatmentTypeLabel = tt.label_hu;
            treatmentTypeSource = 'patient';
          }
        }
      }
    }

    for (const step of result) {
      const now = new Date();
      const windowEnd = new Date(step.latest_date);
      const overdueByDays = windowEnd < now ? Math.ceil((now.getTime() - windowEnd.getTime()) / (24 * 60 * 60 * 1000)) : 0;
      const priorityScore = Math.min(100, 50 + overdueByDays * 5);

      const phasesForEpisode = episodeWorkPhasesMap.get(episodeId) ?? [];
      // Elsődleges identitás: az engine által kitöltött sor-id. A code-alapú
      // find csak legacy fallback — duplikált work_phase_code-nál (ugyanaz a
      // sablon felső+alsó állcsontra) mindkét item az ELSŐ sor id-ját kapná.
      const rowById = step.workPhaseRowId
        ? phasesForEpisode.find((r) => (r as { id?: string }).id === step.workPhaseRowId)
        : undefined;
      const stepRowForBooking =
        rowById ??
        phasesForEpisode.find(
          (r: { work_phase_code: string; status: string }) =>
            r.work_phase_code === step.work_phase_code && (r.status === 'pending' || r.status === 'scheduled')
        );

      const stepRowForMergeLookup =
        stepRowForBooking ??
        phasesForEpisode.find(
          (r: { work_phase_code: string; status: string }) =>
            r.work_phase_code === step.work_phase_code &&
            (r.status === 'completed' || r.status === 'skipped')
        );
      const mergeLookupId =
        stepRowForMergeLookup && 'id' in stepRowForMergeLookup
          ? (stepRowForMergeLookup as { id: string }).id
          : null;

      // workPhaseId-t a `completed`/`skipped` ewp-re is kitöltjük (mergeLookup-ból),
      // hogy a UI elérhesse a "Mégsem kész" / újranyitás műveletet. A booking
      // útvonalak (POST /api/appointments) a státuszt nem ellenőrzik, csak a
      // létezést és az episode-egyezést, a Foglalás gomb pedig COMPLETED soron
      // úgyse jelenik meg (state derivation a stepStatus-on alapul).
      const workPhaseId = step.workPhaseRowId ?? mergeLookupId;

      const item: WorklistItemBackend = {
        episodeId,
        patientId: row.patientId,
        patientName: row.patientName ?? null,
        currentStage,
        nextStep: step.label ?? step.work_phase_code,
        stepLabel: step.label,
        stepCode: step.work_phase_code,
        overdueByDays,
        windowStart: step.earliest_date.toISOString(),
        windowEnd: step.latest_date.toISOString(),
        durationMinutes: step.duration_minutes,
        pool: step.pool,
        priorityScore,
        noShowRisk,
        stepSeq: step.stepSeq,
        requiresPrecommit: !step.isFirstPending,
        episodeOrder: epIdx,
        stepStatus: step.stepStatus,
        ...(workPhaseId && { workPhaseId }),
        ...(row.assignedProviderId && { assignedProviderId: row.assignedProviderId }),
        planStartDate: planStartDateMap.get(episodeId)?.toISOString() ?? null,
      };

      if (treatmentTypeCode || treatmentTypeLabel || treatmentTypeSource) {
        item.treatmentTypeCode = treatmentTypeCode;
        item.treatmentTypeLabel = treatmentTypeLabel;
        item.treatmentTypeSource = treatmentTypeSource;
      }

      if (readPlanItems && workPhaseId) {
        const pid = planItemByEwpId.get(workPhaseId);
        if (pid) item.planItemId = pid;
      }

      const siteSource = (stepRowForBooking ?? stepRowForMergeLookup) as unknown as
        | Record<string, unknown>
        | undefined;

      const mergedChildParts = mergeLookupId ? mergedPartsByPrimaryId.get(mergeLookupId) : undefined;
      if (mergedChildParts && mergedChildParts.length > 0) {
        const primaryLabel = (item.stepLabel ?? item.nextStep ?? step.work_phase_code).trim();
        item.nextStep = primaryLabel;
        item.stepLabel = item.stepLabel ?? primaryLabel;
        item.mergedWorkPhase = true;
        const primarySite = stepRowForMergeLookup
          ? worklistSiteFromRow(stepRowForMergeLookup as unknown as Record<string, unknown>)
          : worklistSiteFromRow(siteSource ?? {});
        item.mergedWorkPhaseParts = [
          { label: primaryLabel, toothNumber: primarySite.toothNumber, jaw: primarySite.jaw },
          ...mergedChildParts,
        ];
      } else if (siteSource) {
        const s = worklistSiteFromRow(siteSource);
        if (s.toothNumber != null) item.phaseToothNumber = s.toothNumber;
        if (s.jaw != null) item.phaseJaw = s.jaw;
      }

      items.push(item);
    }
  }

  // Completed steps are now returned with stepStatus='completed' and shown in the UI timeline —
  // no longer filtered out here.

  // ── Booked appointments enrichment ──
  const readyItems = items.filter((i) => i.status !== 'blocked');
  if (readyItems.length > 0) {
    const episodeIds = Array.from(new Set(readyItems.map((i) => i.episodeId)));
    const bookedResult = await pool.query(sqlBookedFutureAppointmentsWithEffectiveStep(), [episodeIds]);
    /**
     * `hasStepIdentity` is critical for the episodeMap fallback below: only
     * appointments that lack BOTH `step_code` AND `step_seq` are true legacy
     * rows (no way to attribute them to a specific worklist step). Such rows
     * legitimately deserve the "first step" fallback because the user has no
     * other way to see them. Modern appointments (with step_code/step_seq)
     * already match via exactMap/stepSeqMap; if they don't, they belong to
     * a DIFFERENT step than the first row, and bleeding them up to the seq=0
     * row produces a false BOOKED display (the bug that made Anatómiai
     * lenyomat show K2's szept. 3. 08:30 booking).
     */
    type BookedEntry = {
      id: string;
      startTime: string;
      previousStartTime: string | null;
      providerEmail: string | null;
      hasStepIdentity: boolean;
    };
    // WP-4.1b: work_phase_id-elsődleges párosítás. A workPhaseId-s item CSAK a
    // saját fázisához linkelt foglalást (workPhaseMap), vagy link nélküli
    // legacy sort (exactMapLegacy) kaphat BOOKED-ként — duplikált
    // work_phase_code-nál a testvér-fázis foglalása különben mindkét soron
    // megjelenne. A workPhaseId nélküli itemek a korábbi step_code / step_seq /
    // epizód-fallback láncot kapják változatlanul.
    const workPhaseMap = new Map<string, BookedEntry>();
    const exactMap = new Map<string, BookedEntry>();
    const exactMapLegacy = new Map<string, BookedEntry>();
    const stepSeqMap = new Map<string, BookedEntry>();
    const episodeMap = new Map<string, BookedEntry>();
    const putEarliest = (map: Map<string, BookedEntry>, key: string, entry: BookedEntry): void => {
      const existing = map.get(key);
      if (!existing || entry.startTime < existing.startTime) {
        map.set(key, entry);
      }
    };
    for (const row of bookedResult.rows) {
      const start = new Date(row.effective_start).toISOString();
      const hasStepIdentity = row.step_code != null || row.step_seq != null;
      const entry: BookedEntry = {
        id: row.id,
        startTime: start,
        previousStartTime: row.previous_start_time ? new Date(row.previous_start_time).toISOString() : null,
        providerEmail: row.dentist_email,
        hasStepIdentity,
      };
      if (row.work_phase_id) {
        putEarliest(workPhaseMap, String(row.work_phase_id), entry);
      }
      if (row.step_code) {
        const exactKey = `${row.episode_id}:${row.step_code}`;
        putEarliest(exactMap, exactKey, entry);
        if (!row.work_phase_id) {
          putEarliest(exactMapLegacy, exactKey, entry);
        }
      }
      if (row.step_seq != null) {
        putEarliest(stepSeqMap, `${row.episode_id}:${row.step_seq}`, entry);
      }
      putEarliest(episodeMap, row.episode_id, entry);
    }
    for (const item of readyItems) {
      const exactKey = item.stepCode ? `${item.episodeId}:${item.stepCode}` : null;
      let booked: BookedEntry | null = null;
      if (item.workPhaseId) {
        booked = workPhaseMap.get(String(item.workPhaseId))
          ?? (exactKey ? (exactMapLegacy.get(exactKey) ?? null) : null);
      } else {
        const seqKey = item.stepSeq != null ? `${item.episodeId}:${item.stepSeq}` : null;
        const epFallbackCandidate =
          (item.stepSeq === 0 || item.stepSeq === undefined)
            ? episodeMap.get(item.episodeId)
            : null;
        const epFallback =
          epFallbackCandidate && !epFallbackCandidate.hasStepIdentity
            ? epFallbackCandidate
            : null;
        booked = (exactKey && exactMap.get(exactKey))
          || (seqKey && stepSeqMap.get(seqKey))
          || epFallback
          || null;
      }
      if (booked) {
        item.bookedAppointmentId = booked.id;
        item.bookedAppointmentStartTime = booked.startTime;
        item.bookedAppointmentPreviousStartTime = booked.previousStartTime;
        item.bookedAppointmentProviderEmail = booked.providerEmail;
      }
    }
  }

  // Rank against this opening directly. Avoid the per-phase alternate-slot
  // search, forecast refresh and cached next steps for clinic-wide lookup.
  if (slot) return rankResponse(rankSlot(slot, items, episodeWorkPhasesMap));

  // Flow fetches openings itself, including short ones and the exact slot from a deep link.
  if (!explicitPlans) await enrichWorklistBookableWindows(pool, items, serverNow);

  // Migration 029: korábbi próbák (sikertelen / no_show / superseded completed)
  // hozzáfűzése `priorAttempts`-ként, plusz `currentAppointmentId` /
  // `currentAttemptNumber` mezők. Pre-029 DB-n no-op.
  await enrichWorklistPriorAttempts(pool, items);

  // ── Forecast enrichment ──
  const forecastEpisodeIds = items.filter((i) => i.status !== 'blocked').map((i) => i.episodeId);
  const forecastMap: Record<string, { p50: string | null; p80: string | null; rem50: number; rem80: number }> = {};

  // Treatment Flow calculates estimates locally. A cache miss here must not trigger writes.
  const readOnly = searchParams.get('readOnly') === '1' || searchParams.get('simulation') === '1';
  if (!readOnly && forecastEpisodeIds.length > 0) {
    const cacheRows = await pool.query(
      `SELECT episode_id, completion_end_p50, completion_end_p80, remaining_visits_p50, remaining_visits_p80, status, inputs_hash
       FROM episode_forecast_cache WHERE episode_id = ANY($1)`,
      [forecastEpisodeIds]
    );
    type ForecastCacheRow = {
      episode_id: string;
      completion_end_p50: Date | string | null;
      completion_end_p80: Date | string | null;
      remaining_visits_p50: number | null;
      remaining_visits_p80: number | null;
      status: string;
      inputs_hash: string | null;
    };
    const cacheByEpisode = new Map<string, ForecastCacheRow>(
      (cacheRows.rows as ForecastCacheRow[]).map((r) => [r.episode_id, r])
    );
    const hashMap = await computeInputsHashBatch(forecastEpisodeIds);

    const toRecompute: string[] = [];
    for (const id of forecastEpisodeIds) {
      const cached = cacheByEpisode.get(id);
      const currentHash = hashMap.get(id);
      if (cached && cached.inputs_hash === currentHash && cached.status === 'ready') {
        const p50 = cached.completion_end_p50;
        const p80 = cached.completion_end_p80;
        forecastMap[id] = {
          p50: p50 != null ? new Date(p50).toISOString() : null,
          p80: p80 != null ? new Date(p80).toISOString() : null,
          rem50: cached.remaining_visits_p50 ?? 0,
          rem80: cached.remaining_visits_p80 ?? 0,
        };
      } else {
        toRecompute.push(id);
      }
    }

    // During the stop the worklist stays available using only valid cached forecasts.
    if (toRecompute.length && await clinicalWritePaused(pool)) toRecompute.length = 0;
    const FORECAST_CONCURRENCY = 2;
    for (let i = 0; i < toRecompute.length; i += FORECAST_CONCURRENCY) {
      const batch = toRecompute.slice(i, i + FORECAST_CONCURRENCY);
      await Promise.all(batch.map((id) => refreshEpisodeForecastCache(id).catch(() => {})));
    }

    if (toRecompute.length > 0) {
      const freshCache = await pool.query(
        `SELECT episode_id, completion_end_p50, completion_end_p80, remaining_visits_p50, remaining_visits_p80, status
         FROM episode_forecast_cache WHERE episode_id = ANY($1)`,
        [toRecompute]
      );
      for (const r of freshCache.rows) {
        if (r.status === 'ready') {
          const p50 = r.completion_end_p50;
          const p80 = r.completion_end_p80;
          forecastMap[r.episode_id] = {
            p50: p50 != null ? new Date(p50).toISOString() : null,
            p80: p80 != null ? new Date(p80).toISOString() : null,
            rem50: r.remaining_visits_p50 ?? 0,
            rem80: r.remaining_visits_p80 ?? 0,
          };
        }
      }
    }

    for (const item of items) {
      if (item.status !== 'blocked' && item.episodeId) {
        const f = forecastMap[item.episodeId];
        if (f) {
          item.forecastCompletionEndP50ISO = f.p50 ?? undefined;
          item.forecastCompletionEndP80ISO = f.p80 ?? undefined;
          item.forecastRemainingP50 = f.rem50;
          item.forecastRemainingP80 = f.rem80;
        }
      }
    }
  }

  items.sort((a, b) => {
    const epA = a.episodeOrder ?? 0;
    const epB = b.episodeOrder ?? 0;
    if (epA !== epB) return epA - epB;
    const seqA = a.stepSeq ?? 0;
    const seqB = b.stepSeq ?? 0;
    return seqA - seqB;
  });

  return NextResponse.json({
    items,
    serverNowISO,
    chainBookingRequiredByEpisodeId,
  });
  });
});
