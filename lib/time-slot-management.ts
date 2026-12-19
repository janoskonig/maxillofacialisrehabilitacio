import { z } from 'zod';
import { getDbPool } from '@/lib/db';
import { HttpError, type AuthPayload } from '@/lib/auth-server';
import { SQL_APPOINTMENT_ACTIVE_STATUS_FRAGMENT } from '@/lib/active-appointment';

const fields = z.object({
  startTime: z.string().datetime({ offset: true }),
  durationMinutes: z.number().int().positive().max(1440).nullable(),
  slotPurpose: z.enum(['work', 'control', 'consult', 'flexible', '']).nullable(),
  cim: z.string().trim().max(255).nullable(),
  teremszam: z.string().trim().max(50).nullable(),
});
const create = fields.partial().extend({
  startTime: fields.shape.startTime,
  userId: z.string().uuid().nullish(),
  userEmail: z.string().trim().toLowerCase().nullish(),
});
const update = fields.partial().extend({ expectedVersion: z.string().optional() }).strict();
type Command =
  | { kind: 'create'; body: unknown }
  | { kind: 'update'; id: string; body: unknown }
  | { kind: 'delete'; id: string; expectedVersion?: string | null };

const returning = `id, start_time AS "startTime", duration_minutes AS "durationMinutes",
  user_id AS "providerId", slot_purpose AS "slotPurpose", state, status, cim, teremszam, source,
  created_at AS "createdAt", updated_at AS "updatedAt", updated_at::text AS version`;

// Slot management may only change future, free openings. A booked time change
// belongs to the appointment operation, which also handles its clinical links.
export async function manageTimeSlot(auth: AuthPayload, command: Command) {
  if (auth.restrictedView || !['admin', 'fogpótlástanász'].includes(auth.role)) {
    throw new HttpError(403, 'Nincs jogosultságod az időablakok kezeléséhez.');
  }
  const input = command.kind === 'delete' ? {} : command.body;
  const parsed = command.kind === 'create' ? create.safeParse(input) : update.safeParse(input);
  if (!parsed.success || (command.kind === 'update' && !Object.keys(parsed.data).some(k => k !== 'expectedVersion'))) {
    throw new HttpError(400, 'Ellenőrizd az időablak adatait.');
  }
  const draft = parsed.data;
  const id = command.kind === 'create' ? null : command.id;
  if (id !== null && !z.string().uuid().safeParse(id).success) throw new HttpError(400, 'Érvénytelen időablak.');
  if (draft.startTime && Date.parse(draft.startTime) <= Date.now()) {
    throw new HttpError(400, 'Csak jövőbeli időpont adható meg.');
  }
  const db = await getDbPool().connect();
  try {
    await db.query('BEGIN');
    let provider = auth.userId;
    let current;
    if (command.kind === 'create') {
      const byId = auth.role === 'admin' && 'userId' in draft && draft.userId;
      const byEmail = !byId && auth.role === 'admin' && 'userEmail' in draft && draft.userEmail;
      const users = await db.query(`SELECT id FROM users WHERE ${byEmail ? 'email' : 'id'} = $1
        AND active = true AND role IN ('admin', 'fogpótlástanász')`, [byEmail || byId || auth.userId]);
      if (!users.rows.length) throw new HttpError(404, 'A rendelő orvos nem található.');
      provider = users.rows[0].id;
    } else {
      const result = await db.query(`SELECT ${returning}, start_time > now() AS future
        FROM available_time_slots WHERE id = $1 FOR UPDATE`, [id]);
      current = result.rows[0];
      if (!current) throw new HttpError(404, 'Az időablak már nem érhető el.');
      provider = current.providerId;
      if (auth.role !== 'admin' && provider !== auth.userId) throw new HttpError(403, 'Csak a saját időablakodat módosíthatod.');
      const expected = command.kind === 'delete' ? command.expectedVersion :
        'expectedVersion' in draft ? draft.expectedVersion : undefined;
      if (!current.future || current.status !== 'available' || current.state !== 'free' ||
          (expected != null && expected !== current.version)) {
        throw new HttpError(409, 'Az időablak megváltozott vagy már nem szabad. Frissítsd a listát.');
      }
      // A released opening can still have cancelled visits. ON DELETE CASCADE
      // would erase these visits, and moving the slot would alter their history.
      const linked = await db.query('SELECT id FROM appointments WHERE time_slot_id = $1 LIMIT 1', [id]);
      if (linked.rows.length) throw new HttpError(409, 'Az időablakhoz korábbi foglalás tartozik, ezért nem módosítható és nem törölhető.');
      if (command.kind === 'delete') {
        await db.query('DELETE FROM available_time_slots WHERE id = $1', [id]);
        await db.query('COMMIT');
        return { success: true };
      }
    }

    const start = draft.startTime ?? current.startTime;
    const duration = draft.durationMinutes === undefined ? (current ? current.durationMinutes : 30) : draft.durationMinutes;
    if (!current || draft.startTime !== undefined || draft.durationMinutes !== undefined) {
      // Serialize concurrent writes for this clinician, including two new slots
      // for which there are no existing rows to lock. Adjacent slots are OK.
      await db.query(`SELECT pg_advisory_xact_lock(hashtextextended('opening:' || $1::text, 0))`, [provider]);
      const overlap = await db.query(`SELECT s.id FROM available_time_slots s
        WHERE s.user_id = $1 AND s.id IS DISTINCT FROM $2::uuid
          AND s.start_time < $3::timestamptz + make_interval(mins => $4::integer)
          AND $3::timestamptz < GREATEST(
            s.start_time + make_interval(mins => COALESCE(s.duration_minutes, 30)),
            (SELECT MAX(a.end_time) FROM appointments a WHERE a.time_slot_id = s.id
             AND a.start_time = s.start_time AND a.approval_status IS DISTINCT FROM 'rejected'
             AND ${SQL_APPOINTMENT_ACTIVE_STATUS_FRAGMENT})
          ) LIMIT 1`, [provider, id, start, duration ?? 30]);
      if (overlap.rows.length) throw new HttpError(409, 'Az időablak ütközik az orvos egy másik időpontjával.');
    }

    const address = draft.cim === undefined && current ? current.cim :
      draft.cim || (current ? null : '1088 Budapest, Szentkirályi utca 47');
    const room = draft.teremszam === undefined ? current?.teremszam : draft.teremszam || null;
    const purpose = draft.slotPurpose === undefined ? current?.slotPurpose : draft.slotPurpose || null;
    const values = [start, duration, purpose, address, room];
    const saved = current
      ? await db.query(`UPDATE available_time_slots SET start_time=$1, duration_minutes=$2, slot_purpose=$3,
          cim=$4, teremszam=$5, updated_at=now() WHERE id=$6 RETURNING ${returning}`, [...values, id])
      : await db.query(`INSERT INTO available_time_slots
          (start_time, duration_minutes, slot_purpose, cim, teremszam, user_id)
          VALUES ($1,$2,$3,$4,$5,$6) RETURNING ${returning}`, [...values, provider]);
    await db.query('COMMIT');
    return { timeSlot: saved.rows[0] };
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally {
    db.release();
  }
}
