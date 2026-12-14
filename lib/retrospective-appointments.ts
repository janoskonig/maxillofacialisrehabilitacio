import { z } from 'zod';
import { getDbPool } from '@/lib/db';
import { HttpError } from '@/lib/auth-server';
import { budapestToday } from '@/lib/aftercare/model';
import { canonical, clinicalDay } from '@/lib/prosthesis-lifecycle/model';
import { syncRecallTaskForAppointmentStatus } from '@/lib/recall-task-lifecycle';
import { translateUniqueViolation } from '@/lib/appointment-constraint-errors';
import { lockRetrospectiveVisit, saveRetrospectiveVisit } from '@/lib/retrospective-visit';
import { UNASSIGNED_APPOINTMENT_SQL } from '@/lib/link-retrospective-appointment';
export { linkRetrospectiveAppointment, retrospectiveLinkSchema } from '@/lib/link-retrospective-appointment';

const budapestDay = (date: Date) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Budapest' }).format(date);
export const retrospectiveAppointmentSchema = z.object({
  requestKey: z.string().uuid(), occurredOn: clinicalDay, occurredAt: z.string().datetime({ offset: true }).nullable().default(null),
  precision: z.enum(['day','exact']), source: z.string().trim().min(1).max(500),
  clinicianId: z.string().uuid(), episodeId: z.string().uuid().nullable().default(null),
  appointmentType: z.enum(['elso_konzultacio','munkafazis','kontroll','recall','egyeb']),
  clinicalMinutes: z.number().int().min(1).max(1440).nullable().default(null),
  appointmentStatus: z.enum(['completed','unsuccessful']).optional(),
  notes: z.string().trim().max(10000).default(''), existingAppointmentId: z.string().uuid().nullable().default(null),
  visitId: z.string().uuid().optional(), workPhaseId: z.string().uuid().optional(),
  expectedVersion: z.string().min(1).max(40).optional(), reason: z.string().trim().max(10000).optional(),
}).superRefine((c,ctx) => {
  const issue = (message: string) => ctx.addIssue({ code: 'custom', message });
  if ((c.precision === 'exact') !== !!c.occurredAt) issue('Jelölje, hogy a pontos idő ismert-e');
  if (c.occurredAt && (!Number.isFinite(Date.parse(c.occurredAt)) || budapestDay(new Date(c.occurredAt)) !== c.occurredOn)) issue('A nap és a pontos idő eltér');
  if (c.workPhaseId || c.visitId) {
    if (!c.workPhaseId || !c.visitId || !c.episodeId) issue('A kezelés, az alkalom és a lépés együtt szükséges.');
    if (!c.appointmentStatus) issue('Válassz eredményt.');
    if (c.appointmentStatus === 'completed' && !c.notes) issue('Írd le, mi történt az alkalmon.');
    if (c.existingAppointmentId && !c.expectedVersion) issue('Frissítsd az időpont adatait mentés előtt.');
  }
  if (c.appointmentStatus === 'unsuccessful' && (c.reason?.length ?? 0) < 5) issue('Adj meg legalább öt karakteres indokot a sikertelen próbához.');
}).transform(c => ({ ...c, appointmentStatus: c.appointmentStatus ?? 'completed' as const }));
export type RetrospectiveAppointmentInput = z.infer<typeof retrospectiveAppointmentSchema>;

