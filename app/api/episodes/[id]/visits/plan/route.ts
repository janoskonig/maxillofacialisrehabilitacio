import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { roleHandler } from '@/lib/api/route-handler';
import { HttpError } from '@/lib/auth-server';
import { getDbPool } from '@/lib/db';
import { createEpisodeVisit, deleteEpisodeVisitsIfEmpty, listEpisodeVisits } from '@/lib/episode-visits';
import { getFullWorkPhaseQuery } from '@/lib/episode-work-phase-select';
import { emitSchedulingEvent } from '@/lib/scheduling-events';
import { projectRemainingSteps } from '@/lib/slot-intent-projector';
import { visitPlanRevision } from '@/lib/treatment-flow/visit-version';
import { renumberPhasesByVisitOrder } from '@/lib/visit-appointment-sync';
import { insertWorkPhaseAudit } from '@/lib/work-phase-audit';
import { insertWorkPhaseTombstones, releaseWorkPhasesForDelete } from '@/lib/work-phase-delete';

const id = z.string().uuid();
const name = z.string().trim().min(1).max(200);
const gap = z.number().int().min(0).max(3650);
const minutes = z.number().int().min(1).max(1440);
const command = z.object({
  patientId: id,
  revision: z.string().regex(/^[0-9a-f]{64}$/),
  rows: z.array(z.union([
    z.object({ id, name: name.optional(), gap: gap.optional(), minutes: minutes.optional() }).strict(),
    z.object({ id: z.null(), name, gap, minutes, pool: z.enum(['work', 'consult', 'control']) }).strict(),
  ])).max(250),
  remove: z.array(id).max(250),
}).strict();

type Command = z.infer<typeof command>;
type Phase = {
  id: string;
  workPhaseCode: string;
  status: string;
  appointmentId: string | null;
  visitId: string | null;
  mergedIntoWorkPhaseId: string | null;
  pathwayOrderIndex: number;
  seq: number | null;
};

