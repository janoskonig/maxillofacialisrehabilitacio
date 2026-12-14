import type { PoolClient } from 'pg';
import { HttpError } from '@/lib/auth-server';
import { SQL_APPOINTMENT_ACTIVE_STATUS_FRAGMENT } from '@/lib/active-appointment';
import { nextAttemptNumber } from '@/lib/appointment-attempts';
import { insertWorkPhaseAudit } from '@/lib/work-phase-audit';

type Phase = {
  id: string;
  status: 'pending' | 'scheduled';
  work_phase_code: string;
  pathway_order_index: number;
  merged_into_episode_work_phase_id: string | null;
  appointment_id: string | null;
};

/** One visit owns one appointment. Only its primary phase carries the reverse
 * link. Do not silently adopt a different booking or merge unrelated phases. */
export async function lockRetrospectiveVisit(
  db: PoolClient, episodeId: string, visitId: string, workPhaseId: string, existingId: string | null,
  patientId: string, failed: boolean,
) {
  const { rows: [visit] } = await db.query(
    'SELECT appointment_id FROM episode_visits WHERE id=$1 AND episode_id=$2 FOR UPDATE',
    [visitId, episodeId],
  );
  if (!visit) throw new HttpError(409, 'Az alkalom már nem tartozik ehhez a kezeléshez.');

  const { rows: members } = await db.query<Phase>(
    `SELECT id, status, work_phase_code, pathway_order_index, merged_into_episode_work_phase_id, appointment_id
       FROM episode_work_phases
      WHERE visit_id=$1 AND episode_id=$2 AND status IN ('pending','scheduled')
      ORDER BY COALESCE(seq,pathway_order_index), pathway_order_index, id FOR UPDATE`,
    [visitId, episodeId],
  );
  const primary = members[0];
  if (!primary || primary.id !== workPhaseId || primary.merged_into_episode_work_phase_id ||
      members.slice(1).some(p => p.merged_into_episode_work_phase_id !== primary.id)) {
    throw new HttpError(409, 'A lépés lezárult vagy az alkalom összetétele megváltozott. Frissítsd a kezelési tervet.');
  }

  // Check both directions. An older appointment can be linked by code and
  // sequence alone. A same-name sibling with a different phase ID is unrelated.
  const linked = [visit.appointment_id, ...members.map(p => p.appointment_id)].filter(Boolean);
  const conflict = await db.query(
    `SELECT a.id, a.patient_id, a.episode_id, a.work_phase_id, a.appointment_status, a.approval_status,
            COALESCE(s.start_time,a.start_time)>now() AS future
       FROM appointments a LEFT JOIN available_time_slots s ON s.id=a.time_slot_id
      WHERE a.id IS DISTINCT FROM $1::uuid AND ` + SQL_APPOINTMENT_ACTIVE_STATUS_FRAGMENT + `
        AND (a.id=ANY($2::uuid[]) OR a.work_phase_id=ANY($3::uuid[])
             OR (a.episode_id=$4 AND a.work_phase_id IS NULL AND a.step_code=$5 AND a.step_seq=$6))
      LIMIT 2 FOR UPDATE OF a`,
    [existingId, linked, members.map(p => p.id), episodeId, primary.work_phase_code, primary.pathway_order_index],
  );
  // An earlier failed trial can be entered after its retry was booked, but only
  // when both sides agree on the very same future reservation. Don't re-link it.
  const [later] = conflict.rows;
  const keepBooking = failed && conflict.rows.length === 1 && later.future && !later.appointment_status &&
    (!later.approval_status || later.approval_status === 'approved') && later.patient_id === patientId &&
    later.episode_id === episodeId && later.work_phase_id === primary.id && primary.status === 'scheduled' &&
    primary.appointment_id === later.id && visit.appointment_id === later.id;
  if (conflict.rows.length && !keepBooking) {
    throw new HttpError(409, 'Ehhez az alkalomhoz már tartozik időpont. A meglévő időpontot válaszd ki.');
  }
  if (existingId) {
    const otherOwner = await db.query(
      `SELECT 1 FROM episode_visits WHERE appointment_id=$1 AND id<>$2
       UNION ALL SELECT 1 FROM episode_work_phases WHERE appointment_id=$1 AND id<>$3 LIMIT 1`,
      [existingId, visitId, primary.id],
    );
    if (otherOwner.rows.length) throw new HttpError(409, 'Az időpont egy másik alkalomhoz vagy munkafázishoz tartozik.');
  }
  const attempt = await nextAttemptNumber(db, episodeId, primary.work_phase_code, primary.id);
  return { episodeId, visitId, primary, members, attempt, keepBooking, currentAppointmentId: visit.appointment_id };
}

export async function saveRetrospectiveVisit(
  db: PoolClient, visit: Awaited<ReturnType<typeof lockRetrospectiveVisit>>,
  appointmentId: string, occurredAt: Date, changedBy: string,
  outcome: { status: 'completed' | 'unsuccessful' | null; reason?: string | null; linkOnly?: boolean },
) {
  const { episodeId, visitId, members, primary, keepBooking } = visit;
  const failed = outcome.status === 'unsuccessful';
  const completed = outcome.status === 'completed';
  const audit = [
    outcome.linkOnly ? 'Korábbi időpont kapcsolása' : 'Korábbi alkalom rögzítése',
    appointmentId,
    completed ? 'Sikeres' : failed ? 'Sikertelen próba' : 'Eredmény még nincs rögzítve',
    failed && (outcome.reason?.trim() || 'Korábbi indok nincs rögzítve'),
    keepBooking && 'Az újabb foglalás megmaradt',
  ].filter(Boolean).join(' · ');
  if (keepBooking) {
    await insertWorkPhaseAudit(db, {
      episodeWorkPhaseId: primary.id, episodeId, oldStatus: primary.status, newStatus: primary.status, changedBy,
      reason: audit,
    });
    return;
  }
  const appointmentLink = failed ? null : appointmentId;
  await db.query('UPDATE episode_visits SET appointment_id=$1 WHERE id=$2', [appointmentLink, visitId]);
  for (const phase of members) {
    // Only the primary owns a booking. Merged members stay pending until
    // an outcome has actually been documented.
    const status = completed ? 'completed' : !failed && phase.id === primary.id ? 'scheduled' : 'pending';
    await db.query(
      `UPDATE episode_work_phases SET status=$1, completed_at=$2, appointment_id=$3 WHERE id=$4`,
      [status, completed ? occurredAt : null, phase.id === primary.id ? appointmentLink : null, phase.id],
    );
    await insertWorkPhaseAudit(db, {
      episodeWorkPhaseId: phase.id, episodeId, oldStatus: phase.status, newStatus: status, changedBy,
      reason: audit,
    });
  }

  if (!failed) {
    await db.query(
      `UPDATE slot_intents SET state='expired', updated_at=now()
        WHERE episode_id=$1 AND state='open' AND work_phase_id=ANY($2::uuid[])`,
      [episodeId, members.map(p => p.id)],
    );
  }
  // Internal scheduling outbox only. No bookings, email or patient push.
  await db.query(
    `INSERT INTO scheduling_events (entity_type, entity_id, event_type)
     VALUES ('appointment',$1,$3), ('episode',$2,'REPROJECT_INTENTS')`,
    [appointmentId, episodeId, outcome.linkOnly ? 'work_phase_linked' : 'status_changed'],
  );
}
