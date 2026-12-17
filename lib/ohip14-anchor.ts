import { createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { HttpError, type AuthPayload } from './auth-server';
import { clinicDateKey } from './datetime';
import { withOhipEpisode, type CurrentEpisodeAndStage } from './ohip14-stage';

type Db = Pool | PoolClient;
type Device = {
  id: string;
  label: string;
  jaw: string;
  role: string;
  deliveredOn: string | null;
  eventId: string | null;
};
type AnchorStatus = 'confirmed' | 'legacy' | 'ready' | 'partial' | 'historical' | 'waiting' | 'repair';
export interface AnchorView {
  status: AnchorStatus;
  deliveryDate: string | null;
  suggestedDate: string | null;
  confirmedAt?: string;
  overrideReason?: string | null;
  devices: Device[];
  revision?: string;
}

export function canConfirmOhip(auth: AuthPayload) {
  return !auth.restrictedView && auth.role !== 'technikus';
}

/** Until confirmation, include constructions added since the last plan.
 * The confirmed snapshot stays fixed even if the episode later changes. */
async function anchorProposal(db: Db, patientId: string, ctx: CurrentEpisodeAndStage) {
  const params = [patientId, ctx.episodeId];
  const plan = (
    await db.query<{
      id: string;
      devices: Array<{ id: string; role: string; episode_id?: string; origin?: string }>;
    }>(
      `SELECT id, content->'devices' AS devices FROM prosthesis_plan_versions
      WHERE patient_id=$1 AND episode_id=$2 AND jsonb_typeof(content->'devices')='array'
      ORDER BY version DESC LIMIT 1`,
      params,
    )
  ).rows[0];
  const { rows } = await db.query<Device>(
    `SELECT p.id, p.label, p.jaw, p.role, d.id AS "eventId",
            COALESCE(d.occurred_on, p.delivery_date)::text AS "deliveredOn"
       FROM prosthesis_episode_links l
       JOIN prostheses p ON p.id=l.prosthesis_id AND p.episode_id=l.episode_id
       LEFT JOIN LATERAL (
          SELECT id, occurred_on FROM prosthesis_active_events
           WHERE patient_id=p.patient_id AND episode_id=l.episode_id
             AND prosthesis_id=p.id AND kind='delivered'
           ORDER BY recorded_at DESC, id LIMIT 1
       ) d ON true
      WHERE p.patient_id=$1 AND l.episode_id=$2 AND l.purpose='construction' AND p.origin='local'
      ORDER BY p.id`,
    params,
  );
  // Keep unresolved plan entries pending. Older appliances under repair
  // belong to a different construction episode and cannot start this clock.
  const definitive = new Map<string, Device>();
  for (const p of plan?.devices ?? []) {
    if (p.role !== 'definitive' || (p.episode_id && p.episode_id !== ctx.episodeId)) continue;
    if (p.origin && p.origin !== 'local') continue;
    definitive.set(p.id, {
      id: p.id,
      label: 'Nem azonosítható tervtétel',
      jaw: '',
      role: 'unknown',
      eventId: null,
      deliveredOn: null,
    });
  }
  for (const d of rows) {
    if (d.role === 'definitive') definitive.set(d.id, d);
  }
  const devices = Array.from(definitive.values());
  const delivered = devices.flatMap((d) => (d.deliveredOn ? [d.deliveredOn] : [])).sort();
  const complete = delivered.length > 0 && delivered.length === devices.length;
  const historical =
    rows.length === 0 &&
    !plan &&
    (ctx.completed.some((tp) => tp !== 'T0') ||
      (
        await db.query(
          `SELECT 1 FROM stage_events WHERE patient_id=$1 AND episode_id=$2
                         AND stage_code IN ('STAGE_6','STAGE_7') LIMIT 1`,
          params,
        )
      ).rows.length > 0);
  const status: AnchorStatus = ctx.isRepair
    ? 'repair'
    : complete
      ? 'ready'
      : delivered.length
        ? 'partial'
        : historical
          ? 'historical'
          : 'waiting';
  const suggestedDate = complete ? delivered[delivered.length - 1] : null;
  const snapshot = { planId: plan?.id ?? null, devices, status, suggestedDate };
  const revision = createHash('sha256')
    .update(JSON.stringify([patientId, ctx.episodeId, snapshot]))
    .digest('hex');
  return { ...snapshot, revision, deliveryDate: null };
}

export async function getOhipAnchor(
  db: Db,
  patientId: string,
  ctx: CurrentEpisodeAndStage,
): Promise<AnchorView | null> {
  if (!ctx.episodeId) return null;
  const existing = (
    await db.query(
      `SELECT a.delivery_date::text AS "deliveryDate", a.suggested_date::text AS "suggestedDate",
            a.confirmed_at AS "confirmedAt", a.origin, a.override_reason AS "overrideReason",
            a.source_snapshot->'devices' AS devices
       FROM ohip14_episode_anchors a JOIN patient_episodes e ON e.id=a.episode_id
      WHERE e.patient_id=$1 AND a.episode_id=$2`,
      [patientId, ctx.episodeId],
    )
  ).rows[0];
  if (existing)
    return {
      ...existing,
      status: existing.origin === 'legacy' ? 'legacy' : 'confirmed',
      devices: existing.devices ?? [],
    };
  return anchorProposal(db, patientId, ctx);
}

export async function confirmOhipAnchor(
  pool: Pool,
  patientId: string,
  auth: AuthPayload,
  input: { episodeId: string; deliveryDate: string; revision: string; overrideReason?: string },
) {
  if (!canConfirmOhip(auth)) throw new HttpError(403, 'Orvosi megerősítés szükséges.');
  const date = input?.deliveryDate;
  if (
    typeof date !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    !Number.isFinite(Date.parse(date)) ||
    new Date(date).toISOString().slice(0, 10) !== date ||
    date > clinicDateKey(new Date())
  ) {
    throw new HttpError(400, 'Adja meg a már megtörtént átadás érvényes dátumát.');
  }
  return withOhipEpisode(pool, patientId, input.episodeId, async (db, ctx) => {
    if (ctx.deceased || ctx.isRepair) throw new HttpError(409, 'Itt nem indítható OHIP-utánkövetés.');
    if (ctx.deliveryDate) throw new HttpError(409, 'Az utánkövetés kezdőnapja már rögzítve van.');
    const proposal = await anchorProposal(db, patientId, ctx);
    if (!['ready', 'partial', 'historical'].includes(proposal.status)) {
      throw new HttpError(409, 'Még nincs átadott végleges fogpótlás.');
    }
    const { revision, ...snapshot } = proposal;
    if (revision !== input.revision)
      throw new HttpError(409, 'Az átadások vagy a terv megváltozott. Ellenőrizze újra a dátumot.');
    const reason = typeof input.overrideReason === 'string' ? input.overrideReason.trim() : '';
    if (date !== proposal.suggestedDate && !reason)
      throw new HttpError(400, 'Az eltérő vagy kézi dátumhoz indoklás szükséges.');
    await db.query(
      `INSERT INTO ohip14_episode_anchors(episode_id, delivery_date, suggested_date, override_reason, source_snapshot, confirmed_by)
       VALUES ($1,$2,$3,$4,$5::jsonb,$6)`,
      [ctx.episodeId, date, proposal.suggestedDate, reason || null, JSON.stringify(snapshot), auth.userId],
    );
    return { episodeId: ctx.episodeId, deliveryDate: date };
  });
}
