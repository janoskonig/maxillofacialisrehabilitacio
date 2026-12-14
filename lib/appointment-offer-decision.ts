import { randomBytes } from 'crypto';
import type { PoolClient } from 'pg';
import { getDbPool } from '@/lib/db';
import { HttpError } from '@/lib/auth-server';
import { logger } from '@/lib/logger';
import { isValidUUID } from '@/lib/validation';
import { purgeCancelledAppointmentsOnSlot } from '@/lib/appointment-slot-release';
import { releaseRejectedOfferLinks } from '@/lib/conditional-offer-release';
import { notifyOfferDecision } from '@/lib/appointment-offer-notifications';
import { bumpDomainRevision } from '@/lib/research-registry/entity-revision';
import { writeAuditEvent } from '@/lib/research-registry/audit-events';
import { invalidateFromSource } from '@/lib/research-registry/invalidation';

type OfferRequest = {
  offerId: string;
  decision: 'approve' | 'reject';
} & (
  | { channel: 'email'; token: string }
  | { channel: 'chat' | 'portal'; patientId: string; appointmentId: string }
);

export interface OfferAppointment {
  id: string;
  patient_id: string;
  patient_name: string | null;
  patient_email: string | null;
  patient_nem: string | null;
  patient_taj: string | null;
  created_by: string;
  time_slot_id: string;
  time_slot_source: string | null;
  time_slot_google_calendar_event_id: string | null;
  dentist_user_id: string;
  dentist_name: string | null;
  dentist_email: string;
  start_time: Date;
  cim: string | null;
  teremszam: string | null;
  duration_minutes: number | null;
  alternative_time_slot_ids: unknown;
  current_alternative_index: number | null;
  episode_id: string | null;
  step_code: string | null;
  work_phase_id: string | null;
}

type Slot = { id: string; startTime: Date; cim: string | null; teremszam: string | null };
export interface OfferAlternative extends Slot {
  token: string;
  dentistName: string;
  remaining: Slot[];
}

async function reject(
  client: PoolClient, appointment: OfferAppointment, actor: string,
): Promise<OfferAlternative | undefined> {
  const ids = Array.isArray(appointment.alternative_time_slot_ids) ? appointment.alternative_time_slot_ids : [];
  const offset = (appointment.current_alternative_index ?? -1) + 1;
  const candidates = ids.slice(offset).filter((id): id is string =>
    typeof id === 'string' && isValidUUID(id)).map(id => id.trim().toLowerCase());

  // Only the current slot belongs to us. Other candidates may already have owners.
  await client.query("UPDATE available_time_slots SET status='available', state='free' WHERE id=$1", [appointment.time_slot_id]);
  if (candidates.length) {
    const { rows } = await client.query<Slot & { email: string; name: string | null }>(
      `SELECT s.id, s.start_time AS "startTime", s.cim, s.teremszam, u.email, u.doktor_neve AS name
         FROM available_time_slots s JOIN users u ON u.id=s.user_id
        WHERE s.id=ANY($1::uuid[]) AND s.start_time>clock_timestamp() AND u.active
          AND s.state='free' AND s.status='available'
          AND NOT EXISTS (SELECT 1 FROM appointment_offers previous
            WHERE previous.appointment_id=$2 AND previous.patient_id=$3
              AND previous.time_slot_id=s.id AND previous.status='rejected')
          AND NOT EXISTS (SELECT 1 FROM appointments a WHERE a.time_slot_id=s.id
            AND (a.appointment_status IS NULL OR a.appointment_status NOT IN ('cancelled_by_doctor','cancelled_by_patient')))
        ORDER BY array_position($1::uuid[], s.id) FOR UPDATE OF s`, [candidates, appointment.id, appointment.patient_id],
    );
    const [next, ...remaining] = rows;
    if (next) {
      await purgeCancelledAppointmentsOnSlot(client, next.id, { exceptAppointmentId: appointment.id, changedBy: actor });
      const token = randomBytes(32).toString('hex');
      await client.query("UPDATE available_time_slots SET status='booked', state='booked' WHERE id=$1", [next.id]);
      await client.query(
        `UPDATE appointments SET time_slot_id=$2, current_alternative_index=$3,
                dentist_email=$4, approval_token=$5 WHERE id=$1`,
        [appointment.id, next.id, ids.findIndex((id, i) => i >= offset && String(id).trim().toLowerCase() === next.id), next.email, token],
      );
      return { ...next, token, dentistName: next.name || next.email, remaining };
    }
  }

  await client.query("UPDATE appointments SET approval_status='rejected' WHERE id=$1", [appointment.id]);
  const { released } = await releaseRejectedOfferLinks(client, appointment, actor);
  if (!released) {
    // Even an unlinked, rejected row must no longer block the unique slot.
    await client.query("UPDATE appointments SET appointment_status='cancelled_by_patient' WHERE id=$1", [appointment.id]);
    await client.query(
      `INSERT INTO appointment_status_events (appointment_id,old_status,new_status,created_by)
       VALUES ($1,NULL,'cancelled_by_patient',$2)`, [appointment.id, actor],
    );
  }
}

