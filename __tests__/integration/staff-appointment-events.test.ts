import type { PoolClient } from 'pg';
import { describe, expect, it } from 'vitest';
import { withRollback } from './helpers/db';
import { createTestPatient, createTestSlot, createTestUser } from './helpers/factories';

async function setup(db: PoolClient) {
  const doctor = await createTestUser(db);
  const patient = await createTestPatient(db);
  const start = new Date(Date.now() + 7 * 86400_000);
  const slot = await createTestSlot(db, doctor.id, { startTime: start });
  const book = async (approval: string | null = null, status: string | null = null, via = 'migration') => {
    const { rows } = await db.query(
      `INSERT INTO appointments (patient_id, time_slot_id, created_by, dentist_email, approval_status, appointment_status, created_via)
       VALUES ($1,$2,$3,$3,$4,$5,$6) RETURNING id`,
      [patient.id, slot.id, doctor.email, approval, status, via],
    );
    return rows[0].id as string;
  };
  return { doctor, patient, start, slot, book };
}

async function previousStart(db: PoolClient, id: string) {
  const { rows } = await db.query('SELECT previous_start_time FROM appointments WHERE id = $1', [id]);
  return rows[0].previous_start_time;
}

async function events(db: PoolClient, id: string, user: string) {
  return (await db.query(
    `SELECT event_type, start_time, previous_start_time, patient_id, seen_at, remind_at
       FROM staff_appointment_notifications WHERE appointment_id = $1 AND user_id = $2
      ORDER BY created_at, id`,
    [id, user],
  )).rows;
}