export async function retrospectiveAppointmentOptions(patientId: string) {
  // Calendar edits can move the slot in place (migration 119). Its current
  // start is authoritative even when appointments.start_time still differs.
  const db = getDbPool();
  const patient = await db.query('SELECT id FROM patients WHERE id=$1', [patientId]);
  if (!patient.rows.length) throw new HttpError(404,'Beteg nem található');
  const [clinicians, episodes, appointments] = await Promise.all([
    db.query(`SELECT id,email,COALESCE(doktor_neve,email)||CASE WHEN active THEN '' ELSE ' (korábbi ellátó)' END AS name
                FROM users WHERE role IN ('admin','fogpótlástanász','beutalo_orvos') ORDER BY active DESC,doktor_neve,email`),
    db.query(`SELECT id,COALESCE(case_title,chief_complaint,reason) AS label,status FROM patient_episodes WHERE patient_id=$1 ORDER BY opened_at DESC`,[patientId]),
    db.query(`SELECT a.id, a.xmin::text AS "rowVersion", a.xmin::text || ':' || s.xmin::text AS "linkVersion",
                     (COALESCE(s.start_time,a.start_time) AT TIME ZONE 'Europe/Budapest')::date::text AS day,
                     COALESCE(s.start_time,a.start_time) AS "startTime", COALESCE(r.time_precision,'exact') AS "timePrecision",
                     a.appointment_status AS status, a.appointment_type AS "appointmentType", a.completion_notes AS "completionNotes",
                     a.attempt_failed_reason AS "unsuccessfulReason", a.attempt_number AS "attemptNumber",
                     a.episode_id AS "episodeId", COALESCE(a.work_phase_id,w.id) AS "workPhaseId",
                     COALESCE((SELECT v.id FROM episode_visits v WHERE v.appointment_id=a.id LIMIT 1), w.visit_id) AS "visitId",
                     d.id AS "clinicianId", COALESCE(a.dentist_email,d.email) AS "dentistEmail",
                     r.recorded_at AS "recordedAt", r.clinical_minutes AS "clinicalMinutes", r.source,
                     r.appointment_id IS NOT NULL AS documented,
                     ${UNASSIGNED_APPOINTMENT_SQL} AS unassigned
                FROM appointments a
                LEFT JOIN available_time_slots s ON s.id=a.time_slot_id
                LEFT JOIN users d ON (d.email=a.dentist_email OR (a.dentist_email IS NULL AND d.id=s.user_id))
                LEFT JOIN retrospective_appointment_records r ON r.appointment_id=a.id
                LEFT JOIN LATERAL (
                  SELECT id,visit_id FROM episode_work_phases
                   WHERE id=a.work_phase_id OR (a.work_phase_id IS NULL AND
                     (appointment_id=a.id OR (episode_id=a.episode_id AND work_phase_code=a.step_code
                       AND pathway_order_index=a.step_seq AND merged_into_episode_work_phase_id IS NULL)))
                   ORDER BY (id=a.work_phase_id) DESC NULLS LAST, (appointment_id=a.id) DESC NULLS LAST, id LIMIT 1
                ) w ON true
               WHERE a.patient_id=$1 AND COALESCE(s.start_time,a.start_time)<=now()
                 AND (a.approval_status IS NULL OR a.approval_status='approved')
               ORDER BY COALESCE(s.start_time,a.start_time) DESC, a.id`, [patientId]),
  ]);
  return { clinicians: clinicians.rows, episodes: episodes.rows, appointments: appointments.rows };
}

/** A past attendance is entered directly with its outcome. It consumes its
 * historical slot, never a current booking, and sends no notifications. */
