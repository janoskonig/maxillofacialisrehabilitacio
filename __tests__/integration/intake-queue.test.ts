import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it } from 'vitest';
import { GET, POST } from '@/app/api/recommendations/intake/route';
import { getDbPool } from '@/lib/db';
import { resolveTestDatabaseUrl } from './helpers/env';
import { authedRequest, type TestAuthUser } from './helpers/auth';
import {
  cleanupCreated, createTestAppointment, createTestEpisode, createTestPatient,
  createTestSlot, createTestUser,
} from './helpers/factories';

const url = 'http://test.local/api/recommendations/intake';
const details = 'scope=all&details=1';
type Entry = { patientId: string; version: string };
type QueueRow = Entry & { rank: number; patientName: string };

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

// Recreate a pre-129 fixture only. All application requests run with the
// guard enabled. The transactional lock keeps the fixture setup invisible
// to other connections, even when setup fails and PostgreSQL rolls it back.
async function legacyParallel(patientId:string,code='STAGE_0'){
  const pool=getDbPool();
  const episode=await createTestEpisode(undefined,patientId,{status:'paused'});
  const client=await pool.connect();
  try{
    await client.query('BEGIN');
    const database=(await client.query('SELECT current_database() AS name')).rows[0].name;
    if(!database.endsWith('_test')||new URL(resolveTestDatabaseUrl()).pathname!=='/'+database) throw new Error('Elkülönített tesztadatbázis szükséges.');
    await client.query("SET LOCAL lock_timeout='3s'");
    await client.query('LOCK TABLE patient_episodes IN ACCESS EXCLUSIVE MODE');
    await client.query('ALTER TABLE patient_episodes DISABLE TRIGGER prevent_parallel_episode_opening');
    await client.query("UPDATE patient_episodes SET status='open' WHERE patient_id=$1 AND id=$2 AND status='paused'",[patientId,episode.id]);
    await client.query('ALTER TABLE patient_episodes ENABLE TRIGGER prevent_parallel_episode_opening');
    await client.query('COMMIT');
  }catch(error){await client.query('ROLLBACK');throw error;}
  finally{client.release();}
  await stage(patientId,episode.id,code);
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
    await legacyParallel(older, 'STAGE_4');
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
    await legacyParallel(active, 'STAGE_1');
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
      expect(summary).not.toHaveProperty('completedRows');
      expect(JSON.stringify(summary)).not.toContain(patientId);
      expect(JSON.stringify(summary)).not.toContain('Csak jogosultaknak');
    }
    expect((await GET(await authedRequest(`${url}?${details}`, { user: technician }))).status).toBe(403);
    expect((await GET(new NextRequest(url))).status).toBe(401);
  });
});

