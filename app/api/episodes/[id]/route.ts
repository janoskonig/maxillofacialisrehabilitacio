import { NextResponse } from 'next/server';
import { getDbPool } from '@/lib/db';
import { authedHandler, roleHandler } from '@/lib/api/route-handler';
import { invalidateIntentsForEpisode } from '@/lib/intent-invalidation';
import { createInitialSlotIntentsForEpisode } from '@/lib/episode-activation';
import { pathwayTemplatesFromCarePathwayRow } from '@/lib/pathway-work-phases-for-episode';
import { mapEpisodePathwayRows, type EpisodePathwayApiRow } from '@/lib/map-episode-pathway-response';
import { getCurrentSuggestion } from '@/lib/stage-suggestion-service';
import { logger } from '@/lib/logger';
import { recomputeKezeleoorvosSilent } from '@/lib/recompute-kezeleoorvos';
import { probeColumnExists } from '@/lib/schema-probe';
import { projectRemainingSteps } from '@/lib/slot-intent-projector';
import { emitSchedulingEvent } from '@/lib/scheduling-events';
import { releaseWorkPhasesForDelete } from '@/lib/work-phase-delete';
import { insertWorkPhaseAudit } from '@/lib/work-phase-audit';
import { isRecallRiskLevel } from '@/lib/recall-cadence';
import { createEpisodeVisitsBatch, deleteEpisodeVisitsIfEmpty } from '@/lib/episode-visits';
import { syncRecallTasksForRiskChange, type RecallRiskSyncResult } from '@/lib/recall-tasks';
import { recordProviderAssignment } from '@/lib/episode-provider';

export const dynamic = 'force-dynamic';

/**
 * GET /api/episodes/:id — enhanced episode response with stageVersion, snapshotVersion, 
 * currentRulesetVersion, and stageSuggestion per the SSOT contract.
 */