export async function recordRetrospectiveAppointment(
  patientId: string, actor: { userId: string; email: string }, c: RetrospectiveAppointmentInput,
) {
  if (c.occurredOn > budapestToday() || (c.occurredAt && new Date(c.occurredAt).getTime() > Date.now())) {
    throw new HttpError(400,'Csak már megtörtént időpont rögzíthető');
  }
  const db = await getDbPool().connect();
  try {
    await db.query('BEGIN');
    const { rows: [patient] } = await db.query('SELECT id, halal_datum::text AS death FROM patients WHERE id=$1 FOR UPDATE', [patientId]);
    if (!patient) throw new HttpError(404,'Beteg nem található');
    if (patient.death && c.occurredOn > patient.death) throw new HttpError(409,'Az ellátás nem lehet a halálozás után');
    const { rows: [retry] } = await db.query('SELECT appointment_id,command FROM retrospective_appointment_records WHERE patient_id=$1 AND request_key=$2',[patientId,c.requestKey]);
    if (retry) {
      if (canonical(retry.command) !== canonical(c)) throw new HttpError(409,'Az ismétlési kulcs más tartalomhoz tartozik');
      await db.query('COMMIT');
      return { appointmentId: retry.appointment_id, reused: true };
    }

    const { rows: [clinician] } = await db.query(`SELECT id,email FROM users WHERE id=$1 AND role IN ('admin','fogpótlástanász','beutalo_orvos')`,[c.clinicianId]);
    if (!clinician) throw new HttpError(400,'Válasszon ellátó orvost');
    if (c.episodeId) {
      const { rows: [ep] } = await db.query('SELECT status FROM patient_episodes WHERE id=$1 AND patient_id=$2 FOR UPDATE',[c.episodeId,patientId]);
      if (!ep) throw new HttpError(400,'Az epizód másik beteghez tartozik');
      if (c.workPhaseId && ep.status !== 'open') throw new HttpError(409,'Ez a kezelés már nem aktív.');
    }
    const visit = c.episodeId && c.visitId && c.workPhaseId
      ? await lockRetrospectiveVisit(db,c.episodeId,c.visitId,c.workPhaseId,c.existingAppointmentId,patientId,c.appointmentStatus === 'unsuccessful')
      : null;
    const failure = c.appointmentStatus === 'unsuccessful' ? c.reason! : null;
    let appointmentId: string;
    let actualStart: Date;
    if (c.existingAppointmentId) {
      const { rows: [a] } = await db.query(
        `SELECT a.*, a.xmin::text AS version, COALESCE(s.start_time,a.start_time) AS actual_start,
                s.user_id AS slot_owner, r.appointment_id AS documented,
                ${UNASSIGNED_APPOINTMENT_SQL} AS unassigned
           FROM appointments a
           JOIN available_time_slots s ON s.id=a.time_slot_id
           LEFT JOIN retrospective_appointment_records r ON r.appointment_id=a.id
          WHERE a.id=$1 AND a.patient_id=$2 FOR UPDATE OF a,s`, [c.existingAppointmentId,patientId],
      );
      if (!a) throw new HttpError(404,'A beteg időpontja nem található');
      if (c.expectedVersion && c.expectedVersion !== a.version) throw new HttpError(409,'Az időpont megváltozott. Ellenőrizd az adatokat mentés előtt.','APPOINTMENT_CONFLICT');
      if (a.appointment_status || a.documented || (a.approval_status && a.approval_status !== 'approved')) {
        throw new HttpError(409,'Csak még nem dokumentált, érvényes időponthoz rögzíthetsz eredményt.');
      }
      if (!a.actual_start || new Date(a.actual_start).getTime() > Date.now()) throw new HttpError(409,'A meglévő időpont még nem történt meg.');
      actualStart = new Date(a.actual_start);
      if (budapestDay(actualStart) !== c.occurredOn) throw new HttpError(409,'A meglévő időpont napja eltér');
      if (c.occurredAt && actualStart.getTime() !== new Date(c.occurredAt).getTime()) throw new HttpError(409,'A meglévő időpont pontos ideje eltér');
      if (a.episode_id && c.episodeId && a.episode_id !== c.episodeId) throw new HttpError(409,'Az időpont másik epizódhoz tartozik');
      if (a.dentist_email ? a.dentist_email !== clinician.email : a.slot_owner && a.slot_owner !== c.clinicianId) throw new HttpError(409,'A meglévő időpont ellátó orvosa eltér');
      if (!visit) {
        // The general chart form has no phase context. It may only document
        // unassigned appointments; otherwise the plan would remain scheduled.
        const owner = await db.query(
          `SELECT 1 FROM episode_visits WHERE appointment_id=$1
           UNION ALL SELECT 1 FROM episode_work_phases WHERE appointment_id=$1
             OR (episode_id=$2 AND work_phase_code=$3 AND pathway_order_index=$4) LIMIT 1`,
          [a.id, a.episode_id, a.step_code, a.step_seq],
        );
        if (!a.unassigned || owner.rows.length) {
          throw new HttpError(409,'Ez az időpont kezelési lépéshez tartozik. Az eredményt a kezeléstervezőben rögzítsd.');
        }
      }
      if (visit && !a.unassigned) {
        // Direct documentation may resolve a real reservation on this phase.
        // It must not bypass the link endpoint's protections for other owners.
        const sameOwner = a.work_phase_id === visit.primary.id || visit.primary.appointment_id === a.id ||
          visit.currentAppointmentId === a.id || (a.episode_id === c.episodeId &&
            a.step_code === visit.primary.work_phase_code && a.step_seq === visit.primary.pathway_order_index);
        if (!sameOwner) throw new HttpError(409,'Ez az időpont nem kapcsolható a kiválasztott lépéshez.');
        if (a.slot_intent_id) {
          const intent = await db.query(
            `SELECT id FROM slot_intents WHERE id=$1 AND episode_id=$2
               AND (work_phase_id=$3 OR (work_phase_id IS NULL AND step_code=$4 AND step_seq=$5)) FOR UPDATE`,
            [a.slot_intent_id,c.episodeId,visit.primary.id,visit.primary.work_phase_code,visit.primary.pathway_order_index],
          );
          if (!intent.rows.length) throw new HttpError(409,'Az előjegyzés másik lépéshez tartozik.');
        }
      }
      if (visit && ((a.work_phase_id && a.work_phase_id !== visit.primary.id) ||
        (!a.work_phase_id && a.step_code && (a.step_code !== visit.primary.work_phase_code ||
          a.step_seq !== visit.primary.pathway_order_index)))) {
        throw new HttpError(409,'Az időpont másik lépéshez tartozik.');
      }
      if (failure && a.slot_intent_id) {
        await db.query(`UPDATE slot_intents SET state='expired',updated_at=now() WHERE id=$1 AND state='converted'`,[a.slot_intent_id]);
      }
      appointmentId = a.id;
      await db.query(
        `UPDATE appointments SET appointment_status=$2, completion_notes=concat_ws(E'\n',NULLIF(completion_notes,''),NULLIF($3,'')),
            episode_id=COALESCE(episode_id,$4), work_phase_id=COALESCE($5,work_phase_id),
            step_code=COALESCE($6,step_code),step_seq=COALESCE($7,step_seq),attempt_number=COALESCE($8,attempt_number),
            attempt_failed_reason=$9,attempt_failed_at=CASE WHEN $9::text IS NOT NULL THEN now() END,
            attempt_failed_by=CASE WHEN $9::text IS NOT NULL THEN $10::text END,
            slot_intent_id=CASE WHEN $9::text IS NULL THEN slot_intent_id END,
            visit_detached_at=CASE WHEN $5::uuid IS NULL THEN visit_detached_at END
          WHERE id=$1`,
        [a.id,c.appointmentStatus,c.notes,c.episodeId,visit?.primary.id,visit?.primary.work_phase_code,
          visit?.primary.pathway_order_index,visit?.attempt,failure,actor.email],
      );
    } else {
      const duplicates = await db.query(
        `SELECT a.id FROM appointments a
           LEFT JOIN available_time_slots s ON s.id=a.time_slot_id
           LEFT JOIN retrospective_appointment_records r ON r.appointment_id=a.id
          WHERE a.patient_id=$1 AND (COALESCE(s.start_time,a.start_time) AT TIME ZONE 'Europe/Budapest')::date=$2::date
            AND ($3::timestamptz IS NULL OR COALESCE(s.start_time,a.start_time)=$3 OR r.time_precision='day') LIMIT 1`,
        [patientId,c.occurredOn,c.occurredAt],
      );
      if (duplicates.rows.length) throw new HttpError(409,'Erre a napra és időre már van időpont. Válassza a meglévő időponthoz kapcsolást.');
      const pool = c.appointmentType === 'elso_konzultacio' ? 'consult' : ['kontroll','recall'].includes(c.appointmentType) ? 'control' : 'work';
      const { rows: [slot] } = await db.query(
        `INSERT INTO available_time_slots(user_id,start_time,status,state,source,slot_purpose,duration_minutes)
         VALUES($1,COALESCE($2::timestamptz,($3::date+time '00:00') AT TIME ZONE 'Europe/Budapest'),'booked','booked','manual',$4,$5)
         RETURNING id,start_time`, [c.clinicianId,c.occurredAt,c.occurredOn,pool,c.clinicalMinutes ?? 30],
      );
      actualStart = new Date(slot.start_time);
      const { rows: [appointment] } = await db.query(
        `INSERT INTO appointments(patient_id,time_slot_id,created_by,dentist_email,appointment_status,completion_notes,
             appointment_type,episode_id,pool,duration_minutes,created_via,approval_status,recorded_at,effective_at,
             work_phase_id,step_code,step_seq,attempt_number,attempt_failed_reason,attempt_failed_at,attempt_failed_by)
         VALUES($1,$2,$3::varchar,$4,$5,$6,$7,$8,$9,$10,'migration','approved',now(),$11,
             $12,$13,$14,$15,$16,CASE WHEN $16::text IS NOT NULL THEN now() END,
             CASE WHEN $16::text IS NOT NULL THEN $3::varchar END) RETURNING id`,
        [patientId,slot.id,actor.email,clinician.email,c.appointmentStatus,c.notes,c.appointmentType,c.episodeId,
          pool,c.clinicalMinutes ?? 30,c.occurredAt,visit?.primary.id,visit?.primary.work_phase_code,
          visit?.primary.pathway_order_index,visit?.attempt ?? 1,failure],
      );
      appointmentId = appointment.id;
    }

    await db.query(
      `INSERT INTO retrospective_appointment_records(appointment_id,patient_id,request_key,occurred_on,occurred_at,time_precision,source,clinical_minutes,command,recorded_by)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [appointmentId,patientId,c.requestKey,c.occurredOn,c.occurredAt,c.precision,c.source,c.clinicalMinutes,JSON.stringify(c),actor.userId],
    );
    await db.query(
      'INSERT INTO appointment_status_events(appointment_id,old_status,new_status,created_by) VALUES($1,NULL,$2,$3)',
      [appointmentId,c.appointmentStatus,actor.email],
    );
    await syncRecallTaskForAppointmentStatus(db,{ appointmentId, oldStatus: null, newStatus: c.appointmentStatus });
    if (visit) await saveRetrospectiveVisit(db,visit,appointmentId,actualStart,actor.email,{
      status:c.appointmentStatus, reason:failure,
    });
    await db.query('COMMIT');
    return { appointmentId, reused: !!c.existingAppointmentId };
  } catch (e) {
    await db.query('ROLLBACK');
    const conflict = translateUniqueViolation(e);
    if (conflict) throw new HttpError(conflict.status,conflict.error,conflict.code);
    throw e;
  } finally {
    db.release();
  }
}
