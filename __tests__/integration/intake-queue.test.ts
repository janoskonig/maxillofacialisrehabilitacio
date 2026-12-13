import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it } from 'vitest';
import { GET } from '@/app/api/recommendations/intake/route';
import { getDbPool } from '@/lib/db';
import { authedRequest, type TestAuthUser } from './helpers/auth';
import {
  cleanupCreated, createTestAppointment, createTestEpisode, createTestPatient,
  createTestSlot, createTestUser,
} from './helpers/factories';

const url = 'http://test.local/api/recommendations/intake';
const details = 'scope=all&details=1';
type QueueRow = { rank: number; patientId: string; patientName: string };

afterEach(cleanupCreated);

async function staff(role: TestAuthUser['role'] = 'fogpótlástanász'): Promise<TestAuthUser> {
  return { ...await createTestUser(undefined, { role }), role };
}

async function read(user: TestAuthUser, query = details) {
  const response = await GET(await authedRequest(`${url}?${query}`, { user }));
  expect(response.status).toBe(200);
  return response.json();
}

async function register(nev: string, daysAgo = 30) {
  const patient = await createTestPatient(undefined, { nev });
  await getDbPool().query(
    "UPDATE patients SET created_at = now() - $2::int * interval '1 day' WHERE id = $1",
    [patient.id, daysAgo],
  );
  return patient.id;
}

async function stage(patientId: string, episodeId: string, code: string, daysAgo = 0) {
  await getDbPool().query(
    `INSERT INTO stage_events (patient_id, episode_id, stage_code, at)
     VALUES ($1, $2, $3, now() - $4::int * interval '1 day')`,
    [patientId, episodeId, code, daysAgo],
  );
}

async function open(patientId: string, code = 'STAGE_0') {
  const episode = await createTestEpisode(undefined, patientId);
  await stage(patientId, episode.id, code);
  return episode.id;
}