export const GET = authedHandler(async (req, { auth, params }) => {
  const pool = getDbPool();
  const episodeId = params.id;

  const [hasPlanStartCol, hasRecallRiskCol, hasTreatmentPlan] = await Promise.all([
    probeColumnExists(pool, 'patient_episodes', 'plan_start_date'),
    probeColumnExists(pool, 'patient_episodes', 'recall_risk_level'),
    probeColumnExists(pool, 'patient_episodes', 'treatment_plan'),
  ]);
  const planStartSelect = hasPlanStartCol ? ', pe.plan_start_date as "planStartDate"' : '';
  const recallRiskSelect = hasRecallRiskCol ? ', pe.recall_risk_level as "recallRiskLevel"' : '';
  const hasJawPlans = await probeColumnExists(pool, 'patient_episodes', 'treatment_plan_upper');
  const treatmentPlanSelect = hasTreatmentPlan
    ? ', pe.treatment_plan as "treatmentPlan", pe.treatment_plan_version as "treatmentPlanVersion"' : '';
  const jawPlanSelect = hasJawPlans ? ', pe.treatment_plan_upper AS "treatmentPlanUpper", pe.treatment_plan_lower AS "treatmentPlanLower"' : '';
  const epRow = await pool.query(
    `SELECT pe.id, pe.patient_id as "patientId", pe.reason, pe.pathway_code as "pathwayCode",
      pe.chief_complaint as "chiefComplaint", pe.case_title as "caseTitle"${treatmentPlanSelect}${jawPlanSelect}, pe.status,
      pe.opened_at as "openedAt", pe.closed_at as "closedAt"${planStartSelect},
      pe.parent_episode_id as "parentEpisodeId", pe.trigger_type as "triggerType",
      pe.created_at as "createdAt", pe.created_by as "createdBy",
      pe.care_pathway_id as "carePathwayId", pe.assigned_provider_id as "assignedProviderId",
      pe.treatment_type_id as "treatmentTypeId"${recallRiskSelect},
      pe.stage_version as "stageVersion", pe.snapshot_version as "snapshotVersion",
      cp.name as "carePathwayName",
      COALESCE(u.doktor_neve, u.email) as "assignedProviderName",
      tt.code as "treatmentTypeCode", tt.label_hu as "treatmentTypeLabel"
     FROM patient_episodes pe
     LEFT JOIN care_pathways cp ON pe.care_pathway_id = cp.id
     LEFT JOIN users u ON pe.assigned_provider_id = u.id
     LEFT JOIN treatment_types tt ON pe.treatment_type_id = tt.id
     WHERE pe.id = $1`,
    [episodeId]
  );

  if (epRow.rows.length === 0) {
    return NextResponse.json({ error: 'Epizód nem található' }, { status: 404 });
  }

  const row = epRow.rows[0];

  const [stageRow, rulesetRow, stageSuggestionResult, epPathsResult] = await Promise.all([
    pool.query(
      `SELECT se.stage_code, sc.label_hu
       FROM stage_events se
       LEFT JOIN stage_catalog sc ON se.stage_code = sc.code AND sc.reason = $2
       WHERE se.episode_id = $1 ORDER BY se.at DESC LIMIT 1`,
      [episodeId, row.reason]
    ),
    pool.query(
      `SELECT version FROM stage_transition_rulesets WHERE status = 'PUBLISHED' LIMIT 1`
    ).catch(() => ({ rows: [] as any[] })),
    getCurrentSuggestion(episodeId).catch(() => null),
    pool.query(EPISODE_PATHWAYS_QUERY, [episodeId]).catch(() => ({ rows: [] as any[] })),
  ]);

  const currentRulesetVersion: number | null = rulesetRow.rows[0]?.version ?? null;
  const stageSuggestion = stageSuggestionResult;
  const episodePathways = mapEpisodePathwayRows(epPathsResult.rows as EpisodePathwayApiRow[]);

  const episode = {
    id: row.id,
    patientId: row.patientId,
    reason: row.reason,
    pathwayCode: row.pathwayCode,
    chiefComplaint: row.chiefComplaint,
    treatmentPlan: hasTreatmentPlan ? row.treatmentPlan ?? null : null,
    treatmentPlanUpper: hasJawPlans ? row.treatmentPlanUpper ?? null : null,
    treatmentPlanLower: hasJawPlans ? row.treatmentPlanLower ?? null : null,
    treatmentPlanVersion: hasTreatmentPlan ? Number(row.treatmentPlanVersion ?? 0) : 0,
    caseTitle: row.caseTitle,
    status: row.status,
    openedAt: (row.openedAt as Date)?.toISOString?.() ?? String(row.openedAt),
    planStartDate: hasPlanStartCol && row.planStartDate
      ? (row.planStartDate as Date)?.toISOString?.() ?? String(row.planStartDate)
      : null,
    closedAt: row.closedAt ? (row.closedAt as Date)?.toISOString?.() ?? null : null,
    parentEpisodeId: row.parentEpisodeId,
    triggerType: row.triggerType,
    createdAt: (row.createdAt as Date)?.toISOString?.() ?? null,
    createdBy: row.createdBy,
    carePathwayId: row.carePathwayId,
    assignedProviderId: row.assignedProviderId,
    carePathwayName: row.carePathwayName,
    assignedProviderName: row.assignedProviderName,
    treatmentTypeId: row.treatmentTypeId,
    treatmentTypeCode: row.treatmentTypeCode,
    treatmentTypeLabel: row.treatmentTypeLabel,
    recallRiskLevel: hasRecallRiskCol ? (row.recallRiskLevel ?? null) : null,
    stageVersion: row.stageVersion ?? 0,
    snapshotVersion: row.snapshotVersion ?? 0,
    currentRulesetVersion,
    currentStageCode: stageRow.rows[0]?.stage_code ?? null,
    currentStageLabel: stageRow.rows[0]?.label_hu ?? null,
    stageSuggestion,
    episodePathways,
  };

  return NextResponse.json({ episode });
});

