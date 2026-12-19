import { NextRequest, NextResponse } from 'next/server';
import { getDbPool } from '@/lib/db';
import { roleHandler } from '@/lib/api/route-handler';
import { getStepLabelMap } from '@/lib/step-labels';
import {
  normalizePathwayWorkPhaseArray,
  pathwayTemplatesFromCarePathwayRow,
} from '@/lib/pathway-work-phases-for-episode';
import { isReadPlanItemsEnabled } from '@/lib/plan-items-flags';
import { loadPlanItemLinksByLegacyEwp } from '@/lib/episode-plan-read-model';
import { isAppointmentActive } from '@/lib/active-appointment';
import { probeColumnExists } from '@/lib/schema-probe';
import type { EpisodeObstacle } from '@/lib/episode-obstacles';

export const dynamic = 'force-dynamic';

export type TimelineStepStatus = 'completed' | 'booked' | 'planned';

interface TimelineStep {
  appointmentConflict?: boolean;
  workPhaseId?: string | null;
  stepCode: string;
  stepSeq: number;
  label: string;
  pool: string;
  durationMinutes: number;
  status: TimelineStepStatus;
  windowStart: string | null;
  windowEnd: string | null;
  appointmentId: string | null;
  appointmentStart: string | null;
  appointmentStatus: string | null;
  intentId: string | null;
  intentState: string | null;
  /** Populated when READ_PLAN_ITEMS and a pathway-linked plan item exists for this work phase. */
  planItemId?: string | null;
}

interface StageInterval {
  stageCode: string;
  /** A stage_catalog label_hu-ja (code+reason szerint); fallback: a kód. */
  label: string;
  start: string;
  end: string;
}

interface TimelineEpisode {
  episodeId: string;
  patientId: string;
  patientName: string;
  patientDeceased: boolean;
  reason: string;
  status: string;
  openedAt: string;
  /** COALESCE(plan_start_date, opened_at) — a kezelés tényleges kezdete (rendezéshez). */
  started: string;
  closedAt: string | null;
  carePathwayName: string | null;
  assignedProviderId: string | null;
  assignedProviderName: string | null;
  treatmentTypeLabel: string | null;
  /** A legutóbbi stádium kódja (STAGE_0..STAGE_7); STAGE_7 = gondozás alatt. */
  currentStageCode: string | null;
  /** A legutóbbi stádium emberi neve a stage_catalog-ból (reason szerint). */
  currentStageLabel: string | null;
  /** Stádium-intervallumok az egyesített idővonal háttérsávjához. */
  stageIntervals: StageInterval[];
  steps: TimelineStep[];
  etaHeuristic: string | null;
  obstacles: Pick<EpisodeObstacle, 'id' | 'key' | 'waitingOn' | 'waitingSince'>[];
}

const PROTETIKAI_STAGE_CODES = ['STAGE_5', 'STAGE_6', 'STAGE_7'] as const;

