import type { PoolClient } from 'pg';
import type { Guide } from './guide';
import type { Packet } from './guide-data';
import { budapestToday } from '@/lib/aftercare/model';

// Plan fields from a browser are never authoritative. Keep any unfinished
// pre-Flow work from the stored draft separate from the documented plan.
export function prepareExamPacket(input: Packet, stored?: Packet, original?: Guide): Packet {
  const guide = {
    ...input.guide,
    plan: original?.plan ?? '',
    steps: original?.steps ?? [],
    planAccepted: original?.planAccepted ?? false,
    copies: { ...input.guide.copies },
  };
  delete guide.copies.plan;
  delete guide.legacyPlanDraft;
  const previous = stored?.guide;
  const archive = previous?.legacyPlanDraft ?? original?.legacyPlanDraft;
  if (archive) guide.legacyPlanDraft = archive;
  else if (stored?.planVersion != null && previous && (previous.plan || previous.steps.length || previous.copies.plan)) {
    guide.legacyPlanDraft = {
      plan: previous.plan,
      steps: previous.steps,
      planAccepted: previous.planAccepted,
      planVersion: stored.planVersion,
      copy: previous.copies.plan,
    };
  }
  const packet = { ...input, guide };
  delete packet.planVersion;
  return packet;
}

// Called inside the patient and episode locks, after validating any correction.
// Never attach a later version to a backdated exam. The undated legacy mirror
// is only usable today and only when the episode has no versioned plan at all.
export async function snapshotExamPlan(
  db: Pick<PoolClient, 'query'>,
  patientId: string,
  episodeId: string,
  packet: Packet,
  original?: Guide,
): Promise<string | null> {
  const g = packet.guide;
  if (g.supersedesReviewId) {
    if (original?.copies.plan) g.copies.plan = original.copies.plan;
    const link = await db.query('SELECT plan_id FROM clinical_review_links WHERE review_id=$1', [
      g.supersedesReviewId,
    ]);
    return link.rows[0]?.plan_id ?? null;
  }
  const result = await db.query(
    `SELECT v.id,
       CASE WHEN v.id IS NOT NULL THEN v.content->'narratives'->>'treatmentPlan'
            WHEN $4 AND NOT EXISTS (SELECT 1 FROM prosthesis_plan_versions WHERE episode_id=pe.id)
            THEN pe.treatment_plan END AS narrative
     FROM patient_episodes pe
     LEFT JOIN LATERAL (
       SELECT pv.id,pv.content FROM prosthesis_plan_versions pv
       JOIN prosthesis_active_events e ON e.id=pv.event_id
       WHERE pv.episode_id=pe.id AND pv.patient_id=pe.patient_id AND e.occurred_on<=$3
       ORDER BY pv.version DESC LIMIT 1
     ) v ON true
     WHERE pe.id=$1 AND pe.patient_id=$2`,
    [episodeId, patientId, packet.day, packet.day === budapestToday()],
  );
  const plan = result.rows[0];
  g.plan = plan?.narrative ?? '';
  return plan?.id ?? null;
}