/**
 * PATCH /api/episodes/:id — update episode fields, or add/remove pathways.
 */
export const PATCH = roleHandler(['admin', 'beutalo_orvos', 'fogpótlástanász'], async (req, { auth, params }) => {
  const episodeId = params.id;
  const body = await req.json();
  const pool = getDbPool();

  if (body.action === 'addPathway') {
    const jaw = body.jaw && ['felso', 'also'].includes(body.jaw) ? body.jaw : null;
    return await handleAddPathway(
      pool,
      episodeId,
      body.carePathwayId,
      jaw,
      auth.email ?? auth.userId ?? 'unknown'
    );
  }
  if (body.action === 'removePathway') {
    return await handleRemovePathway(
      pool,
      episodeId,
      body.carePathwayId,
      body.episodePathwayId,
      body.force === true,
      auth.email ?? auth.userId ?? 'unknown'
    );
  }

  const {
    carePathwayId,
    carePathwayVersion,
    assignedProviderId,
    treatmentTypeId,
    planStartDate,
    recallRiskLevel,
    /** Felelős orvos váltásának indoka (opcionális) — a provider_assignment_events reason mezője. */
    providerChangeReason,
  } = body;
  if (assignedProviderId !== undefined && assignedProviderId !== null && typeof assignedProviderId !== 'string') {
    return NextResponse.json({ error: 'Az assignedProviderId string azonosító vagy null legyen' }, { status: 400 });
  }
  if (providerChangeReason !== undefined && providerChangeReason !== null && typeof providerChangeReason !== 'string') {
    return NextResponse.json({ error: 'A providerChangeReason szöveg legyen' }, { status: 400 });
  }
  const [hasPlanStartCol, hasRecallRiskCol] = await Promise.all([
    probeColumnExists(pool, 'patient_episodes', 'plan_start_date'),
    probeColumnExists(pool, 'patient_episodes', 'recall_risk_level'),
  ]);
  const updates: string[] = [];
  const values: unknown[] = [];
  let idx = 1;
  let planStartChanged = false;
  let recallRiskProvided = false;

  if (carePathwayId !== undefined) {
    updates.push(`care_pathway_id = $${idx}`);
    values.push(carePathwayId || null);
    idx++;
  }
  if (carePathwayVersion !== undefined) {
    updates.push(`care_pathway_version = $${idx}`);
    values.push(carePathwayVersion ?? null);
    idx++;
  }
  if (assignedProviderId !== undefined) {
    updates.push(`assigned_provider_id = $${idx}`);
    values.push(assignedProviderId || null);
    idx++;
  }
  if (treatmentTypeId !== undefined) {
    updates.push(`treatment_type_id = $${idx}`);
    values.push(treatmentTypeId || null);
    idx++;
  }
  if (planStartDate !== undefined && hasPlanStartCol) {
    let parsed: Date | null = null;
    if (planStartDate != null && planStartDate !== '') {
      const d = new Date(String(planStartDate));
      if (Number.isNaN(d.getTime())) {
        return NextResponse.json({ error: 'Érvénytelen kezdődátum' }, { status: 400 });
      }
      parsed = d;
    }
    updates.push(`plan_start_date = $${idx}`);
    values.push(parsed);
    idx++;
    planStartChanged = true;
  }
  if (recallRiskLevel !== undefined && hasRecallRiskCol) {
    // Gondozási rizikószint (WP-3.2): csak a JAVASOLT recall-kadenciát állítja,
    // semmit nem tilt és nem töröl. NULL = a mai 'low' viselkedés.
    if (recallRiskLevel !== null && recallRiskLevel !== '' && !isRecallRiskLevel(recallRiskLevel)) {
      return NextResponse.json(
        { error: 'recallRiskLevel csak low, medium, high vagy null lehet' },
        { status: 400 },
      );
    }
    updates.push(`recall_risk_level = $${idx}`);
    values.push(recallRiskLevel || null);
    idx++;
    recallRiskProvided = true;
  }

  if (updates.length === 0) {
    return NextResponse.json({ error: 'Nincs módosítandó mező' }, { status: 400 });
  }

  const beforeRecallRiskSelect = hasRecallRiskCol ? ', recall_risk_level' : '';
  const before = await pool.query(
    `SELECT patient_id, care_pathway_id, care_pathway_version, assigned_provider_id, treatment_type_id${beforeRecallRiskSelect} FROM patient_episodes WHERE id = $1`,
    [episodeId]
  );
  if (before.rows.length === 0) {
    return NextResponse.json({ error: 'Epizód nem található' }, { status: 404 });
  }
  const prev = before.rows[0];

  const pathwayChanged =
    (carePathwayId !== undefined && String(prev.care_pathway_id ?? '') !== String(carePathwayId ?? '')) ||
    (carePathwayVersion !== undefined && prev.care_pathway_version !== carePathwayVersion);
  const providerChanged =
    assignedProviderId !== undefined && String(prev.assigned_provider_id ?? '') !== String(assignedProviderId ?? '');
  const recallRiskChanged =
    recallRiskProvided && (prev.recall_risk_level ?? null) !== (recallRiskLevel || null);

  values.push(episodeId);
  // A felelős orvos váltása és a váltás-napló (provider_assignment_events) EGY
  // tranzakcióban: a történet ne maradhasson le a tényleges átállításról.
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const active=await client.query("SELECT id FROM patient_episodes WHERE id=$1 AND status='open' FOR UPDATE",[episodeId]);
    if(!active.rows.length){
      await client.query('ROLLBACK');
      return NextResponse.json({error:'Csak az aktív epizód módosítható.'},{status:409});
    }
    const newProviderId = providerChanged && assignedProviderId ? String(assignedProviderId) : null;
    if (newProviderId) {
      // Az orvos létezését az UPDATE ELŐTT ellenőrizzük — különben az FK-sértés
      // generikus validációs hibaként jönne vissza, kód nélkül.
      const providerRow = await client.query(
        `SELECT id FROM users WHERE id = $1::uuid AND active IS DISTINCT FROM false
           AND role IN ('fogpótlástanász', 'admin')`,
        [newProviderId]
      );
      if (providerRow.rows.length === 0) {
        await client.query('ROLLBACK');
        return NextResponse.json(
          { error: 'A megadott felelős orvos nem található vagy nem fogpótlástanász', code: 'PROVIDER_NOT_FOUND' },
          { status: 400 }
        );
      }
    }
    await client.query(`UPDATE patient_episodes SET ${updates.join(', ')} WHERE id = $${idx}`, values);
    if (providerChanged) {
      await recordProviderAssignment(client, {
        episodeId,
        oldUserId: prev.assigned_provider_id ? String(prev.assigned_provider_id) : null,
        newUserId: newProviderId,
        reason: typeof providerChangeReason === 'string' ? providerChangeReason : null,
        createdBy: auth.email ?? auth.userId ?? 'unknown',
      });
    }
    await client.query('COMMIT');
  } catch (txError) {
    await client.query('ROLLBACK').catch(() => {});
    throw txError;
  } finally {
    client.release();
  }

  if (pathwayChanged) {
    try {
      await invalidateIntentsForEpisode(episodeId, 'pathway_changed');
    } catch (e) {
      logger.error('Failed to invalidate intents on pathway change:', e);
    }
  }
  if (providerChanged) {
    try {
      await invalidateIntentsForEpisode(episodeId, 'provider_changed');
    } catch (e) {
      logger.error('Failed to invalidate intents on provider change:', e);
    }
    // Provider váltás → újra kell számolni a beteg kezelőorvosát (B-eset).
    // Fire-and-forget: egy recompute hiba ne blokkolja a fő flow-t.
    recomputeKezeleoorvosSilent(prev.patient_id);
  }
  if (planStartChanged) {
    try {
      await projectRemainingSteps(episodeId);
      await emitSchedulingEvent('episode', episodeId, 'REPROJECT_INTENTS');
    } catch (e) {
      logger.error('Failed to reproject after plan_start_date change:', e);
    }
  }

  // Rizikószint-váltás → az új kadencia hiányzó auto recall-sorai létrejönnek,
  // a feleslegessé vált auto sorok pedig törlésre FELAJÁNLVA kerülnek a
  // válaszba (a szolgáltatás nem töröl, kézi sort nem érint, foglalást nem
  // mond le — a döntés a felhasználóé).
  let recall: RecallRiskSyncResult | null = null;
  if (recallRiskChanged) {
    try {
      recall = await syncRecallTasksForRiskChange(episodeId);
    } catch (e) {
      logger.error('Recall-szinkron sikertelen a rizikószint-váltás után:', e);
    }
  }

  const planStartAfterSelect = hasPlanStartCol ? ', pe.plan_start_date as "planStartDate"' : '';
  const after = await pool.query(
    `SELECT pe.id, pe.care_pathway_id as "carePathwayId", pe.care_pathway_version as "carePathwayVersion",
      pe.assigned_provider_id as "assignedProviderId", pe.treatment_type_id as "treatmentTypeId"${
        hasRecallRiskCol ? ', pe.recall_risk_level as "recallRiskLevel"' : ''
      }${planStartAfterSelect},
      tt.code as "treatmentTypeCode", tt.label_hu as "treatmentTypeLabel"
     FROM patient_episodes pe
     LEFT JOIN treatment_types tt ON pe.treatment_type_id = tt.id
     WHERE pe.id = $1`,
    [episodeId]
  );
  const episode = after.rows[0];

  if (episode?.carePathwayId && episode?.assignedProviderId) {
    try {
      await createInitialSlotIntentsForEpisode(episodeId);
    } catch (e) {
      logger.error('Failed to create initial slot intents on episode activation:', e);
    }
  }

  return NextResponse.json(recallRiskProvided ? { episode, recall } : { episode });
});