describe('GET /api/recommendations/intake', () => {
  it('ranks registrations once per patient, including quick intake, and excludes inactive and finished cases', async () => {
    const admin = await staff('admin');
    const before = await read(admin);
    // Create in reverse order. A newer stage or a second episode must not reset priority.
    const newer = await register('Újabb gyorsfelvétel', 2);
    const older = await register('Korábbi felvétel', 40);
    await open(older, 'STAGE_2');
    await open(older, 'STAGE_4');
    const inCare = await register('Már kezelésben');
    await getDbPool().query("UPDATE patients SET intake_status = 'IN_CARE' WHERE id = $1", [inCare]);
    const deceased = await register('Elhunyt');
    await getDbPool().query('UPDATE patients SET halal_datum = CURRENT_DATE WHERE id = $1', [deceased]);
    for (const status of ['closed', 'paused'] as const) {
      await createTestEpisode(undefined, await register(status), { status });
    }
    for (const code of ['STAGE_6', 'STAGE_7']) {
      const patient = await register(code);
      const episode = await open(patient, code);
      await stage(patient, episode, 'STAGE_5', 7);
    }

    const result = await read(admin);
    expect(result).toMatchObject({
      viewMode: 'TEAM', waitingCount: before.waitingCount + 2, activeCount: before.activeCount,
    });
    expect(result.rows).toHaveLength(result.waitingCount);
    expect(result.rows.map((r: QueueRow) => r.rank)).toEqual(result.rows.map((_: QueueRow, i: number) => i + 1));
    const added = result.rows.filter((r: QueueRow) => [newer, older].includes(r.patientId));
    expect(added.map((r: QueueRow) => r.patientId)).toEqual([older, newer]);
    expect(added[0]).toMatchObject({
      patientName: 'Korábbi felvétel', estimate: { minDays: expect.any(Number), maxDays: expect.any(Number) },
    });
  });

  it('retains the original rank after replacing an automatic intake, but resets it on true return', async () => {
    const doctor = await staff();
    const placeholder = await register('Első felvétel', 60);
    const middle = await register('Gyorsfelvétel', 30);
    const returning = await register('Visszatérő', 90);
    for (const patient of [placeholder, returning]) {
      const old = await createTestEpisode(undefined, patient, { status: 'closed' });
      const episode = await open(patient);
      await getDbPool().query(
        `UPDATE patient_episodes SET auto_created = $3,
             closed_at = (SELECT opened_at FROM patient_episodes WHERE id = $2)
           WHERE id = $1`, [old.id, episode, patient === placeholder],
      );
    }
    const result = await read(doctor);
    expect(result.rows.map((r: QueueRow) => r.patientId)
      .filter((id: string) => [returning, placeholder, middle].includes(id))).toEqual([placeholder, middle, returning]);
  });

  it('distinguishes actual work, reserved starts, consultations and cancelled appointments', async () => {
    const doctor = await staff();
    const before = await read(doctor);
    const active = await register('Folyamatban');
    await open(active, 'STAGE_5');
    await open(active, 'STAGE_1');
    const visit = async (
      day: number, type: 'munkafazis' | 'elso_konzultacio',
      status: 'completed' | 'cancelled_by_patient' | null, approval = 'approved',
    ) => {
      const patientId = await register(`Vizit ${day}`);
      const episodeId = await open(patientId);
      const startTime = new Date(Date.now() + day * 86_400_000);
      const pool = type === 'munkafazis' ? 'work' : 'consult';
      const slot = await createTestSlot(undefined, doctor.id, { startTime, slotPurpose: pool, state: 'booked', status: 'booked' });
      const appointment = await createTestAppointment(undefined, {
        patientId, episodeId, timeSlotId: slot.id, startTime, appointmentStatus: status,
      });
      await getDbPool().query(
        'UPDATE appointments SET appointment_type = $2, pool = $3, approval_status = $4 WHERE id = $1',
        [appointment.id, type, pool, approval],
      );
      return patientId;
    };
    const completed = await visit(-6, 'munkafazis', 'completed');
    const booked = await visit(7, 'munkafazis', null);
    const consult = await visit(-2, 'elso_konzultacio', 'completed');
    const cancelled = await visit(8, 'munkafazis', 'cancelled_by_patient');
    const pending = await visit(9, 'munkafazis', null, 'pending');

    const result = await read(doctor);
    expect(result).toMatchObject({
      activeCount: before.activeCount + 2, bookedCount: before.bookedCount + 1,
      waitingCount: before.waitingCount + 3,
    });
    const ids = result.rows.map((r: QueueRow) => r.patientId);
    expect(ids).toEqual(expect.arrayContaining([consult, cancelled, pending]));
    for (const id of [active, completed, booked]) expect(ids).not.toContain(id);
  });

  it('holds a patient out of the start queue only while an obstacle is active', async () => {
    const doctor = await staff();
    const before = await read(doctor);
    const patientId = await register('Akadályra vár');
    const episodeId = await open(patientId, 'STAGE_3');
    await getDbPool().query(
      `INSERT INTO episode_blocks (episode_id, key, active, expected_unblock_date, expires_at)
       VALUES ($1, 'WAIT_QUOTE', true, now() - interval '1 day', NULL),
              ($1, 'WAIT_HISTOLOGY', true, NULL, now() - interval '1 day')`,
      [episodeId],
    );
    const blocked = await read(doctor);
    expect(blocked).toMatchObject({ waitingCount: before.waitingCount, blockedCount: before.blockedCount + 1 });
    expect(blocked.rows).not.toContainEqual(expect.objectContaining({ patientId }));
    await getDbPool().query("UPDATE episode_blocks SET active = false WHERE episode_id = $1 AND key = 'WAIT_QUOTE'", [episodeId]);
    const released = await read(doctor);
    expect(released).toMatchObject({ waitingCount: before.waitingCount + 1, blockedCount: before.blockedCount });
    expect(released.rows).toContainEqual(expect.objectContaining({ patientId }));
  });

  it('uses the selected doctor’s four occupied places for a personal estimate', async () => {
    const doctor = await staff();
    const other = await staff();
    const before = await read(doctor, 'scope=all');
    for (const provider of [doctor, doctor, doctor, doctor, other]) {
      const episodeId = await open(await register('Elkezdett kezelés'), 'STAGE_5');
      await getDbPool().query('UPDATE patient_episodes SET assigned_provider_id = $2 WHERE id = $1', [episodeId, provider.id]);
    }
    const result = await read(doctor, 'scope=mine');
    expect(result).toMatchObject({
      viewMode: 'PERSONAL', doctorCount: before.doctorCount, activeCount: before.activeCount + 5,
    });
    // Even if other waiting patients exist in the shared test database, no
    // place can open before the new treatments reach the 10–14 week horizon.
    expect(result.estimate.minDays).toBeGreaterThanOrEqual(69);
    expect(result.estimate.maxDays).toBeGreaterThanOrEqual(97);
  });

  it('requires explicit clinical access to patient details and denies unauthenticated and technician requests', async () => {
    const admin = await staff('admin');
    const doctor = await staff();
    const referrer = await staff('beutalo_orvos');
    const technician = await staff('technikus');
    const patientId = await register('Csak jogosultaknak');
    expect(await read(admin, '')).toBeNull(); // already open pre-release patient lists
    for (const user of [admin, doctor]) {
      expect((await read(user)).rows).toContainEqual(expect.objectContaining({ patientId }));
    }
    const summaries = [
      await read(admin, 'scope=all'), await read(doctor, 'scope=all&details=0'),
      await read(referrer), await read({ ...doctor, restrictedView: true }),
    ];
    for (const summary of summaries) {
      expect(summary.waitingCount).toBeGreaterThan(0);
      expect(summary).not.toHaveProperty('rows');
      expect(JSON.stringify(summary)).not.toContain(patientId);
      expect(JSON.stringify(summary)).not.toContain('Csak jogosultaknak');
    }
    expect((await GET(await authedRequest(`${url}?${details}`, { user: technician }))).status).toBe(403);
    expect((await GET(new NextRequest(url))).status).toBe(401);
  });
});