// A plan edit must never edit an appointment. Protect every member of a
// booked/completed visit and retain hidden rows that were not in the editor.
async function savePlan(db: PoolClient, episodeId: string, input: Command, changedBy: string) {
  const subject = await db.query(
    `SELECT e.status, p.halal_datum
     FROM patient_episodes e JOIN patients p ON p.id = e.patient_id
     WHERE e.id = $1 AND p.id = $2 FOR UPDATE OF e FOR SHARE OF p`,
    [episodeId, input.patientId]
  );
  if (!subject.rows[0]) throw new HttpError(404, 'A kezelés nem található ennél a betegnél.');
  if (subject.rows[0].status !== 'open' || subject.rows[0].halal_datum != null) {
    throw new HttpError(409, 'Csak aktív kezelés alkalmai módosíthatók.');
  }
  await db.query('SELECT id FROM episode_visits WHERE episode_id = $1 ORDER BY id FOR UPDATE', [episodeId]);
  await db.query('SELECT id FROM episode_work_phases WHERE episode_id = $1 ORDER BY id FOR UPDATE', [episodeId]);
  const visits = await listEpisodeVisits(db, episodeId);
  const phases = (await getFullWorkPhaseQuery(db, episodeId)).rows as Phase[];
  if (input.revision !== visitPlanRevision(episodeId, visits, phases)) {
    throw new HttpError(409, 'A terv időközben megváltozott. Zárd be a szerkesztőt, majd töltsd újra a tervet.', 'STALE_PLAN');
  }
  const byId = new Map(visits.map(v => [v.id, v]));
  const members = (visitId: string) => phases.filter(p => p.visitId === visitId);
  const locked = (visitId: string) => !!byId.get(visitId)?.appointmentId ||
    members(visitId).some(p => p.status !== 'pending' || p.appointmentId);
  const existing = input.rows.flatMap(row => row.id ? [row.id] : []);
  const keys = [...existing, ...input.remove];
  if (new Set(keys).size !== keys.length || keys.some(key => !byId.has(key))) {
    throw new HttpError(409, 'Érvénytelen vagy ismételt alkalom.');
  }
  const deleted = new Set(input.remove);
  const original = visits.filter(v => !deleted.has(v.id)).map(v => v.id);
  const selected = new Set(existing);
  // Preserve any skipped or empty visits omitted by the display. They are
  // never inferred to be deleted simply because a client did not send them.
  let index = 0;
  const order = original.map(key => selected.has(key) ? input.rows[index++].id : key);
  order.push(...input.rows.slice(index).map(row => row.id));
  const barrier = new Map<string, number>();
  let block = 0;
  for (const key of original) {
    barrier.set(key, block);
    if (locked(key)) block++;
  }
  block = 0;
  for (const key of order) {
    if (key && barrier.get(key) !== block) throw new HttpError(409, 'Rögzített alkalom nem rendezhető át.');
    if (key && locked(key)) block++;
  }
  for (const row of input.rows) {
    if (row.id && locked(row.id) && (row.name != null || row.gap != null || row.minutes != null)) {
      throw new HttpError(409, 'Rögzített alkalom nem módosítható.');
    }
  }

  const audit = { episodeId, changedBy, oldStatus: null, newStatus: null };
  for (const key of input.remove) {
    const group = members(key);
    if (locked(key) || group.length > 1 || group[0]?.mergedIntoWorkPhaseId ||
        phases.some(p => group[0] && p.mergedIntoWorkPhaseId === group[0].id)) {
      throw new HttpError(409, 'Foglalt, lezárt vagy összevont alkalom nem törölhető a tervből.');
    }
    const phase = group[0];
    if (phase) {
      // The legacy delete helper also catches appointments associated by code.
      // Abort the entire transaction if it finds even one such booking.
      const released = await releaseWorkPhasesForDelete(db, episodeId, [phase]);
      if (released.cancelledAppointments) throw new HttpError(409, 'Az alkalomhoz foglalás tartozik. Előbb ellenőrizd az időpontokat.');
      await insertWorkPhaseAudit(db, { ...audit, episodeWorkPhaseId: phase.id, changeType: 'delete',
        oldStatus: phase.status, newStatus: 'deleted', reason: 'Alkalom törlése a kezelési tervből' });
      await insertWorkPhaseTombstones(db, episodeId, [phase.id], changedBy);
      await db.query('DELETE FROM episode_work_phases WHERE episode_id = $1 AND id = $2', [episodeId, phase.id]);
    }
    if (await deleteEpisodeVisitsIfEmpty(db, [key]) !== 1) throw new HttpError(409, 'Az alkalom időközben megváltozott.');
  }

  let nextIndex = phases.reduce((n, p) => Math.max(n, p.pathwayOrderIndex + 1), 0);
  let nextSeq = phases.reduce((n, p) => Math.max(n, (p.seq ?? p.pathwayOrderIndex) + 1), 0);
  const added: string[] = [];
  for (const row of input.rows) {
    if (row.id === null) {
      const visit = await createEpisodeVisit(db, { episodeId, daysOffset: row.gap });
      added.push(visit.id);
      // A new appointment needs a bookable phase, including in an empty episode.
      const phaseId = randomUUID();
      await db.query(
        `INSERT INTO episode_work_phases (id, episode_id, work_phase_code, pathway_order_index,
          pool, duration_minutes, default_days_offset, seq, custom_label, visit_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [phaseId, episodeId, 'adhoc_' + phaseId.replace(/-/g, ''), nextIndex++, row.pool,
          row.minutes, row.gap, nextSeq++, row.name, visit.id]
      );
      await insertWorkPhaseAudit(db, { ...audit, episodeWorkPhaseId: phaseId, changeType: 'create',
        newStatus: 'pending', reason: 'Új tervezett alkalom' });
    } else if (row.name != null || row.gap != null || row.minutes != null) {
      await db.query(
        `UPDATE episode_visits SET label = COALESCE($3, label), days_offset = COALESCE($4, days_offset),
          planned_duration_minutes = COALESCE($5, planned_duration_minutes)
         WHERE episode_id = $1 AND id = $2`,
        [episodeId, row.id, row.name, row.gap, row.minutes]
      );
      const group = members(row.id);
      if (group.length === 1 && !group[0].mergedIntoWorkPhaseId && group[0].workPhaseCode.startsWith('adhoc_')) {
        await db.query(
          `UPDATE episode_work_phases SET custom_label = COALESCE($3, custom_label),
            duration_minutes = COALESCE($4, duration_minutes) WHERE episode_id = $1 AND id = $2`,
          [episodeId, group[0].id, row.name, row.minutes]
        );
      }
      await insertWorkPhaseAudit(db, { ...audit, episodeWorkPhaseId: group[0]?.id ?? null,
        changeType: 'visit_change', reason: 'Tervezett alkalom módosítva · ' + row.id });
    }
  }
  if (deleted.size || added.length || order.some((key, i) => original[i] !== key)) {
    let n = 0;
    const ids = order.map(key => key ?? added[n++]);
    await db.query(
      `UPDATE episode_visits v SET seq = x.position - 1
       FROM unnest($2::uuid[]) WITH ORDINALITY AS x(id, position)
       WHERE v.episode_id = $1 AND v.id = x.id AND v.seq <> x.position - 1`,
      [episodeId, ids]
    );
    await renumberPhasesByVisitOrder(db, episodeId);
    await insertWorkPhaseAudit(db, { ...audit, episodeWorkPhaseId: null, changeType: 'visit_change',
      reason: 'Az alkalmak új sorrendje · ' + ids.length + ' alkalom' });
  }
}

export const PATCH = roleHandler(['admin', 'fogpótlástanász', 'beutalo_orvos'], async (req, { params, auth }) => {
  if (auth.restrictedView) throw new HttpError(403, 'Korlátozott nézetből nem módosítható a terv.');
  const parsed = command.safeParse(await req.json().catch(() => null));
  if (!id.safeParse(params.id).success || !parsed.success) throw new HttpError(400, 'A terv adatai érvénytelenek.');
  const db = await getDbPool().connect();
  try {
    await db.query('BEGIN');
    await savePlan(db, params.id, parsed.data, auth.email || auth.userId);
    await db.query('COMMIT');
  } catch (error) {
    await db.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    db.release();
  }
  await Promise.allSettled([projectRemainingSteps(params.id), emitSchedulingEvent('episode', params.id, 'visit_plan_saved')]);
  return NextResponse.json({ saved: true });
});
