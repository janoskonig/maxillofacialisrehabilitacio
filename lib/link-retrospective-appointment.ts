import { z } from 'zod';
import { HttpError } from '@/lib/auth-server';
import { getDbPool } from '@/lib/db';
import { translateUniqueViolation } from '@/lib/appointment-constraint-errors';
import { lockRetrospectiveVisit, saveRetrospectiveVisit } from '@/lib/retrospective-visit';

export const retrospectiveLinkSchema = z.object({
  existingAppointmentId: z.string().uuid(),
  expectedVersion: z.string().min(1).max(40),
  episodeId: z.string().uuid(),
  visitId: z.string().uuid(),
  workPhaseId: z.string().uuid(),
}).strict();

/** Shared by the selector and the transaction. Aliases: appointment a, slot s,
 * immutable historical record r. The calendar can create a visit with no
 * phases as a placeholder. That is the only transferable visit reservation. */
export const UNASSIGNED_APPOINTMENT_SQL = `(
  COALESCE(s.start_time,a.start_time) <= now()
  AND (a.approval_status IS NULL OR a.approval_status='approved')
  AND (a.appointment_status IN ('completed','unsuccessful')
       OR (a.appointment_status IS NULL AND r.appointment_id IS NULL))
  AND a.work_phase_id IS NULL AND a.step_code IS NULL AND a.step_seq IS NULL
  AND a.plan_item_id IS NULL AND a.slot_intent_id IS NULL
  AND (r.appointment_id IS NULL OR (
    r.patient_id=a.patient_id
    AND (r.command->>'episodeId' IS NULL OR r.command->>'episodeId'=a.episode_id::text)
    AND r.command->>'workPhaseId' IS NULL AND r.command->>'visitId' IS NULL
  ))
  AND NOT EXISTS (SELECT 1 FROM episode_work_phases owner WHERE owner.appointment_id=a.id)
  AND NOT EXISTS (
    SELECT 1 FROM episode_visits v WHERE v.appointment_id=a.id
      AND (v.episode_id IS DISTINCT FROM a.episode_id
           OR EXISTS (SELECT 1 FROM episode_work_phases p WHERE p.visit_id=v.id))
  )
  AND NOT EXISTS (SELECT 1 FROM episode_visits v WHERE v.appointment_id=a.id OFFSET 1)
) IS TRUE`;

/** Associate an already existing appointment, without re-recording attendance,
 * changing the chart or generating a second appointment or outcome. */