describe('Staff appointment notification capture', () => {
  it('creates exactly one independent entry per active calendar user, including a portal booking', async () => {
    await withRollback(async db => {
      const { doctor, patient, start, slot, book } = await setup(db);
      const admin = await createTestUser(db, { role: 'admin' });
      const tech = await createTestUser(db, { role: 'technikus' });
      const referrer = await createTestUser(db, { role: 'beutalo_orvos' });
      const inactive = await createTestUser(db);
      await db.query('UPDATE users SET active = false WHERE id = $1', [inactive.id]);
      const id = await book();
      // Real booking also updates slot metadata and Google IDs in separate writes.
      await db.query("UPDATE available_time_slots SET status = 'booked', state = 'booked', teremszam = '3' WHERE id = $1", [slot.id]);
      await db.query("UPDATE appointments SET google_calendar_event_id = 'sync', confirmed_at = now(), is_late = true WHERE id = $1", [id]);
      await db.query('UPDATE appointments SET appointment_type = appointment_type WHERE id = $1', [id]);
      await db.query('UPDATE available_time_slots SET start_time = start_time WHERE id = $1', [slot.id]);
      for (const user of [doctor, admin, tech, referrer]) {
        expect(await events(db, id, user.id)).toEqual([{
          event_type: 'booked', patient_id: patient.id, start_time: start,
          previous_start_time: null, seen_at: null, remind_at: null,
        }]);
      }
      expect(await events(db, id, inactive.id)).toEqual([]);
      await db.query('UPDATE staff_appointment_notifications SET seen_at = now() WHERE appointment_id = $1 AND user_id = $2', [id, doctor.id]);
      expect((await events(db, id, admin.id))[0].seen_at).toBeNull();
      await db.query('DELETE FROM users WHERE id = $1', [tech.id]);
      expect(await events(db, id, tech.id)).toEqual([]);
    });
  });

  it('uses the authoritative slot time for moves, metadata edits and direct deletion', async () => {
    await withRollback(async db => {
      const { doctor, start, slot, book } = await setup(db);
      const id = await book(null, null, 'worklist');
      expect(await previousStart(db, id)).toBeNull();
      const shifted = new Date(start.getTime() + 3600000);
      const moved = new Date(start.getTime() + 7200000);
      const newSlot = await createTestSlot(db, doctor.id, { startTime: moved });
      await db.query('UPDATE available_time_slots SET start_time = $1 WHERE id = $2', [shifted, slot.id]);
      expect(await previousStart(db, id)).toEqual(start);
      await db.query('UPDATE appointments SET time_slot_id = $1, duration_minutes = 45 WHERE id = $2', [newSlot.id, id]);
      await db.query("UPDATE appointments SET appointment_type = 'kontroll' WHERE id = $1", [id]);
      await db.query("UPDATE available_time_slots SET teremszam = '4' WHERE id = $1", [newSlot.id]);
      expect(await previousStart(db, id)).toEqual(shifted);
      await db.query('DELETE FROM appointments WHERE id = $1', [id]);
      expect((await events(db, id, doctor.id)).map(e => [e.event_type, e.previous_start_time, e.start_time])).toEqual([
        ['booked', null, start], ['changed', start, shifted], ['changed', shifted, moved],
        ['changed', null, moved], ['changed', null, moved], ['cancelled', null, moved],
      ]);
    });
  });

  it('retains the confirmed time through alternative offers and clears it on a new booking', async () => {
    await withRollback(async db => {
      const { doctor, start, book } = await setup(db);
      const id = await book('pending');
      const original = new Date(start.getTime() - 86400000);
      await db.query('UPDATE appointments SET previous_start_time = $1 WHERE id = $2', [original, id]);
      const alternative = await createTestSlot(db, doctor.id, { startTime: new Date(start.getTime() + 7200000) });
      await db.query('UPDATE appointments SET time_slot_id = $1 WHERE id = $2', [alternative.id, id]);
      await db.query("UPDATE appointments SET approval_status = 'approved' WHERE id = $1", [id]);
      expect(await previousStart(db, id)).toEqual(original);
      await db.query("UPDATE appointments SET appointment_status = 'cancelled_by_doctor' WHERE id = $1", [id]);
      const other = await createTestPatient(db);
      await db.query('UPDATE appointments SET patient_id = $1, appointment_status = NULL WHERE id = $2', [other.id, id]);
      expect(await previousStart(db, id)).toBeNull();
    });
  });

  it('sends one cancellation per booking including re-use and cleanup of a cancelled slot', async () => {
    await withRollback(async db => {
      const { doctor, patient, slot, book } = await setup(db);
      const id = await book();
      await db.query("UPDATE appointments SET appointment_status = 'cancelled_by_patient' WHERE id = $1", [id]);
      await db.query("UPDATE appointments SET appointment_status = 'cancelled_by_doctor' WHERE id = $1", [id]);
      const other = await createTestPatient(db);
      await db.query(
        `INSERT INTO appointments (patient_id, time_slot_id, created_by)
         VALUES ($1, $2, $3) ON CONFLICT (time_slot_id)
         DO UPDATE SET patient_id = EXCLUDED.patient_id, appointment_status = NULL`,
        [other.id, slot.id, doctor.email],
      );
      await db.query("UPDATE appointments SET appointment_status = 'cancelled_by_doctor' WHERE id = $1", [id]);
      await db.query('DELETE FROM appointments WHERE id = $1', [id]);
      expect((await events(db, id, doctor.id)).map(e => [e.event_type, e.patient_id])).toEqual([
        ['booked', patient.id], ['cancelled', patient.id], ['booked', other.id], ['cancelled', other.id],
      ]);
    });
  });

  it('waits for approval and captures cancellation once when the booked slot is deleted', async () => {
    await withRollback(async db => {
      const { doctor, slot, book } = await setup(db);
      const id = await book('pending');
      await db.query("UPDATE available_time_slots SET start_time = start_time + interval '1 hour' WHERE id = $1", [slot.id]);
      expect(await events(db, id, doctor.id)).toEqual([]);
      expect(await previousStart(db, id)).toBeNull();
      await db.query("UPDATE appointments SET approval_status = 'approved' WHERE id = $1", [id]);
      await db.query("UPDATE available_time_slots SET start_time = start_time + interval '1 hour' WHERE id = $1", [slot.id]);
      await db.query('DELETE FROM available_time_slots WHERE id = $1', [slot.id]);
      const rows = await events(db, id, doctor.id);
      expect(rows.map(e => e.event_type)).toEqual(['booked', 'changed', 'cancelled']);
      expect(rows[2].start_time).toEqual(rows[1].start_time);
    });
  });

  it('keeps same-day cancellations, clears deleted patient links and rolls back notification writes', async () => {
    await withRollback(async db => {
      const { doctor, patient, slot, book } = await setup(db);
      await db.query("UPDATE available_time_slots SET start_time = date_trunc('day',now(),'Europe/Budapest') WHERE id = $1", [slot.id]);
      const id = await book();
      await db.query('SAVEPOINT booking');
      await db.query("UPDATE appointments SET appointment_status = 'cancelled_by_doctor' WHERE id = $1", [id]);
      expect((await events(db, id, doctor.id)).map(e => e.event_type)).toEqual(['booked', 'cancelled']);
      await db.query('ROLLBACK TO SAVEPOINT booking');
      expect((await events(db, id, doctor.id)).map(e => e.event_type)).toEqual(['booked']);
      await db.query('DELETE FROM patients WHERE id = $1', [patient.id]);
      expect((await events(db, id, doctor.id)).map(e => [e.event_type, e.patient_id])).toEqual([
        ['booked', null], ['cancelled', null],
      ]);
    });
  });

  it('does not announce clinical outcomes, past imports, declined proposals or rejected holds', async () => {
    await withRollback(async db => {
      const { doctor, slot, book } = await setup(db);
      const pending = await book('pending');
      await db.query("UPDATE appointments SET approval_status = 'rejected' WHERE id = $1", [pending]);
      await db.query('DELETE FROM appointments WHERE id = $1', [pending]);
      expect(await events(db, pending, doctor.id)).toEqual([]);
      const completed = await book('approved', 'completed');
      await db.query('DELETE FROM appointments WHERE id = $1', [completed]);
      expect(await events(db, completed, doctor.id)).toEqual([]);
      const live = await book();
      await db.query("UPDATE appointments SET appointment_status = 'no_show' WHERE id = $1", [live]);
      await db.query('DELETE FROM appointments WHERE id = $1', [live]);
      expect((await events(db, live, doctor.id)).map(e => e.event_type)).toEqual(['booked']);
      await db.query("UPDATE available_time_slots SET start_time = now() - interval '3 days' WHERE id = $1", [slot.id]);
      const historical = await book();
      expect(await events(db, historical, doctor.id)).toEqual([]);
    });
  });
});
