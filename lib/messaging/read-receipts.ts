import { getDbPool } from '@/lib/db';
import { HttpError, type AuthPayload } from '@/lib/auth-server';
import { validateUUID } from '@/lib/validation';
import { emitDoctorMessageRead, emitDoctorMessageReadDirect, emitMessageRead } from '@/lib/socket-server';
import { notifyDeliveryStatusUpdates, buildDoctorChannelReadDeliveryUpdate, buildPatientChannelReadDeliveryUpdate } from '@/lib/message-delivery';
import { getStaffPatientMessageScope } from './patient-message-scope';

export function receiptId(value: unknown): string {
  if (typeof value === 'string') {
    try { return validateUUID(value, 'Azonosító'); } catch { /* 400 */ }
  }
  throw new HttpError(400, 'Érvénytelen azonosító.');
}

export function receiptIds(input: unknown) {
  if (!Array.isArray(input) || !input.length || input.length > 100) {
    throw new HttpError(400, 'Egyszerre 1–100 üzenet jelölhető olvasottnak.');
  }
  return Array.from(new Set(input.map(receiptId)));
}

export async function readDoctorRows(userId: string, ids: string[], target: string, group: boolean) {
  const pool = getDbPool();
  if (!group) {
    const { rows } = await pool.query(
      `UPDATE doctor_messages SET read_at = now(), delivery_status = 'read'
        WHERE id = ANY($1::uuid[]) AND recipient_id = $2 AND sender_id = $3
          AND group_id IS NULL AND read_at IS NULL
        RETURNING id, sender_id, group_id`, [ids, userId, target]);
    for (const row of rows) emitDoctorMessageReadDirect({ senderUserId: row.sender_id, recipientUserId: userId, messageId: row.id });
    notifyDeliveryStatusUpdates(rows.map(buildDoctorChannelReadDeliveryUpdate));
    return rows.map(row => row.id);
  }

  // Soronkénti zár, állandó sorrendben. Két egyidejű utolsó olvasó
  // közül a második tranzakció már látja az első nyugtáit.
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const allowed = await client.query(
      `SELECT m.id, u.doktor_neve FROM doctor_messages m
         JOIN doctor_message_group_participants p ON p.group_id = m.group_id AND p.user_id = $2
         JOIN users u ON u.id = p.user_id
        WHERE m.id = ANY($1::uuid[]) AND m.group_id = $3 AND m.sender_id <> $2
        ORDER BY m.id FOR UPDATE OF m`, [ids, userId, target]);
    const inserted = await client.query(
      `INSERT INTO doctor_message_reads (message_id, user_id, read_at)
       SELECT unnest($1::uuid[]), $2, now()
       ON CONFLICT (message_id, user_id) DO NOTHING RETURNING message_id`,
      [allowed.rows.map(row => row.id), userId]);
    const changed = inserted.rows.map(row => row.message_id);
    const allRead = await client.query(
      `UPDATE doctor_messages m SET delivery_status = 'read'
        WHERE m.id = ANY($1::uuid[]) AND NOT EXISTS (
          SELECT 1 FROM doctor_message_group_participants p
           WHERE p.group_id = m.group_id AND p.user_id <> m.sender_id
             AND NOT EXISTS (SELECT 1 FROM doctor_message_reads r WHERE r.message_id = m.id AND r.user_id = p.user_id)
        ) RETURNING id, sender_id, group_id`, [changed]);
    await client.query('COMMIT');
    for (const id of changed) emitDoctorMessageRead(target, id, userId, allowed.rows[0].doktor_neve);
    notifyDeliveryStatusUpdates(allRead.rows.map(buildDoctorChannelReadDeliveryUpdate));
    return changed;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
}

export async function readPatientRows(auth: AuthPayload | null, patientId: string, ids: string[], portalDoctor?: string) {
  const scope = auth ? getStaffPatientMessageScope(auth) : { where: 'TRUE', params: [] as string[] };
  const params: unknown[] = [...scope.params];
  const patient = params.push(patientId);
  const items = params.push(ids);
  const incoming = auth ? "m.sender_type = 'patient'" : "m.sender_type = 'doctor' AND m.sender_id = $" + params.push(portalDoctor);
  const { rows } = await getDbPool().query(
    `UPDATE messages m SET read_at = now(), delivery_status = 'read'
      WHERE m.patient_id = $${patient} AND m.id = ANY($${items}::uuid[]) AND m.read_at IS NULL
        AND ${incoming} AND ${scope.where}
      RETURNING m.id, m.sender_id, m.sender_type, m.patient_id, m.recipient_doctor_id`, params);
  notifyDeliveryStatusUpdates(rows.map(buildPatientChannelReadDeliveryUpdate));
  for (const row of rows) emitMessageRead(patientId, row.id, row.sender_type === 'doctor' ? row.sender_id : row.recipient_doctor_id);
  return rows.map(row => row.id);
}
