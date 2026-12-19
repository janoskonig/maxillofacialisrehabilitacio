import { afterEach, expect, it } from 'vitest';
import { POST } from '@/app/api/time-slots/route';
import { PUT, DELETE } from '@/app/api/time-slots/[id]/route';
import { getDbPool } from '@/lib/db';
import { authedRequest, type TestAuthUser } from './helpers/auth';
import { cleanupCreated, createTestAppointment, createTestPatient, createTestSlot, createTestUser } from './helpers/factories';

afterEach(cleanupCreated);

const endpoint = 'http://test.local/api/time-slots';
const slotTime = new Date(Date.now() + 14 * 86400_000);
const day = slotTime.toISOString();
const post = async (user: TestAuthUser, body: Record<string, unknown>) =>
  POST(await authedRequest(endpoint, { user, body, method: 'POST' }));
const change = async (user: TestAuthUser, id: string, body: Record<string, unknown>) =>
  PUT(await authedRequest(endpoint + '/' + id, { user, body, method: 'PUT' }), { params: { id } });
const remove = async (user: TestAuthUser, id: string, version?: string) =>
  DELETE(await authedRequest(endpoint + '/' + id + (version ? '?' + new URLSearchParams({ expectedVersion: version }) : ''),
    { user, method: 'DELETE' }), { params: { id } });

it('serializes competing creations, preserves adjacent slots and rejects stale edits and deletes', async () => {
  const doctor = { ...await createTestUser(), role: 'fogpótlástanász' as const };
  const admin = { ...await createTestUser(undefined, { role: 'admin' }), role: 'admin' as const };
  const db = getDbPool();
  try {
    const input = { startTime: day, durationMinutes: 45, slotPurpose: 'work' };
    const results = await Promise.all([post(doctor, input), post(admin, { ...input, userId: doctor.id })]);
    expect(results.map(r => r.status).sort()).toEqual([201, 409]);
    const { timeSlot } = await results.find(r => r.status === 201)!.json();
    expect(timeSlot).toMatchObject({ providerId: doctor.id, status: 'available', state: 'free', durationMinutes: 45 });
    expect(timeSlot.version).toBeTruthy();
    await createTestSlot(undefined, doctor.id, { startTime: new Date(+slotTime + 45 * 60_000) });
    expect((await change(doctor, timeSlot.id, { durationMinutes: 46 })).status).toBe(409);
    const edited = await change(doctor, timeSlot.id, { durationMinutes: 40, slotPurpose: 'consult', expectedVersion: timeSlot.version });
    expect(edited.status).toBe(200);
    const { timeSlot: updated } = await edited.json();
    expect(updated).toMatchObject({ durationMinutes: 40, slotPurpose: 'consult' });
    expect((await change(doctor, timeSlot.id, { durationMinutes: 35, expectedVersion: timeSlot.version })).status).toBe(409);
    expect((await remove(admin, timeSlot.id, timeSlot.version)).status).toBe(409);
    expect((await remove(admin, timeSlot.id, updated.version)).status).toBe(200);
    expect((await db.query('SELECT id FROM available_time_slots WHERE id=$1', [timeSlot.id])).rows).toHaveLength(0);
  } finally {
    await db.query('DELETE FROM available_time_slots WHERE user_id=$1', [doctor.id]);
  }
});

it('does not modify reserved slots, another clinician’s openings or a released slot with a historical appointment', async () => {
  const doctor = { ...await createTestUser(), role: 'fogpótlástanász' as const };
  const other = { ...await createTestUser(), role: 'fogpótlástanász' as const };
  const { id } = await createTestSlot(undefined, doctor.id, { startTime: slotTime });
  expect((await remove(other, id)).status).toBe(403);
  expect((await change(other, id, { durationMinutes: 90 })).status).toBe(403);
  expect((await change(doctor, id, { status: 'booked' })).status).toBe(400);
  expect((await change({ ...doctor, restrictedView: true }, id, { slotPurpose: 'control' })).status).toBe(403);
  const db = getDbPool();
  for (const state of ['booked', 'offered', 'held', 'blocked']) {
    await db.query('UPDATE available_time_slots SET state=$2 WHERE id=$1', [id, state]);
    expect((await remove(doctor, id)).status).toBe(409);
    expect((await change(doctor, id, { durationMinutes: 20 })).status).toBe(409);
  }
  await db.query("UPDATE available_time_slots SET state='free', status='available' WHERE id=$1", [id]);
  const patient = await createTestPatient();
  const appointment = await createTestAppointment(undefined, { patientId: patient.id, timeSlotId: id,
    appointmentStatus: 'cancelled_by_doctor', startTime: slotTime });
  expect((await remove(doctor, id)).status).toBe(409);
  expect((await change(doctor, id, { durationMinutes: 45 })).status).toBe(409);
  expect((await db.query('SELECT time_slot_id FROM appointments WHERE id=$1', [appointment.id])).rows[0].time_slot_id).toBe(id);
});