export const GET = roleHandler(['admin', 'beutalo_orvos', 'fogpótlástanász'], async (req, { auth }) => {
  const searchParams = req.nextUrl.searchParams;
  const episodeStatus = searchParams.get('status') ?? 'open';
  const patientId = searchParams.get('patientId');
  const episodeId = searchParams.get('episodeId');
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if ((patientId && !uuid.test(patientId)) || (episodeId && (!patientId || !uuid.test(episodeId)))) {
    return NextResponse.json({ error: 'Érvénytelen beteg vagy epizód' }, { status: 400 });
  }
  const providerId = searchParams.get('providerId');
  const searchRaw = searchParams.get('search')?.trim() ?? '';
  const limit = Math.min(Math.max(1, Number.parseInt(searchParams.get('limit') ?? '', 10) || 50), 200);
  const offset = Math.max(0, Number.parseInt(searchParams.get('offset') ?? '', 10) || 0);
  // Egyesített „betegút" nézet: aktív kezelések (a legutóbbi stádium ≠ STAGE_7
  // „gondozás alatt"), a kezelés kezdete szerint növekvő sorrendben.
  const activeOnly = searchParams.get('activeOnly') === '1';
  const ordering = searchParams.get('ordering') === 'start_asc' ? 'start_asc' : 'eta_asc';

  const pool = getDbPool();
  const now = new Date();
  const readPlanItems = isReadPlanItemsEnabled();
  const apptPlanItemFilter = readPlanItems ? 'AND a.plan_item_id IS NULL' : '';

  // A patient workspace also includes custom plans and aftercare without a template.
  const whereParts: string[] = patientId ? [] : [
    `(pe.care_pathway_id IS NOT NULL OR EXISTS (SELECT 1 FROM episode_pathways ep2 WHERE ep2.episode_id = pe.id))`,
  ];
  const params: unknown[] = [];
  let pi = 1;

  if (patientId) {
    whereParts.push(`pe.patient_id = $${pi++}`);
    params.push(patientId);
  }
  if (episodeId) {
    whereParts.push(`pe.id = $${pi++}`);
    params.push(episodeId);
  }
  if (episodeStatus !== 'all') {
    whereParts.push(`pe.status = $${pi}`);
    params.push(episodeStatus);
    pi++;
  }
  if (providerId) {
    whereParts.push(`pe.assigned_provider_id = $${pi}`);
    params.push(providerId);
    pi++;
  }
  if (searchRaw) {
    whereParts.push(`p.nev ILIKE $${pi}`);
    params.push(`%${searchRaw}%`);
    pi++;
  }

  // Apply eligibility and the requested start order before the page boundary.
  if (activeOnly) {
    whereParts.push(`(SELECT se.stage_code FROM stage_events se WHERE se.episode_id = pe.id
      ORDER BY se.at DESC, se.created_at DESC, se.id DESC LIMIT 1) IS DISTINCT FROM 'STAGE_7'`);
  }
  const episodeOrder = ordering === 'start_asc'
    ? 'COALESCE(pe.plan_start_date, pe.opened_at) ASC, pe.id ASC'
    : 'pe.opened_at DESC, pe.id ASC';
  params.push(limit, offset);
  const episodesResult = await pool.query(
    `SELECT COUNT(*) OVER () AS matching_count, pe.id as episode_id, pe.patient_id, pe.reason, pe.status, pe.opened_at,
            pe.plan_start_date, pe.closed_at,
            pe.assigned_provider_id,
            p.nev as patient_name, (p.halal_datum IS NOT NULL) as patient_deceased,
            cp.name as care_pathway_name, cp.work_phases_json, cp.steps_json,
            u.doktor_neve as assigned_provider_name,
            tt.label_hu as treatment_type_label
     FROM patient_episodes pe
     JOIN patients p ON pe.patient_id = p.id
     LEFT JOIN care_pathways cp ON pe.care_pathway_id = cp.id
     LEFT JOIN users u ON pe.assigned_provider_id = u.id
     LEFT JOIN treatment_types tt ON pe.treatment_type_id = tt.id
     WHERE ${whereParts.join(' AND ')}
     ORDER BY ${episodeOrder}
     LIMIT $${pi} OFFSET $${pi + 1}`,
    params
  );

  if (episodesResult.rows.length === 0) {
    return NextResponse.json({
      episodes: [],
      meta: {
        serverNow: now.toISOString(),
        fetchedAt: now.toISOString(),
        timezone: 'Europe/Budapest',
        ordering,
        matchingEpisodes: 0,
        nextOffset: null,
        readPlanItemsEnabled: readPlanItems,
        counts: { totalEpisodes: 0, actionNeededIn7d: 0 },
      },
    });
  }

  const episodeIds = episodesResult.rows.map((r: { episode_id: string }) => r.episode_id);

  const multiPathwayStepsMap = new Map<
    string,
    NonNullable<ReturnType<typeof normalizePathwayWorkPhaseArray>>
  >();
  const multiPathwayNamesMap = new Map<string, string>();
  const rowHasPathwayPhases = (r: { work_phases_json?: unknown; steps_json?: unknown }) => {
    const n = pathwayTemplatesFromCarePathwayRow(r);
    return !!(n && n.length > 0);
  };
  const needsMultiPathway = episodesResult.rows.filter((r) => !rowHasPathwayPhases(r));
  if (needsMultiPathway.length > 0) {
    const needsIds = needsMultiPathway.map((r: { episode_id: string }) => r.episode_id);
    const mpResult = await pool.query(
      `SELECT ep.episode_id, cp.name, cp.work_phases_json, cp.steps_json
       FROM episode_pathways ep
       JOIN care_pathways cp ON ep.care_pathway_id = cp.id
       WHERE ep.episode_id = ANY($1)
       ORDER BY ep.episode_id, ep.ordinal`,
      [needsIds]
    );
    for (const row of mpResult.rows) {
      const epId = row.episode_id as string;
      const templates = pathwayTemplatesFromCarePathwayRow(row);
      if (!templates?.length) continue;
      const existing = multiPathwayStepsMap.get(epId) ?? [];
      existing.push(...templates);
      multiPathwayStepsMap.set(epId, existing);
      if (!multiPathwayNamesMap.has(epId)) {
        multiPathwayNamesMap.set(epId, row.name);
      } else {
        multiPathwayNamesMap.set(epId, multiPathwayNamesMap.get(epId) + ' + ' + row.name);
      }
    }
  }

  // Egy kliensen sorban: elkerüljük az 5 egyidejű pool.query-t (max pool≈5 → más route-tal
  // „timeout exceeded when trying to connect”). A címke-térkép cache-elt, előre töltjük.
  const stepLabelMap = await getStepLabelMap();
  const episodeIdsParam = [episodeIds];
  const client = await pool.connect();
  let apptsResult;
  let intentsResult;
  let stagesResult;
  let episodeStepsResult;
  let obstaclesResult;
  try {
    const hasDetached = await probeColumnExists(client, 'appointments', 'visit_detached_at');
    const hasVisitLink = await probeColumnExists(client, 'episode_visits', 'appointment_id');
    // Same identity as the booking worklist. Prefer the phase's saved link and
    // resolve merged children to their visible primary. One booking, one phase.
    apptsResult = await client.query(
      `SELECT a.id, a.episode_id, COALESCE(a.step_code, si.step_code) AS step_code,
              COALESCE(a.step_seq, si.step_seq) AS step_seq,
              COALESCE(phase_owner.phase_id, ewp.merged_into_episode_work_phase_id, a.work_phase_id, si.work_phase_id) AS work_phase_id,
              COALESCE(ats.start_time, a.start_time) AS start_time, a.appointment_status
       FROM appointments a
       JOIN patient_episodes pe ON pe.id = a.episode_id AND pe.patient_id = a.patient_id
       LEFT JOIN available_time_slots ats ON ats.id = a.time_slot_id
       LEFT JOIN slot_intents si ON a.slot_intent_id = si.id AND si.episode_id = a.episode_id
       LEFT JOIN episode_work_phases ewp ON ewp.id = COALESCE(a.work_phase_id, si.work_phase_id)
                                         AND ewp.episode_id = a.episode_id
       LEFT JOIN LATERAL (
         SELECT COALESCE(link.merged_into_episode_work_phase_id, link.id) AS phase_id
         FROM episode_work_phases link
         WHERE link.appointment_id = a.id AND link.episode_id = a.episode_id
         ORDER BY (link.id = a.work_phase_id) DESC, link.id
         LIMIT 1
       ) phase_owner ON true
       WHERE a.episode_id = ANY($1)
         ${hasDetached ? 'AND a.visit_detached_at IS NULL' : ''}
         AND a.approval_status IS DISTINCT FROM 'rejected'
         AND a.appointment_status IS DISTINCT FROM 'cancelled_by_doctor'
         AND a.appointment_status IS DISTINCT FROM 'cancelled_by_patient'
         ${apptPlanItemFilter}
       ORDER BY COALESCE(ats.start_time, a.start_time) ASC NULLS LAST, a.id`,
      episodeIdsParam
    );
    intentsResult = await client.query(
      `SELECT si.id, si.episode_id, si.step_code, si.step_seq, si.window_start, si.window_end, si.state,
              COALESCE(ewp.merged_into_episode_work_phase_id, si.work_phase_id) AS work_phase_id
       FROM slot_intents si
       LEFT JOIN episode_work_phases ewp ON ewp.id = si.work_phase_id AND ewp.episode_id = si.episode_id
       WHERE si.episode_id = ANY($1)
         AND si.state IN ('open', 'expired', 'converted')
       ORDER BY (si.state = 'open'), si.created_at, si.id`,
      episodeIdsParam
    );
    stagesResult = await client.query(
      `SELECT episode_id, stage_code, at
       FROM stage_events
       WHERE episode_id = ANY($1)
       ORDER BY episode_id, at ASC, created_at ASC, id ASC`,
      episodeIdsParam
    );
    episodeStepsResult = await client.query(
      `SELECT ewp.id as episode_work_phase_id, ewp.episode_id, ewp.work_phase_code as step_code,
              COALESCE(ewp.seq, ewp.pathway_order_index) as step_seq,
              ewp.pool, ewp.duration_minutes, ewp.custom_label, ewp.status, ewp.completed_at,
              ${hasVisitLink ? `EXISTS (
                SELECT 1 FROM episode_visits v
                JOIN appointments booked ON booked.id = v.appointment_id AND booked.episode_id = v.episode_id
                JOIN episode_work_phases owner ON owner.id = booked.work_phase_id AND owner.episode_id = v.episode_id
                WHERE v.id = ewp.visit_id AND v.episode_id = ewp.episode_id AND owner.visit_id <> v.id
                  AND (booked.appointment_status IS NULL OR booked.appointment_status = 'completed')
                  AND booked.approval_status IS DISTINCT FROM 'rejected'
                  ${hasDetached ? 'AND booked.visit_detached_at IS NULL' : ''}
              )` : 'false'} AS appointment_conflict
       FROM episode_work_phases ewp
       WHERE ewp.episode_id = ANY($1)
         AND (ewp.merged_into_episode_work_phase_id IS NULL)
       ORDER BY ewp.episode_id, COALESCE(ewp.seq, ewp.pathway_order_index)`,
      episodeIdsParam
    );
    obstaclesResult = await client.query(
      `SELECT episode_id, id, key, waiting_on as "waitingOn", waiting_since as "waitingSince"
       FROM episode_blocks WHERE episode_id = ANY($1) AND active = true
         AND (expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP)
       ORDER BY waiting_since ASC, id`,
      episodeIdsParam
    );
  } finally {
    client.release();
  }

  const planLinksByLegacyEwp = readPlanItems
    ? await loadPlanItemLinksByLegacyEwp(pool, episodeIds)
    : new Map();

  const obstaclesByEpisode = new Map<string, TimelineEpisode['obstacles']>();
  for (const row of obstaclesResult.rows) {
    const group = obstaclesByEpisode.get(row.episode_id) ?? [];
    group.push({ id: row.id, key: row.key, waitingOn: row.waitingOn, waitingSince: row.waitingSince });
    obstaclesByEpisode.set(row.episode_id, group);
  }

  const nowIso = now.toISOString();
  const toIso = (v: string | Date | null | undefined): string | null =>
    v == null ? null : v instanceof Date ? v.toISOString() : new Date(v).toISOString();

  // A stage_events most ASC sorrendben jön → a ciklus végén a legutóbbi stádium
  // marad a `stageByEpisode`-ban, és egyúttal felépítjük a stádium-intervallumokat
  // (egy stádium az `at`-tól a következő stádium `at`-jáig, az utolsó a lezárásig
  // / mostig) az egyesített idővonal háttérsávjához.
  const closedByEpisode = new Map<string, string | null>();
  for (const ep of episodesResult.rows) {
    closedByEpisode.set(ep.episode_id, toIso(ep.closed_at));
  }
  const stageByEpisode = new Map<string, string>();
  const stageEventsByEpisode = new Map<string, { stageCode: string; at: string }[]>();
  for (const row of stagesResult.rows as { episode_id: string; stage_code: string; at: string | Date }[]) {
    const at = toIso(row.at) ?? nowIso;
    stageByEpisode.set(row.episode_id, row.stage_code);
    const arr = stageEventsByEpisode.get(row.episode_id) ?? [];
    arr.push({ stageCode: row.stage_code, at });
    stageEventsByEpisode.set(row.episode_id, arr);
  }
  // Stádium-címkék a stage_catalog-ból: (code, reason) → label_hu. A label-t
  // a kliens NEM találja ki — innen jön (reason-specifikus). A legendhez egy
  // kód → label térkép (order_index szerint rendezve).
  const catalogRows = (
    await pool
      .query(`SELECT code, reason, label_hu, order_index FROM stage_catalog`)
      .catch(() => ({ rows: [] as { code: string; reason: string; label_hu: string; order_index: number }[] }))
  ).rows as { code: string; reason: string; label_hu: string; order_index: number }[];
  const labelByCodeReason = new Map<string, string>();
  const legendByCode = new Map<string, { code: string; label: string; order: number }>();
  for (const r of catalogRows) {
    labelByCodeReason.set(`${r.code}|${r.reason}`, r.label_hu);
    if (!legendByCode.has(r.code)) legendByCode.set(r.code, { code: r.code, label: r.label_hu, order: r.order_index ?? 0 });
  }
  const labelFor = (code: string | null, reason: string): string | null =>
    code ? (labelByCodeReason.get(`${code}|${reason}`) ?? code) : null;

  const stageIntervalsByEpisode = new Map<string, StageInterval[]>();
  for (const [epId, evs] of Array.from(stageEventsByEpisode.entries())) {
    const closed = closedByEpisode.get(epId) ?? null;
    const reason = (episodesResult.rows.find((r) => r.episode_id === epId)?.reason as string) ?? '';
    const intervals: StageInterval[] = [];
    for (let i = 0; i < evs.length; i++) {
      intervals.push({
        stageCode: evs[i].stageCode,
        label: labelFor(evs[i].stageCode, reason) ?? evs[i].stageCode,
        start: evs[i].at,
        end: i < evs.length - 1 ? evs[i + 1].at : (closed ?? nowIso),
      });
    }
    stageIntervalsByEpisode.set(epId, intervals);
  }

  const apptsByEpisode = new Map<string, typeof apptsResult.rows>();
  for (const a of apptsResult.rows) {
    const arr = apptsByEpisode.get(a.episode_id) ?? [];
    arr.push(a);
    apptsByEpisode.set(a.episode_id, arr);
  }
  const intentsByEpisode = new Map<string, typeof intentsResult.rows>();
  for (const i of intentsResult.rows) {
    const arr = intentsByEpisode.get(i.episode_id) ?? [];
    arr.push(i);
    intentsByEpisode.set(i.episode_id, arr);
  }

  const stepsByEpisode = new Map<string, typeof episodeStepsResult.rows>();
  for (const row of episodeStepsResult.rows) {
    const arr = stepsByEpisode.get(row.episode_id) ?? [];
    arr.push(row);
    stepsByEpisode.set(row.episode_id, arr);
  }

  interface StepSource {
    appointmentConflict?: boolean;
    stepCode: string;
    stepSeq: number;
    label: string;
    pool: string;
    durationMinutes: number;
    episodeWorkPhaseId: string;
    completedAt?: string | null;
    completed?: boolean;
  }

  const episodes: TimelineEpisode[] = [];
  for (const ep of episodesResult.rows) {
    const resolvedPathwayName = ep.care_pathway_name ?? multiPathwayNamesMap.get(ep.episode_id) ?? null;

    const esRows = stepsByEpisode.get(ep.episode_id);
    let stepSources: StepSource[];

    if (esRows && esRows.length > 0) {
      stepSources = esRows.filter((r) => r.status !== 'skipped').map((r: Record<string, unknown>) => ({
        stepCode: r.step_code as string,
        stepSeq: Number(r.step_seq),
        label: (r.custom_label as string) || stepLabelMap.get(r.step_code as string) || (r.step_code as string),
        pool: r.pool as string,
        durationMinutes: (r.duration_minutes as number) ?? 30,
        episodeWorkPhaseId: r.episode_work_phase_id as string,
        appointmentConflict: r.appointment_conflict === true,
        completedAt: toIso(r.completed_at as string | Date | null),
        completed: r.status === 'completed',
      }));
    } else {
      const pathwaySteps =
        multiPathwayStepsMap.get(ep.episode_id) ??
        pathwayTemplatesFromCarePathwayRow(ep) ??
        [];
      // An episode with no remaining template steps still occupies a row and has stage history.
      stepSources = pathwaySteps.map((ps, idx) => ({
        stepCode: ps.work_phase_code,
        stepSeq: idx,
        label: ps.label ?? stepLabelMap.get(ps.work_phase_code) ?? ps.work_phase_code,
        pool: ps.pool,
        durationMinutes: ps.duration_minutes ?? 30,
        episodeWorkPhaseId: '',
      }));
    }

    const steps: TimelineStep[] = [];
    const appts = apptsByEpisode.get(ep.episode_id) ?? [];
    const intents = intentsByEpisode.get(ep.episode_id) ?? [];
    const currentStage = stageByEpisode.get(ep.episode_id) ?? null;
    const isProtetikai = currentStage != null && (PROTETIKAI_STAGE_CODES as readonly string[]).includes(currentStage);

    // FIFO queue per step_code a `step_seq IS NULL` appointmentekhez:
    // ha az epizódban több (pl. ismételt KONTROLL) lépés van ugyanazzal a
    // code-dal és a foglalás snapshot-ja nem rögzítette a `step_seq`-et,
    // korábban csak az ELSŐ appointment matchel-t a stepre, a többi
    // eldobódott. A queue-val a `start_time ASC`-rendezésben sorrendben
    // fogyasztják a step-ek (FIFO).
    // Sequence and code are snapshots from booking time. After a reorder,
    // assigning a linked record by sequence can put it on a different patient visit.
    type ApptRow = (typeof appts)[number];
    const legacyKey = (seq: number, code: string) => `legacy:${seq}:${code}`;
    const apptByKey = new Map<string, ApptRow>();
    const apptByCodeOnlyQueue = new Map<string, ApptRow[]>();
    for (const a of appts) {
      if (a.work_phase_id || (a.step_seq != null && a.step_code)) {
        const key = a.work_phase_id || legacyKey(a.step_seq, a.step_code);
        const current = apptByKey.get(key);
        if (!current || !isAppointmentActive(current.appointment_status)) apptByKey.set(key, a);
      } else if (a.step_code) {
        const queue = apptByCodeOnlyQueue.get(a.step_code) ?? [];
        queue.push(a);
        apptByCodeOnlyQueue.set(a.step_code, queue);
      }
    }
    const intentByKey = new Map<string, (typeof intents)[number]>();
    for (const i of intents) {
      if (i.work_phase_id) intentByKey.set(i.work_phase_id, i);
      else if (i.step_seq != null) intentByKey.set(legacyKey(i.step_seq, i.step_code), i);
    }

    let etaHeuristic: string | null = null;

    for (const src of stepSources) {
      const planLink =
        readPlanItems && src.episodeWorkPhaseId
          ? planLinksByLegacyEwp.get(src.episodeWorkPhaseId)
          : undefined;

      let appt: ApptRow | null = null;
      let planItemId: string | null = null;
      const legacy = legacyKey(src.stepSeq, src.stepCode);

      if (planLink !== undefined) {
        planItemId = planLink.planItemId;
        if (planLink.appointmentId) {
          appt = {
            id: planLink.appointmentId,
            episode_id: planLink.episodeId,
            step_code: src.stepCode,
            step_seq: src.stepSeq,
            start_time: planLink.startTime,
            appointment_status: planLink.appointmentStatus,
          } as ApptRow;
        }
      }
      if (!appt) {
        appt = apptByKey.get(src.episodeWorkPhaseId) ?? apptByKey.get(legacy) ?? null;
        if (appt && !appt.work_phase_id) apptByKey.delete(legacy);
        if (!appt) {
          // FIFO consume: a legkorábbi (start_time ASC) no-step_seq
          // appointmentet rendeljük a következő ilyen step-hez. Az így
          // elfogyasztott appointmenteket a következő iteráció már nem
          // látja, így multi-step esetén minden no-seq foglalás külön
          // sorhoz kerül.
          const queue = apptByCodeOnlyQueue.get(src.stepCode);
          if (queue && queue.length > 0) {
            appt = queue.shift() ?? null;
            if (queue.length === 0) {
              apptByCodeOnlyQueue.delete(src.stepCode);
            }
          }
        }
      }
      const intent = intentByKey.get(src.episodeWorkPhaseId) ?? intentByKey.get(legacy);

      let status: TimelineStepStatus;
      let windowStart: string | null = null;
      let windowEnd: string | null = null;

      if (appt) {
        const apptStatus = appt.appointment_status;
        if (apptStatus === 'completed') {
          status = 'completed';
        } else if (apptStatus === 'no_show' || apptStatus === 'unsuccessful') {
          status = 'planned';
        } else {
          status = 'booked';
          windowStart = appt.start_time;
          const apptStart = new Date(appt.start_time);
          if (apptStart > now) {
            etaHeuristic = appt.start_time;
          }
        }
      } else if (src.completed) {
        status = 'completed';
      } else if (intent && intent.state === 'open' && isProtetikai) {
        status = 'planned';
        windowStart = intent.window_start;
        windowEnd = intent.window_end;
        if (intent.window_end) {
          etaHeuristic = intent.window_end;
        }
      } else if (intent && intent.state === 'open' && !isProtetikai) {
        status = 'planned';
        windowStart = null;
        windowEnd = null;
      } else {
        status = 'planned';
      }

      steps.push({
        workPhaseId: src.episodeWorkPhaseId || null,
        ...(src.appointmentConflict && { appointmentConflict: true }),
        stepCode: src.stepCode,
        stepSeq: src.stepSeq,
        label: src.label,
        pool: src.pool,
        durationMinutes: src.durationMinutes,
        status,
        windowStart,
        windowEnd,
        appointmentId: appt?.id ?? null,
        appointmentStart: appt?.start_time ?? src.completedAt ?? null,
        appointmentStatus: appt?.appointment_status ?? null,
        intentId: intent?.id ?? null,
        intentState: intent?.state ?? null,
        ...(readPlanItems ? { planItemId } : {}),
      });
    }

    episodes.push({
      episodeId: ep.episode_id,
      patientId: ep.patient_id,
      patientName: ep.patient_name,
      patientDeceased: Boolean(ep.patient_deceased),
      reason: ep.reason,
      status: ep.status,
      openedAt: toIso(ep.opened_at) ?? nowIso,
      started: toIso(ep.plan_start_date) ?? toIso(ep.opened_at) ?? nowIso,
      closedAt: toIso(ep.closed_at),
      carePathwayName: resolvedPathwayName,
      assignedProviderId: ep.assigned_provider_id ?? null,
      assignedProviderName: ep.assigned_provider_name,
      treatmentTypeLabel: ep.treatment_type_label,
      currentStageCode: currentStage,
      currentStageLabel: labelFor(currentStage, ep.reason as string),
      stageIntervals: stageIntervalsByEpisode.get(ep.episode_id) ?? [],
      steps,
      etaHeuristic,
      obstacles: obstaclesByEpisode.get(ep.episode_id) ?? [],
    });
  }

  const matchingEpisodes = Number(episodesResult.rows[0].matching_count ?? episodes.length);
  const endOffset = offset + episodesResult.rows.length;
  const nextOffset = endOffset < matchingEpisodes ? endOffset : null;

  // Jelmagyarázat: csak azok a stádiumok, amik ténylegesen előfordulnak a
  // látható kezeléseknél (rendezve order_index szerint).
  const presentStageCodes = new Set<string>();
  for (const e of episodes) {
    if (e.currentStageCode) presentStageCodes.add(e.currentStageCode);
    for (const iv of e.stageIntervals) presentStageCodes.add(iv.stageCode);
  }
  const stageLegend = Array.from(legendByCode.values())
    .filter((e) => presentStageCodes.has(e.code))
    .sort((a, b) => a.order - b.order)
    .map(({ code, label }) => ({ code, label }));

  const nowMs = now.getTime();
  const horizonMs = nowMs + 7 * 24 * 60 * 60 * 1000;
  let actionNeededIn7d = 0;
  for (const ep of episodes) {
    let needsAttention7d = false;
    for (const s of ep.steps) {
      const refStart = s.appointmentStart || s.windowStart;
      if (s.status === 'booked') {
        if (refStart) {
          const t = new Date(refStart).getTime();
          if (!Number.isNaN(t) && t >= nowMs && t <= horizonMs) needsAttention7d = true;
        }
      }
      if (s.status === 'planned') {
        const ws = s.windowStart ? new Date(s.windowStart).getTime() : NaN;
        const we = s.windowEnd ? new Date(s.windowEnd).getTime() : NaN;
        if (!Number.isNaN(we) && we < nowMs) {
          needsAttention7d = true;
        }
        if (!Number.isNaN(ws) && !Number.isNaN(we)) {
          if (we >= nowMs && ws <= horizonMs) needsAttention7d = true;
        } else if (!Number.isNaN(ws) && ws >= nowMs && ws <= horizonMs) {
          needsAttention7d = true;
        } else if (!Number.isNaN(we) && we >= nowMs && we <= horizonMs) {
          needsAttention7d = true;
        }
      }
    }
    if (needsAttention7d) actionNeededIn7d++;
  }

  if (ordering === 'start_asc') {
    // Legkorábban kezdett aktív kezelés elöl, legkésőbb kezdett alul.
    episodes.sort(
      (a, b) => new Date(a.started).getTime() - new Date(b.started).getTime()
    );
  } else {
    episodes.sort((a, b) => {
      if (!a.etaHeuristic && !b.etaHeuristic) return 0;
      if (!a.etaHeuristic) return 1;
      if (!b.etaHeuristic) return -1;
      return new Date(a.etaHeuristic).getTime() - new Date(b.etaHeuristic).getTime();
    });
  }

  return NextResponse.json({
    episodes,
    meta: {
      serverNow: now.toISOString(),
      fetchedAt: now.toISOString(),
      timezone: 'Europe/Budapest',
      ordering,
      matchingEpisodes,
      nextOffset,
      readPlanItemsEnabled: readPlanItems,
      stageLegend,
      counts: {
        totalEpisodes: episodes.length,
        actionNeededIn7d,
      },
    },
  });
});