export async function linkRetrospectiveAppointment(
  patientId: string, actor: { userId: string; email: string }, input: z.infer<typeof retrospectiveLinkSchema>,
) {
  const { existingAppointmentId: appointmentId, episodeId, visitId, workPhaseId } = input;
  const db = await getDbPool().connect();
  try {
    await db.query('BEGIN');
    const { rows: [patient] } = await db.query(
      'SELECT halal_datum::text AS death FROM patients WHERE id=$1 FOR UPDATE', [patientId],
    );
    if (!patient) throw new HttpError(404, 'Beteg nem található.');
    const { rows: [episode] } = await db.query(
      'SELECT status FROM patient_episodes WHERE id=$1 AND patient_id=$2 FOR UPDATE', [episodeId, patientId],
    );
    if (!episode) throw new HttpError(404, 'A kezelés nem található ennél a betegnél.');
    if (episode.status !== 'open') throw new HttpError(409, 'Ez a kezelés már nem aktív.');

    const { rows: [a] } = await db.query(
      `SELECT a.xmin::text || ':' || s.xmin::text AS version,
              a.episode_id, a.work_phase_id, a.appointment_status, a.attempt_failed_reason,
              (COALESCE(s.start_time,a.start_time)<=now()
                AND (a.approval_status IS NULL OR a.approval_status='approved')) AS eligible,
              COALESCE(s.start_time,a.start_time) AS start_time,
              (COALESCE(s.start_time,a.start_time) AT TIME ZONE 'Europe/Budapest')::date::text AS day,
              ${UNASSIGNED_APPOINTMENT_SQL} AS unassigned
         FROM appointments a JOIN available_time_slots s ON s.id=a.time_slot_id
         LEFT JOIN retrospective_appointment_records r ON r.appointment_id=a.id
        WHERE a.id=$1 AND a.patient_id=$2 FOR UPDATE OF a,s`, [appointmentId, patientId],
    );
    if (!a) throw new HttpError(404, 'A beteg időpontja nem található.');
    if (!a.eligible) throw new HttpError(409, 'Csak érvényes, múltbeli időpont kapcsolható.');
    if (a.episode_id && a.episode_id !== episodeId) throw new HttpError(409, 'Az időpont másik kezeléshez tartozik.');
    if (patient.death && a.day > patient.death) throw new HttpError(409, 'Az ellátás nem lehet a halálozás után.');

    // A replay of this exact relation is a read, not a second plan mutation.
    // Failed trials are retained on the appointment only, so the visit may
    // already contain the new booking.
    if (a.work_phase_id === workPhaseId && a.episode_id === episodeId &&
        input.expectedVersion.split(':')[1] === a.version.split(':')[1]) {
      const match = await db.query(
        `SELECT 1 FROM episode_work_phases p JOIN episode_visits v ON v.id=p.visit_id
          WHERE p.id=$1 AND v.id=$2 AND p.episode_id=$3 AND v.episode_id=$3
            AND ($4='unsuccessful' OR (p.appointment_id=$5 AND v.appointment_id=$5
              AND (($4='completed' AND p.status='completed') OR ($4 IS NULL AND p.status='scheduled'))))`,
        [workPhaseId, visitId, episodeId, a.appointment_status, appointmentId],
      );
      if (match.rows.length) {
        await db.query('COMMIT');
        return { appointmentId, reused: true };
      }
    }
    if (input.expectedVersion !== a.version) {
      throw new HttpError(409, 'Az időpont megváltozott. Ellenőrizd az adatokat kapcsolás előtt.', 'APPOINTMENT_CONFLICT');
    }
    if (!a.unassigned) throw new HttpError(409, 'Ez az időpont már másik lépéshez tartozik vagy nem kapcsolható.');

    // Lock the placeholder first, then recheck its contents in a fresh snapshot.
    // Keep the empty visit (including any manually set label or planned time).
    const sources = await db.query('SELECT id,episode_id FROM episode_visits WHERE appointment_id=$1 FOR UPDATE', [appointmentId]);
    const [source] = sources.rows;
    if (source) {
      const members = await db.query('SELECT 1 FROM episode_work_phases WHERE visit_id=$1 LIMIT 1', [source.id]);
      if (sources.rows.length !== 1 || source.episode_id !== episodeId || members.rows.length) {
        throw new HttpError(409, 'Az időpont másik alkalomhoz tartozik.');
      }
      await db.query('UPDATE episode_visits SET appointment_id=NULL WHERE id=$1 AND appointment_id=$2', [source.id, appointmentId]);
    }

    const visit = await lockRetrospectiveVisit(
      db, episodeId, visitId, workPhaseId, appointmentId, patientId, a.appointment_status === 'unsuccessful',
    );
    await db.query(
      `UPDATE appointments SET episode_id=$2,work_phase_id=$3,step_code=$4,step_seq=$5,
                              attempt_number=$6,visit_detached_at=NULL
        WHERE id=$1`,
      [appointmentId, episodeId, workPhaseId, visit.primary.work_phase_code, visit.primary.pathway_order_index, visit.attempt],
    );
    await saveRetrospectiveVisit(db, visit, appointmentId, new Date(a.start_time), actor.email, {
      status: a.appointment_status, reason: a.attempt_failed_reason, linkOnly: true,
    });
    await db.query('COMMIT');
    return { appointmentId, reused: false };
  } catch (error) {
    await db.query('ROLLBACK');
    const conflict = translateUniqueViolation(error);
    if (conflict) throw new HttpError(conflict.status, conflict.error, conflict.code);
    throw error;
  } finally {
    db.release();
  }
}
