import type { Pool, PoolClient } from 'pg';
import type { PatientInteraction } from '@/lib/types/patient-interaction';

type Db = Pool | PoolClient;
type Key = { patientId: string; key: string };

/** SQL owns routing and deduplication so transaction and cron writers behave alike. */
export async function publishPatientInteraction(db: Db, input: Key & {
  doctorId?: string | null;
  interaction: PatientInteraction;
  byPatient?: boolean;
  createdAt?: Date;
}): Promise<string | null> {
  const { rows } = await db.query(
    'SELECT publish_patient_interaction($1,$2,$3,$4,$5,COALESCE($6,clock_timestamp())) AS id',
    [input.patientId, input.key, input.doctorId ?? null, JSON.stringify(input.interaction),
      input.byPatient ?? false, input.createdAt ?? null],
  );
  return rows[0]?.id ?? null;
}

export async function closePatientInteraction(db: Db, input: Key & {
  status: 'completed' | 'closed';
  byPatient?: boolean;
}): Promise<void> {
  await db.query(
    `WITH closed AS (
       UPDATE messages SET interaction=interaction || jsonb_build_object('status',$3::text,'decidedAt',clock_timestamp()),
              read_at=COALESCE(read_at,now()),delivery_status='read'
        WHERE patient_id=$1 AND interaction_key=$2 AND interaction->>'status'='pending'
        RETURNING id, sender_id, interaction
     )
     SELECT publish_patient_interaction($1,'done:'||id,sender_id,
       jsonb_build_object('kind','activity','title', (interaction->>'title') || ' · Teljesítve'),true)
     FROM closed WHERE $4::boolean AND $3='completed'`,
    [input.patientId, input.key, input.status, input.byPatient ?? false],
  );
}

/** Delivery and read status never authorize actions. Only return a patient
 * action if its original source is still current for this exact patient. */
export function interactionForViewer(source: PatientInteraction, context: {
  canAct: boolean;
  activeOffer?: boolean;
  ohipDone?: boolean;
  pendingOhip?: { episodeId: string | null; timepoint: string } | null;
}): PatientInteraction {
  const card = { ...source };
  if (card.kind === 'offer' && card.status === 'pending') {
    if (!card.startTime || Date.parse(card.startTime) <= Date.now()) card.status = 'expired';
    else if (!context.activeOffer) card.status = 'withdrawn';
  }
  if (card.kind === 'ohip' && card.status === 'pending') {
    const active = context.pendingOhip;
    if (context.ohipDone) card.status = 'completed';
    else if (!active || active.episodeId !== (card.episodeId ?? null) || active.timepoint !== card.timepoint ||
        (card.expiresAt && Date.parse(card.expiresAt) <= Date.now())) card.status = 'closed';
  }
  if (!context.canAct || (card.status && card.status !== 'pending') ||
      (card.href && !/^\/patient-portal\/[a-z0-9-]+(?:\?[^\\]*)?$/.test(card.href))) {
    delete card.action;
    delete card.actionLabel;
    delete card.href;
  }
  return card;
}