function result(decision: OfferRequest['decision'], next?: OfferAlternative, appointmentId?: string) {
  return {
    success: true as const,
    message: decision === 'approve' ? 'Időpont elfogadva.' : next ? 'Időpont elutasítva. Új ajánlat érkezett.' : 'Időpont elutasítva.',
    hasMoreAlternatives: Boolean(next),
    ...(next && { nextAppointment: { id: appointmentId, startTime: next.startTime.toISOString() } }),
  };
}

/** All three channels decide precisely the proposal they displayed. */
export async function decideAppointmentOffer(input: OfferRequest) {
  const client = await getDbPool().connect();
  let appointment: OfferAppointment;
  let next: OfferAlternative | undefined;
  const status = input.decision === 'approve' ? 'approved' : 'rejected';
  try {
    await client.query('BEGIN');
    const email = input.channel === 'email';
    const { rows } = await client.query<OfferAppointment>(
      `SELECT a.id,a.patient_id,a.created_by,a.time_slot_id,a.duration_minutes,a.episode_id,a.work_phase_id,
              a.step_code,a.alternative_time_slot_ids,a.current_alternative_index,
              p.nev AS patient_name,p.taj AS patient_taj,p.email AS patient_email,p.nem AS patient_nem,
              s.start_time,s.cim,s.teremszam,s.user_id AS dentist_user_id,
              s.source AS time_slot_source,s.google_calendar_event_id AS time_slot_google_calendar_event_id,
              u.doktor_neve AS dentist_name,u.email AS dentist_email
         FROM appointments a
         JOIN appointment_offers o ON o.id=a.offer_id AND o.appointment_id=a.id AND o.patient_id=a.patient_id
         JOIN available_time_slots s ON s.id=a.time_slot_id AND s.id=o.time_slot_id AND s.start_time=o.start_time
         JOIN patients p ON p.id=a.patient_id
         JOIN users u ON u.id=s.user_id AND s.user_id=o.doctor_id
        WHERE a.offer_id=$1 AND o.status='pending' AND a.approval_status='pending'
          AND a.appointment_status IS NULL AND p.halal_datum IS NULL
          AND s.state='booked' AND s.status='booked'
          AND ${email ? 'a.approval_token=$2' : 'a.patient_id=$2 AND a.id=$3'}
        FOR UPDATE OF a,s,o`,
      email ? [input.offerId, input.token] : [input.offerId, input.patientId, input.appointmentId],
    );
    appointment = rows[0];
    if (!appointment) {
      if (!email) {
        const prior = await client.query(
          'SELECT status FROM appointment_offers WHERE id=$1 AND patient_id=$2 AND appointment_id=$3',
          [input.offerId, input.patientId, input.appointmentId],
        );
        if (!prior.rowCount) throw new HttpError(404, 'Az ajánlat nem található.', 'OFFER_NOT_FOUND');
        if (prior.rows[0].status === status) {
          await client.query('COMMIT');
          return result(input.decision);
        }
      }
      throw new HttpError(409, 'Ez az ajánlat már nem aktuális. Kérjük, ellenőrizze a jelenlegi időpontot.', 'STALE_OFFER');
    }
    const updated = await client.query(
      `UPDATE appointment_offers SET status=$2, decided_at=clock_timestamp(), decision_channel=$3
        WHERE id=$1 AND status='pending' AND start_time>clock_timestamp()`,
      [input.offerId, status, input.channel],
    );
    if (!updated.rowCount) throw new HttpError(409, 'Az ajánlat lejárt.', 'OFFER_EXPIRED');

    if (input.decision === 'approve') {
      await client.query(
        `UPDATE appointments SET approval_status='approved', approved_at=now(),
                recorded_at=coalesce(recorded_at,now()), effective_at=now() WHERE id=$1`,
        [appointment.id],
      );
    } else {
      next = await reject(client, appointment, 'patient_' + input.channel);
    }
    const revision = await bumpDomainRevision(client, 'appointment', appointment.id);
    await writeAuditEvent(client, {
      entityType: 'appointment', entityId: appointment.id, action: 'appointment_' + status,
      actorEmail: appointment.patient_email ?? 'patient_portal',
      oldState: { approvalStatus: 'pending', offerId: input.offerId },
      newState: { approvalStatus: next ? 'pending' : status, domainRevision: revision },
      metadata: { channel: input.channel, offerId: input.offerId },
    });
    await invalidateFromSource(client, 'appointment', appointment.id, { includeMaterialized: true, patientId: appointment.patient_id });
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
  await notifyOfferDecision(appointment, input.decision, next).catch(error =>
    logger.error('Offer notification failed after commit', error));
  return result(input.decision, next, appointment.id);
}