// ────────────────────────────────────────────────────────────────────────────
// Shared helpers
// ────────────────────────────────────────────────────────────────────────────

const EPISODE_PATHWAYS_QUERY = `
  SELECT ep.id, ep.care_pathway_id as "carePathwayId", ep.ordinal, ep.jaw,
         cp.name as "pathwayName",
         (SELECT COUNT(*)::int FROM episode_work_phases ewp WHERE ewp.source_episode_pathway_id = ep.id) as "stepCount"
  FROM episode_pathways ep
  JOIN care_pathways cp ON ep.care_pathway_id = cp.id
  WHERE ep.episode_id = $1
  ORDER BY ep.ordinal`;

// ────────────────────────────────────────────────────────────────────────────
// Multi-pathway helpers
// ────────────────────────────────────────────────────────────────────────────

async function handleAddPathway(
  pool: Awaited<ReturnType<typeof getDbPool>>,
  episodeId: string,
  carePathwayId: unknown,
  jaw: 'felso' | 'also' | null,
  changedBy = 'unknown'
) {
  if (!carePathwayId || typeof carePathwayId !== 'string') {
    return NextResponse.json({ error: 'carePathwayId kötelező (string UUID)' }, { status: 400 });
  }

  const ep = await pool.query(
    `SELECT id, status FROM patient_episodes WHERE id = $1`,
    [episodeId]
  );
  if (ep.rows.length === 0) {
    return NextResponse.json({ error: 'Epizód nem található' }, { status: 404 });
  }
  if (ep.rows[0].status !== 'open') {
    return NextResponse.json({ error: 'Csak aktív epizódra alkalmazható kezelési terv sablon' }, { status: 400 });
  }

  const pw = await pool.query(
    `SELECT id, name, work_phases_json, steps_json FROM care_pathways WHERE id = $1`,
    [carePathwayId]
  );
  if (pw.rows.length === 0) {
    return NextResponse.json({ error: 'Kezelési terv sablon nem található' }, { status: 404 });
  }

  const templates = pathwayTemplatesFromCarePathwayRow(pw.rows[0]) ?? [];

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const active=await client.query("SELECT id FROM patient_episodes WHERE id=$1 AND status='open' FOR UPDATE",[episodeId]);
    if(!active.rows.length){
      await client.query('ROLLBACK');
      return NextResponse.json({error:'Csak az aktív epizód módosítható.'},{status:409});
    }

    const ordRow = await client.query(
      `SELECT COALESCE(MAX(ordinal), -1) + 1 as next_ord FROM episode_pathways WHERE episode_id = $1`,
      [episodeId]
    );
    const ordinal = ordRow.rows[0].next_ord;

    let epPathwayId: string;
    try {
      const ins = await client.query(
        `INSERT INTO episode_pathways (episode_id, care_pathway_id, ordinal, jaw)
         VALUES ($1, $2, $3, $4) RETURNING id`,
        [episodeId, carePathwayId, ordinal, jaw]
      );
      epPathwayId = ins.rows[0].id;
    } catch (e: unknown) {
      await client.query('ROLLBACK');
      if (typeof e === 'object' && e !== null && 'code' in e && (e as { code: string }).code === '23505') {
        const jawLabel = jaw === 'felso' ? 'felső állcsontra' : jaw === 'also' ? 'alsó állcsontra' : '';
        return NextResponse.json({ error: `Ez a sablon már alkalmazva van erre az epizódra${jawLabel ? ` (${jawLabel})` : ''}` }, { status: 409 });
      }
      throw e;
    }

    if (ordinal === 0) {
      await client.query(
        `UPDATE patient_episodes SET care_pathway_id = $1 WHERE id = $2 AND care_pathway_id IS NULL`,
        [carePathwayId, episodeId]
      );
    }

    if (templates && templates.length > 0) {
      const maxSeqRow = await client.query(
        `SELECT COALESCE(MAX(seq), -1) as max_seq FROM episode_work_phases WHERE episode_id = $1`,
        [episodeId]
      );
      let nextSeq: number = (maxSeqRow.rows[0].max_seq ?? -1) + 1;

      // WP-4.1a invariáns: minden új fázis vizitbe születik — a sablon-
      // alkalmazás fázisonként külön (egyfős) vizitet hoz létre, a mai
      // soronkénti modell megfelelőjeként.
      const visitIds = await createEpisodeVisitsBatch(
        client,
        episodeId,
        templates.map((t) => ({ daysOffset: t.default_days_offset ?? 7 }))
      );

      const insertValues: unknown[] = [];
      const insertPlaceholders: string[] = [];
      let pIdx = 1;

      for (let i = 0; i < templates.length; i++) {
        const ph = templates[i];
        insertPlaceholders.push(
          `($${pIdx}, $${pIdx + 1}, $${pIdx + 2}, $${pIdx + 3}, $${pIdx + 4}, $${pIdx + 5}, $${pIdx + 6}, $${pIdx + 7}, $${pIdx + 8})`
        );
        insertValues.push(
          episodeId,
          ph.work_phase_code,
          i,
          ph.pool ?? 'work',
          ph.duration_minutes ?? 30,
          ph.default_days_offset ?? 7,
          epPathwayId,
          nextSeq + i,
          visitIds[i]
        );
        pIdx += 9;
      }

      const insertedPhases = await client.query(
        `INSERT INTO episode_work_phases (episode_id, work_phase_code, pathway_order_index, pool, duration_minutes, default_days_offset, source_episode_pathway_id, seq, visit_id)
         VALUES ${insertPlaceholders.join(', ')}
         RETURNING id`,
        insertValues
      );

      // WP-2.1 (review MAJOR): a sablon-alkalmazás elsődleges UI-útja is
      // fázisonkénti template_apply audit sort ír — a generate-tel azonos
      // mintával, a mutációval EGY tranzakcióban.
      const pathwayName: string | null = pw.rows[0]?.name ?? null;
      for (const inserted of insertedPhases.rows as Array<{ id: string }>) {
        await insertWorkPhaseAudit(client, {
          episodeWorkPhaseId: inserted.id,
          episodeId,
          oldStatus: null,
          newStatus: 'pending',
          changedBy,
          changeType: 'template_apply',
          reason: `Sablon alkalmazása: ${pathwayName ?? carePathwayId}`,
        });
      }
    }

    await client.query('COMMIT');

    try {
      await invalidateIntentsForEpisode(episodeId, 'pathway_changed');
    } catch { /* non-blocking */ }

    const epPathways = await pool.query(EPISODE_PATHWAYS_QUERY, [episodeId]);

    return NextResponse.json(
      { episodePathways: mapEpisodePathwayRows(epPathways.rows as EpisodePathwayApiRow[]), added: true },
      { status: 201 }
    );
  } catch (txError) {
    await client.query('ROLLBACK');
    throw txError;
  } finally {
    client.release();
  }
}