describe('POST /api/recommendations/intake', () => {
  const entries = (rows: Entry[], ...ids: string[]) => ids.map(id => {
    const { patientId, version } = rows.find(row => row.patientId === id)!;
    return { patientId, version };
  });
  async function change(user: TestAuthUser, action: string, entries: Entry[]) {
    return (await POST(await authedRequest(url, { user, method: 'POST', body: { action, entries } }))).status;
  }

  it('marks a batch for the whole team and restores the original order without changing clinical records', async () => {
    const doctor = await staff();
    const admin = await staff('admin');
    const quick = await register('Gyorsfelvétel', 60);
    const multiple = await register('Két előkészítés', 40);
    await open(multiple, 'STAGE_2');
    await legacyParallel(multiple, 'STAGE_4');
    const next = await register('Utánuk vár', 5);
    const clinicalState = async () => (await getDbPool().query(
      `SELECT p.id, p.intake_status, e.id AS episode_id, e.status, e.closed_at, s.stage_code
       FROM patients p LEFT JOIN patient_episodes e ON e.patient_id = p.id
       LEFT JOIN stage_events s ON s.episode_id = e.id
       WHERE p.id = ANY($1::uuid[]) ORDER BY p.id, e.id, s.id`, [[quick, multiple]],
    )).rows;
    const original = await clinicalState();
    const before = await read(doctor);
    const batch = entries(before.rows, quick, multiple);
    expect(await change(doctor, 'complete', batch)).toBe(200);
    const after = await read(admin);
    expect(after).toMatchObject({
      waitingCount: before.waitingCount - 2, activeCount: before.activeCount,
      blockedCount: before.blockedCount, bookedCount: before.bookedCount,
    });
    expect(after.rows.find((r: QueueRow) => r.patientId === next).rank)
      .toBe(before.rows.find((r: QueueRow) => r.patientId === next).rank - 2);
    for (const patientId of [quick, multiple]) {
      expect(after.rows).not.toContainEqual(expect.objectContaining({ patientId }));
      expect(after.completedRows).toContainEqual(expect.objectContaining({
        patientId, patientName: expect.any(String), markedAt: expect.any(String), version: expect.any(String),
      }));
    }
    const summary = await read(doctor, 'scope=all');
    expect(summary).toMatchObject({ waitingCount: after.waitingCount, estimate: after.estimate });
    expect(summary).not.toHaveProperty('completedRows');
    expect(await clinicalState()).toEqual(original);
    expect(await change(admin, 'restore', entries(after.completedRows, quick, multiple))).toBe(200);
    const restored = await read(doctor);
    expect(restored.rows.map((r: QueueRow) => r.patientId)).toEqual(before.rows.map((r: QueueRow) => r.patientId));
    expect(restored.completedRows).toEqual(before.completedRows);
    expect(await clinicalState()).toEqual(original);
  });

  it('rejects the entire stale batch and never hides a new episode behind an earlier mark', async () => {
    const doctor = await staff();
    const quick = await register('Visszatérő');
    const started = await register('Időközben elkezdte');
    const episode = await open(started);
    const batch = entries((await read(doctor)).rows, quick, started);
    await stage(started, episode, 'STAGE_5');
    expect(await change(doctor, 'complete', batch)).toBe(409);
    expect((await read(doctor)).rows).toContainEqual(expect.objectContaining({ patientId: quick }));
    expect(await change(doctor, 'complete', [batch[0]])).toBe(200);
    const undo = entries((await read(doctor)).completedRows, quick);
    await open(quick);
    expect((await read(doctor)).rows).toContainEqual(expect.objectContaining({ patientId: quick }));
    expect(await change(doctor, 'complete', [batch[0]])).toBe(409);
    expect(await change(doctor, 'restore', undo)).toBe(409);
  });

  it('undoes only the last mark when the patient returns with another open episode', async () => {
    const doctor = await staff();
    const patientId = await register('Újabb kezelés');
    const first = await open(patientId);
    const original = entries((await read(doctor)).rows, patientId);
    expect(await change(doctor, 'complete', original)).toBe(200);
    const second = await legacyParallel(patientId);
    const returned = entries((await read(doctor)).rows, patientId);
    expect(await change(doctor, 'complete', returned)).toBe(200);
    expect(await change(doctor, 'restore', entries((await read(doctor)).completedRows, patientId))).toBe(200);
    const marks = await getDbPool().query(
      `SELECT episode_id, restored_at IS NOT NULL AS restored FROM intake_completions
       WHERE patient_id = $1 ORDER BY restored_at NULLS FIRST`, [patientId],
    );
    expect(marks.rows).toEqual([
      { episode_id: first, restored: false }, { episode_id: second, restored: true },
    ]);
    expect((await read(doctor)).rows).toContainEqual(expect.objectContaining({ patientId }));
    expect(await change(doctor, 'complete', original)).toBe(409);
    expect(await change(doctor, 'complete', returned)).toBe(409);
  });

  it('leaves a blocked episode untouched while marking and restoring the eligible one', async () => {
    const doctor = await staff();
    const patientId = await register('Részben akadályozott');
    const blocked = await open(patientId);
    const eligible = await legacyParallel(patientId);
    await getDbPool().query(
      `INSERT INTO episode_blocks (episode_id, key, active, expected_unblock_date)
       VALUES ($1, 'WAIT_QUOTE', true, now() + interval '1 day')`, [blocked],
    );
    expect(await change(doctor, 'complete', entries((await read(doctor)).rows, patientId))).toBe(200);
    const marks = await getDbPool().query('SELECT episode_id FROM intake_completions WHERE patient_id = $1', [patientId]);
    expect(marks.rows).toEqual([{ episode_id: eligible }]);
    expect(await change(doctor, 'restore', entries((await read(doctor)).completedRows, patientId))).toBe(200);
    expect((await read(doctor)).rows).toContainEqual(expect.objectContaining({ patientId }));
  });

  it('denies unauthorized writes and rejects malformed or duplicate selections', async () => {
    const doctor = await staff();
    const patientId = await register('Védett bejegyzés');
    const batch = entries((await read(doctor)).rows, patientId);
    expect((await POST(new NextRequest(url, { method: 'POST' }))).status).toBe(401);
    for (const user of [await staff('technikus'), await staff('beutalo_orvos'), { ...doctor, restrictedView: true }]) {
      expect(await change(user, 'complete', batch)).toBe(403);
      expect(await change(user, 'restore', batch)).toBe(403);
    }
    expect(await change(doctor, 'delete', batch)).toBe(400);
    expect(await change(doctor, 'complete', [])).toBe(400);
    expect(await change(doctor, 'complete', [...batch, ...batch])).toBe(400);
    expect((await read(doctor)).rows).toContainEqual(expect.objectContaining({ patientId }));
  });
});
