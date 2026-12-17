import { REASON_VALUES } from '@/lib/types/episode';
import { randomUUID } from 'crypto';
import type { PoolClient } from 'pg';
import { getDbPool } from '@/lib/db';
import { HttpError } from '@/lib/auth-server';
import { canonical, clinicalCommandSchema } from '@/lib/prosthesis-lifecycle/model';
import { loadEpisodeTreatmentPlan, persistEpisodeTreatmentPlan } from '@/lib/prosthesis-lifecycle/plans';
import { clinicalTemplate, reviewCommandSchema, type EpisodeClinicalReview } from './model';
import { loadEpisodeClinical, writeReview, SELECT, reviewRow, PATIENT_REVIEW_FIELDS } from './service';
import { activeReviews, effectiveTNM, facts, issues } from './guide';
import {
  normalizeGuide,
  asContent,
  eligibleCopyTarget,
  copyAllowed,
  copyEqual,
  copyValue,
  hasValue,
  narrative,
  type Command,
  type Packet,
  type GuidedContext,
} from './guide-data';

export async function guidedReady(db: Pick<PoolClient, 'query'> = getDbPool()) {
  return Boolean((await db.query("SELECT to_regclass('public.exam_drafts') AS ready")).rows[0].ready);
}
const conflict = (message: string) => new HttpError(409, message, 'EPISODE_CLINICAL_CONFLICT');
const invalid = (message: string) => new HttpError(400, message);
const draftSQL =
  'SELECT id,version,payload,recorded_at AS "recordedAt" FROM exam_drafts WHERE patient_id=$1 AND episode_id=$2 AND final_review_id IS NULL';
async function reviews(db: PoolClient, patientId: string): Promise<EpisodeClinicalReview[]> {
  const rows = await db.query(
    SELECT + ' WHERE r.patient_id=$1 ORDER BY r.effective_on DESC,r.recorded_at DESC,r.version DESC',
    [patientId],
  );
  return rows.rows.map(reviewRow);
}
export async function loadGuided(patientId: string, episodeId: string) {
  const db = await getDbPool().connect();
  try {
    await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const w = await loadEpisodeClinical(patientId, episodeId, db);
    if (!(await guidedReady(db))) {
      await db.query('COMMIT');
      return w;
    }
    const plan = await loadEpisodeTreatmentPlan(db, episodeId);
    const all = await reviews(db, patientId);
    const legacy = clinicalTemplate(
      (await db.query(`SELECT ${PATIENT_REVIEW_FIELDS} FROM patients_full WHERE id=$1`, [patientId])).rows[0],
      w.episode.reason!,
    );
    const ctx: GuidedContext = {
      legacy,
      portalHabits: (
        await db.query(
          `SELECT id,version,submitted_at AS "submittedAt",answers FROM episode_portal_habits
           WHERE patient_id=$1 AND episode_id=$2 ORDER BY version DESC`,
          [patientId, episodeId],
        )
      ).rows,
      patientBasics: legacy.basics,
      reviews: activeReviews(all),
      draft: (await db.query(draftSQL, [patientId, episodeId])).rows[0] ?? null,
      devices: (
        await db.query(
          `SELECT p.id,p.label,p.jaw,p.role FROM prosthesis_episode_links l JOIN prostheses p ON p.id=l.prosthesis_id
      WHERE p.patient_id=$1 AND NOT p.mapping_review_required AND l.episode_id=$2 ORDER BY p.created_at,p.id`,
          [patientId, episodeId],
        )
      ).rows,
      appointments: (
        await db.query(
          `SELECT id,(start_time AT TIME ZONE 'Europe/Budapest')::date::text AS day
      FROM appointments WHERE patient_id=$1 AND episode_id=$2 AND start_time<=now()
      AND COALESCE(appointment_status,'') NOT IN ('cancelled','no_show','canceled','cancelled_by_doctor','cancelled_by_patient') AND NOT EXISTS(SELECT 1 FROM clinical_visits v WHERE v.appointment_id=appointments.id) ORDER BY start_time DESC`,
          [patientId, episodeId],
        )
      ).rows,
      hasOP: !!(
        await db.query(`SELECT 1 FROM patient_documents WHERE patient_id=$1 AND tags ? 'op' LIMIT 1`, [
          patientId,
        ])
      ).rowCount,
      planVersion: plan?.version ?? 0,
      plan: plan?.treatmentPlan ?? '',
    };
    await db.query('COMMIT');
    return { ...w, guidedContext: ctx };
  } catch (e) {
    await db.query('ROLLBACK');
    throw e;
  } finally {
    db.release();
  }
}