/**
 * Sablon eltávolítása az epizódról.
 *
 * Alapesetben csak akkor megy, ha a sablonból nincs foglalt vagy teljesített
 * munkafázis — ilyenkor 409 + `code: 'PATHWAY_HAS_ACTIVE_PHASES'` jön vissza,
 * és a kliens a felhasználó megerősítése után `force: true`-val ismételheti.
 * Force esetén a foglalások lemondásra kerülnek, a fázisok pedig törlődnek.
 */
async function handleRemovePathway(
  pool: Awaited<ReturnType<typeof getDbPool>>,
  episodeId: string,
  carePathwayId: unknown,
  episodePathwayIdParam?: unknown,
  force = false,
  changedBy = 'unknown'
) {
  let epPathwayId: string;

  if (episodePathwayIdParam && typeof episodePathwayIdParam === 'string') {
    const epPathway = await pool.query(
      `SELECT ep.id FROM episode_pathways ep WHERE ep.id = $1 AND ep.episode_id = $2`,
      [episodePathwayIdParam, episodeId]
    );
    if (epPathway.rows.length === 0) {
      return NextResponse.json({ error: 'Ez a sablon nincs alkalmazva az epizódon' }, { status: 404 });
    }
    epPathwayId = epPathway.rows[0].id;
  } else {
    if (!carePathwayId || typeof carePathwayId !== 'string') {
      return NextResponse.json({ error: 'carePathwayId vagy episodePathwayId kötelező (string UUID)' }, { status: 400 });
    }
    const epPathway = await pool.query(
      `SELECT ep.id FROM episode_pathways ep WHERE ep.episode_id = $1 AND ep.care_pathway_id = $2`,
      [episodeId, carePathwayId]
    );
    if (epPathway.rows.length === 0) {
      return NextResponse.json({ error: 'Ez a sablon nincs alkalmazva az epizódon' }, { status: 404 });
    }
    epPathwayId = epPathway.rows[0].id;
  }

  const activePhases = await pool.query(
    `SELECT
       COUNT(*) FILTER (WHERE status = 'scheduled')::int as scheduled_cnt,
       COUNT(*) FILTER (WHERE status = 'completed')::int as completed_cnt
     FROM episode_work_phases
     WHERE source_episode_pathway_id = $1`,
    [epPathwayId]
  );
  const scheduledCnt = activePhases.rows[0].scheduled_cnt as number;
  const completedCnt = activePhases.rows[0].completed_cnt as number;
  if (!force && scheduledCnt + completedCnt > 0) {
    return NextResponse.json(
      {
        error:
          'A sablonnak van foglalt vagy teljesített munkafázisa. Megerősítés után eltávolítható — a foglalások lemondásra kerülnek.',
        code: 'PATHWAY_HAS_ACTIVE_PHASES',
        scheduledCount: scheduledCnt,
        completedCount: completedCnt,
      },
      { status: 409 }
    );
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const active=await client.query("SELECT id FROM patient_episodes WHERE id=$1 AND status='open' FOR UPDATE",[episodeId]);
    if(!active.rows.length){
      await client.query('ROLLBACK');
      return NextResponse.json({error:'Csak az aktív epizód módosítható.'},{status:409});
    }

    const phasesToDelete = await client.query(
      `SELECT id, work_phase_code, status, visit_id FROM episode_work_phases WHERE source_episode_pathway_id = $1 FOR UPDATE`,
      [epPathwayId]
    );
    const phaseRows = phasesToDelete.rows as Array<{
      id: string;
      work_phase_code: string | null;
      status: string;
      visit_id: string | null;
    }>;
    await releaseWorkPhasesForDelete(
      client,
      episodeId,
      phaseRows.map((r) => ({
        id: r.id,
        workPhaseCode: r.work_phase_code,
      }))
    );

    // Fázisonkénti tombstone audit sor a DELETE ELŐTT (WP-0.3) — a 084-es
    // migráció óta ezek a sorok a törlést túlélik (episode_work_phase_id →
    // NULL, a snapshot oszlopok őrzik, mi volt a fázis).
    for (const ph of phaseRows) {
      await insertWorkPhaseAudit(client, {
        episodeWorkPhaseId: ph.id,
        episodeId,
        oldStatus: ph.status,
        newStatus: 'deleted',
        changedBy,
        // WP-2.1: a sablon-eltávolítás megkülönböztethető a kézi törléstől.
        changeType: 'template_remove',
        reason: force
          ? 'Sablon force-eltávolítása az epizódról (foglalt/teljesített fázisokkal együtt, a foglalások lemondásra kerültek)'
          : 'Sablon eltávolítása az epizódról',
      });
    }

    await client.query(`DELETE FROM episode_work_phases WHERE source_episode_pathway_id = $1`, [epPathwayId]);

    // WP-4.1a (review-javítás): a törölt sorok kiürült vizitjei nem maradnak
    // árván. Csak üres vizitet töröl — vegyes (más sablonból is tagot
    // tartalmazó) vizit marad.
    await deleteEpisodeVisitsIfEmpty(
      client,
      Array.from(new Set(phaseRows.map((r) => r.visit_id).filter((v): v is string => !!v)))
    );

    await client.query(
      `DELETE FROM episode_pathways WHERE id = $1`,
      [epPathwayId]
    );

    await client.query(
      `WITH numbered AS (
        SELECT id, ROW_NUMBER() OVER (ORDER BY seq, pathway_order_index) - 1 as new_seq
        FROM episode_work_phases WHERE episode_id = $1
      )
      UPDATE episode_work_phases SET seq = numbered.new_seq
      FROM numbered WHERE episode_work_phases.id = numbered.id`,
      [episodeId]
    );

    const remaining = await client.query(
      `SELECT care_pathway_id FROM episode_pathways WHERE episode_id = $1 ORDER BY ordinal LIMIT 1`,
      [episodeId]
    );
    const newLegacyId = remaining.rows[0]?.care_pathway_id ?? null;
    await client.query(
      `UPDATE patient_episodes SET care_pathway_id = $1 WHERE id = $2`,
      [newLegacyId, episodeId]
    );

    await client.query('COMMIT');

    try {
      await invalidateIntentsForEpisode(episodeId, 'pathway_changed');
    } catch { /* non-blocking */ }

    const epPathways = await pool.query(EPISODE_PATHWAYS_QUERY, [episodeId]);

    return NextResponse.json({
      episodePathways: mapEpisodePathwayRows(epPathways.rows as EpisodePathwayApiRow[]),
      removed: true,
      removedPhaseCount: phasesToDelete.rows.length,
    });
  } catch (txError) {
    await client.query('ROLLBACK');
    throw txError;
  } finally {
    client.release();
  }
}