function validateSources(p: Packet, all: EpisodeClinicalReview[], actor: string, old: Packet | undefined) {
  const g = p.guide;
  const applicable = activeReviews(all).filter(
    (r) => r.effectiveOn <= p.day && r.content.guided?.examId !== g.examId,
  );
  const source = (id: string) => applicable.find((r) => r.id === id);
  if (g.baselineReviewId && !source(g.baselineReviewId))
    throw conflict('A forrás megváltozott, vagy későbbi a vizsgálatnál.');
  if (g.tumourId && !all.some((r) => r.effectiveOn <= p.day && r.content.guided?.tumourId === g.tumourId))
    throw conflict('A megjelölt daganat nem található ennél a betegnél.');
  const h = facts(g, applicable);
  g.evidence = applicable
    .filter(
      (r) =>
        [h.site, h.operation, h.irradiation].some((x) => x?.id === r.id) ||
        Object.values(r.content.guided?.teeth ?? {}).some((t) => t.status === 'absent'),
    )
    .map((r) => r.id);
  for (const [k, c] of Object.entries(g.copies)) {
    const historical = all.find(
      (r) => r.id === c.source && r.effectiveOn <= p.day && r.content.guided?.examId !== g.examId,
    );
    const existing =
      old?.guide.copies[k]?.source === c.source ||
      all.find((r) => r.id === g.supersedesReviewId)?.content.guided?.copies[k]?.source === c.source;
    const src =
      source(c.source)?.content.guided ??
      (existing && c.decision === 'skipped' ? historical?.content.guided : undefined);
    if (!copyAllowed(k) || !src || !hasValue(src, k))
      throw conflict('A kiválasztott átemelés forrása érvénytelen.');
    if (old && old.guide.copies[k]?.source !== c.source && hasValue(old.guide, k))
      throw conflict('Kitöltött célra nem emelhető át érték.');
    if (c.decision !== 'skipped' && !eligibleCopyTarget(g, k))
      throw invalid('A másolathoz ellenőrizd a kapcsolódó alapválaszt.');
    if (k.startsWith('tooth') && ['blocked', 'absent'].includes(src.teeth[k.slice(5)].status))
      throw invalid('Erről a foghelyről nem készülhet másolat.');
    if ((c.decision === 'pending' || c.decision === 'confirmed') && !copyEqual(g, src, k))
      throw invalid('Módosult átemelt adat. Ellenőrizd a döntést.');
    if (c.decision === 'changed' && !hasValue(g, k)) throw invalid('Az üres másolatot hagyd ki.');
    const prior = old?.guide.copies[k];
    const unchanged =
      prior?.source === c.source && prior.decision === c.decision && copyEqual(g, old!.guide, k);
    g.copies[k] = {
      source: c.source,
      decision: c.decision,
      value: copyValue(src, k),
      ...(c.decision === 'pending'
        ? {}
        : { by: unchanged ? prior?.by : actor, at: unchanged ? prior?.at : new Date().toISOString() }),
    };
  }
  if (old && Object.keys(old.guide.copies).some((k) => !g.copies[k]))
    throw invalid('A forrásdöntés nem törölhető.');
  return applicable;
}
async function validateLinks(db: PoolClient, patientId: string, episodeId: string, p: Packet) {
  const g = p.guide;
  const ids = Array.from(
    new Set([...g.steps, ...g.interventions].flatMap((x) => (x.prosthesisId ? [x.prosthesisId] : []))),
  );
  if (ids.length) {
    const found = await db.query(
      `SELECT p.id FROM prosthesis_episode_links l JOIN prostheses p ON p.id=l.prosthesis_id
   WHERE p.patient_id=$1 AND NOT p.mapping_review_required AND l.episode_id=$2 AND p.id=ANY($3::uuid[]) FOR SHARE OF p,l`,
      [patientId, episodeId, ids],
    );
    if (found.rowCount !== ids.length) throw conflict('A fogpótlás nem tartozik a kiválasztott epizódhoz.');
  }
  if (
    g.appointmentId &&
    !(
      await db.query(
        `SELECT 1 FROM appointments WHERE patient_id=$1 AND episode_id=$2 AND id=$3
   AND (start_time AT TIME ZONE 'Europe/Budapest')::date=$4 AND start_time<=now()
   AND COALESCE(appointment_status,'') NOT IN ('cancelled','no_show','canceled','cancelled_by_doctor','cancelled_by_patient') AND NOT EXISTS(SELECT 1 FROM clinical_visits v WHERE v.appointment_id=appointments.id AND v.id<>$5) FOR SHARE`,
        [patientId, episodeId, g.appointmentId, p.day, g.visitId],
      )
    ).rowCount
  )
    throw conflict('Az időpont nem kapcsolható ehhez a vizithez.');
  if (g.supersedesReviewId) {
    const original = await db.query(
      `SELECT 1 FROM clinical_exams x JOIN clinical_visits v ON v.id=x.visit_id
    WHERE x.patient_id=$1 AND x.episode_id=$2 AND x.id=$3 AND x.visit_id=$4 AND x.current_review_id=$5 AND v.occurred_on=$6 AND x.kind=$8
    AND v.appointment_id IS NOT DISTINCT FROM $7 FOR UPDATE`,
      [patientId, episodeId, g.examId, g.visitId, g.supersedesReviewId, p.day, g.appointmentId, g.kind],
    );
    if (!original.rowCount) throw conflict('Csak az eredeti vizsgálat aktuális lelete javítható.');
  } else if (
    (
      await db.query(
        'SELECT 1 FROM clinical_exams WHERE id=$1 UNION ALL SELECT 1 FROM clinical_visits WHERE id=$2',
        [g.examId, g.visitId],
      )
    ).rowCount
  )
    throw conflict('A vizsgálat már elkészült.');
}
export async function saveGuided(patientId: string, episodeId: string, actor: string, c: Command) {
  const db = await getDbPool().connect();
  try {
    await db.query('BEGIN');
    const pat = (await db.query('SELECT halal_datum FROM patients WHERE id=$1 FOR UPDATE', [patientId]))
      .rows[0];
    const ep = (
      await db.query('SELECT status,reason FROM patient_episodes WHERE patient_id=$1 AND id=$2 FOR UPDATE', [
        patientId,
        episodeId,
      ])
    ).rows[0];
    if (!pat || !ep) throw new HttpError(404, 'A beteg epizódja nem található.');
    const previous = (
      await db.query(
        `SELECT v.version,v.recorded_at AS "recordedAt",v.payload,v.recorded_by,d.id,d.final_review_id AS "reviewId",d.version AS latest
    FROM exam_draft_versions v JOIN exam_drafts d ON d.id=v.draft_id WHERE d.patient_id=$1 AND d.episode_id=$2 AND v.request_key=$3`,
        [patientId, episodeId, c.requestKey],
      )
    ).rows[0];
    if (previous) {
      const { payload, recorded_by, latest, ...ack } = previous;
      if (
        recorded_by !== actor ||
        c.id !== ack.id ||
        c.version + 1 !== ack.version ||
        canonical(payload) !== canonical(c.payload) ||
        (c.action === 'final') !== !!(ack.reviewId && ack.version === latest)
      )
        throw conflict('A kéréskulcs egy másik mentéshez tartozik.');
      await db.query('COMMIT');
      return ack;
    }
    if (pat.halal_datum || ep.status !== 'open')
      throw conflict(
        'Az epizód már nem aktív. Az utolsó mentés óta végzett módosítások megmaradtak a képernyőn.',
      );
    const old = (await db.query(draftSQL + ' FOR UPDATE', [patientId, episodeId])).rows[0];
    if ((old?.version ?? 0) !== c.version || (old && old.id !== c.id))
      throw conflict('A piszkozatot időközben más módosította.');
    const p = structuredClone(c.payload),
      g = (p.guide = normalizeGuide(p.guide));
    if (
      old &&
      (old.payload.guide.examId !== g.examId ||
        old.payload.guide.visitId !== g.visitId ||
        old.payload.guide.supersedesReviewId !== g.supersedesReviewId)
    )
      throw conflict('Másik vizsgálat piszkozata.');
    const all = await reviews(db, patientId);
    const max = Math.max(0, ...all.filter((r) => r.episodeId === episodeId).map((r) => r.version));
    if (p.expectedVersion !== max) throw conflict('Új lelet készült a szerkesztés közben.');
    const prior = validateSources(p, all, actor, old?.payload);
    await validateLinks(db, patientId, episodeId, p);
    const args = [c.id, patientId, episodeId, c.version + 1, JSON.stringify(p), actor];
    const result = await db.query(
      `INSERT INTO exam_drafts(id,patient_id,episode_id,version,payload,recorded_by)
    VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(id) DO UPDATE SET version=excluded.version,payload=excluded.payload,
    recorded_by=excluded.recorded_by,recorded_at=clock_timestamp()
    WHERE exam_drafts.patient_id=$2 AND exam_drafts.episode_id=$3 AND exam_drafts.version=$4-1 AND exam_drafts.final_review_id IS NULL
    RETURNING id,version,recorded_at AS "recordedAt"`,
      args,
    );
    if (!result.rowCount) throw conflict('A piszkozat már lezárult.');
    await db.query(
      'INSERT INTO exam_draft_versions(draft_id,version,request_key,payload,recorded_by) VALUES($1,$2,$3,$4,$5)',
      [c.id, c.version + 1, c.requestKey, JSON.stringify(c.payload), actor],
    );
    const ack = result.rows[0];
    ack.issues = issues(g, prior);
    ack.changes = Object.keys({ ...old?.payload?.guide?.fields, ...g.fields }).filter(
      (k) => old?.payload?.guide?.fields?.[k] !== g.fields[k],
    );
    for (const k of [
      'teeth',
      'rows',
      'smoking',
      'plan',
      'steps',
      'interventions',
      'reason',
      'copies',
    ] as const) {
      if (canonical(g[k]) !== canonical(old?.payload?.guide?.[k])) ack.changes.push(k);
    }
    if (c.action === 'final') {
      const missing = issues(g, prior);
      if (missing.length) throw invalid(missing.map((x) => x.label).join(' · '));
      const reason = g.reason || ep.reason;
      if (!reason) throw invalid('Válaszd ki a kezelés indokát.');
      if (
        !g.tumourId &&
        (g.reason === REASON_VALUES[2] ||
          g.fields.site || g.fields.tumourSide || g.fields.histology || g.fields.diagnosed ||
          g.fields.irradiation || g.fields.newRadiation || g.fields.chemo ||
          g.fields.operation || g.fields.newOperation || g.fields.relapse ||
          g.rows.tnm?.length || g.rows.relapses?.length || g.rows.radiation?.length ||
          g.rows.medication?.length || g.rows.surgeries?.some((r) => r.category === 'oncology'))
      )
        g.tumourId = randomUUID();
      for (const r of g.rows.tnm ?? []) r.components = JSON.stringify(effectiveTNM(r));
      const parsed = reviewCommandSchema.safeParse({
        requestKey: c.requestKey,
        expectedVersion: max,
        expectedReason: ep.reason,
        effectiveOn: p.day,
        source: p.source,
        note: p.note,
        sourceReviewId: g.baselineReviewId,
        reviewed: true,
        content: asContent(p, prior, reason),
      });
      if (!parsed.success) throw invalid(parsed.error.issues.map((i) => i.message).join(' · '));
      const { review } = await writeReview(db, patientId, episodeId, actor, parsed.data);
      const plan = await loadEpisodeTreatmentPlan(db, episodeId);
      if (!plan || plan.version !== p.planVersion)
        throw conflict('A terv közben változott. Ellenőrizd a friss változatot.');
      let planId = plan.clinicalPlan?.id ?? null;
      const text = narrative(g);
      const retrospective = all.some((r) => r.episodeId === episodeId && r.effectiveOn > p.day);
      if (retrospective || g.supersedesReviewId) {
        planId = g.supersedesReviewId
          ? ((
              await db.query('SELECT plan_id FROM clinical_review_links WHERE review_id=$1', [
                g.supersedesReviewId,
              ])
            ).rows[0]?.plan_id ?? null)
          : null;
      } else if (text && text !== plan.treatmentPlan?.trim()) {
        const command = clinicalCommandSchema.parse({
          action: 'plan',
          episodeId,
          requestKey: randomUUID(),
          occurredOn: p.day,
          source: 'Vezetett vizsgálat',
          expectedVersion: p.planVersion,
          approved: false,
          narratives: { treatmentPlan: text },
          baselineStateId: review.content.baselineStateId ?? undefined,
        });
        if (command.action === 'plan')
          planId = (await persistEpisodeTreatmentPlan(db, patientId, actor, command)).id;
      }
      if (!g.supersedesReviewId) {
        await db.query(
          'INSERT INTO clinical_visits(id,patient_id,episode_id,occurred_on,appointment_id,recorded_by) VALUES($1,$2,$3,$4,$5,$6)',
          [g.visitId, patientId, episodeId, p.day, g.appointmentId, actor],
        );
        await db.query(
          'INSERT INTO clinical_exams(id,patient_id,episode_id,visit_id,kind,current_review_id) VALUES($1,$2,$3,$4,$5,$6)',
          [g.examId, patientId, episodeId, g.visitId, g.kind, review.id],
        );
      } else
        await db.query('UPDATE clinical_exams SET current_review_id=$2,kind=$3 WHERE id=$1', [
          g.examId,
          review.id,
          g.kind,
        ]);
      await db.query(
        'INSERT INTO clinical_review_links(review_id,exam_id,supersedes_review_id,plan_id,evidence) VALUES($1,$2,$3,$4,$5)',
        [review.id, g.examId, g.supersedesReviewId, planId, JSON.stringify(g.evidence)],
      );
      for (const i of g.interventions)
        await db.query(
          'INSERT INTO clinical_interventions(review_id,id,prosthesis_id,procedure_name,result) VALUES($1,$2,$3,$4,$5)',
          [review.id, i.id, i.prosthesisId, i.procedure, i.result],
        );
      await db.query('UPDATE exam_drafts SET final_review_id=$2,payload=$3 WHERE id=$1', [
        c.id,
        review.id,
        JSON.stringify(p),
      ]);
      ack.reviewId = review.id;
    }
    await db.query('COMMIT');
    return ack;
  } catch (e) {
    await db.query('ROLLBACK');
    throw e;
  } finally {
    db.release();
  }
}
