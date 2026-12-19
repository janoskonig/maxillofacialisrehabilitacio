import { afterEach, expect, it } from 'vitest';
import { GET } from '@/app/api/worklists/wip-next-appointments/route';
import { getDbPool } from '@/lib/db';
import { createEpisodeVisit } from '@/lib/episode-visits';
import type { SlotRanking } from '@/lib/treatment-flow/slot-ranking';
import { authedRequest, type TestAuthUser } from './helpers/auth';
import { cleanupCreated, createTestAppointment, createTestEpisode, createTestPatient,
  createTestSlot, createTestUser, createTestWorkPhase } from './helpers/factories';

afterEach(cleanupCreated);
const day = (delta: number) => new Date(new Date().setUTCHours(11, 0, 0, 0) + delta * 86400000);
const url = 'http://test.local/api/worklists/wip-next-appointments?slotId=';
const query = async (id: string, user: TestAuthUser) => GET(await authedRequest(url + id, { user }));
async function staff(): Promise<TestAuthUser> {
  const account = await createTestUser();
  return { ...account, role: 'fogpótlástanász' };
}

async function makePlan(owner: string | null, days: number, purpose: 'work' | 'control' = 'work') {
  const db = getDbPool();
  const patient = await createTestPatient();
  const episode = await createTestEpisode(undefined, patient.id);
  await db.query('UPDATE patient_episodes SET assigned_provider_id=$2, opened_at=$3 WHERE id=$1',
    [episode.id, owner, day(-days)]);
  const add = async (seq: number, pool: 'work' | 'control') => {
    const visit = await createEpisodeVisit(db, { episodeId: episode.id, daysOffset: 0 });
    const phase = await createTestWorkPhase(undefined, episode.id, {
      customLabel: 'Egyedi lépés ' + seq, durationMinutes: 45, seq, pool, workPhaseCode: 'same_code',
    });
    await db.query('UPDATE episode_work_phases SET visit_id=$1 WHERE id=$2', [visit.id, phase.id]);
    return { visitId: visit.id, workPhaseId: phase.id };
  };
  return { patientId: patient.id, episodeId: episode.id, ...await add(0, purpose), add };
}

it('ranks all open plans against a short slot, including overdue and unassigned cases, without a cache refresh', async () => {
  const db = getDbPool();
  const user = await staff();
  const slot = await createTestSlot(undefined, user.id, { durationMinutes: 15, startTime: day(5) });
  const plans: Awaited<ReturnType<typeof makePlan>>[] = [];
  for (let i = 0; i < 7; i++) plans.push(await makePlan(i === 3 ? null : user.id, i * 5));
  const later = await plans[6].add(1, 'work');
  const other = await makePlan((await staff()).id, 60);
  const control = await makePlan(user.id, 65, 'control');
  await control.add(1, 'work');
  const deceased = await makePlan(user.id, 70);
  await db.query('UPDATE patients SET halal_datum=CURRENT_DATE WHERE id=$1', [deceased.patientId]);
  const result = await query(slot.id, user);
  expect(result.status).toBe(200);
  expect(result.headers.get('cache-control')).toContain('no-store');
  const ranking: SlotRanking = await result.json();
  expect(ranking.slot).toMatchObject({ id: slot.id, durationMinutes: 15, pool: 'work', providerId: user.id });
  const ids = plans.map(p => p.patientId);
  const matches = ranking.items.filter(c => ids.includes(c.patientId));
  expect(matches.map(c => c.patientId)).toEqual([...ids].reverse());
  expect(matches[0]).toMatchObject({ workPhaseId: plans[6].workPhaseId, stepLabel: 'Egyedi lépés 0', durationMinutes: 45 });
  expect(matches[0].overdueDays).toBeGreaterThan(0);
  expect(matches[0].worklistUrl).toContain('workPhaseId=' + plans[6].workPhaseId + '&slotId=' + slot.id);
  expect(ranking.items.some(c => c.workPhaseId === later.workPhaseId ||
    [other, control, deceased].some(plan => plan.patientId === c.patientId))).toBe(false);
  await db.query("UPDATE episode_work_phases SET status='completed', completed_at=NOW() WHERE id=$1", [plans[6].workPhaseId]);
  const refreshed: SlotRanking = await (await query(slot.id, user)).json();
  expect(refreshed.items.find(c => c.patientId === plans[6].patientId)?.workPhaseId).toBe(later.workPhaseId);
  expect((await db.query('SELECT 1 FROM appointments WHERE time_slot_id=$1', [slot.id])).rowCount).toBe(0);
});

it('blocks restricted access, patient and provider conflicts and stale selections', async () => {
  const db = getDbPool();
  const user = await staff(), other = await staff();
  const startTime = day(3);
  const slot = await createTestSlot(undefined, user.id, { durationMinutes: 20, startTime, slotPurpose: 'flexible' });
  const patient = await makePlan(user.id, 1);
  expect((await query(slot.id, { ...user, restrictedView: true })).status).toBe(403);
  expect((await query(slot.id, { ...user, role: 'technikus' })).status).toBe(403);
  expect((await query(slot.id, other)).status).toBe(409);
  expect((await query('bad', user)).status).toBe(400);
  const contains = async () => ((await (await query(slot.id, user)).json()) as SlotRanking).items.some(i => i.patientId === patient.patientId);
  expect(await contains()).toBe(true);
  const anotherEpisode = await createTestEpisode(undefined, patient.patientId, { status: 'closed' });
  const busy = await createTestSlot(undefined, other.id, { startTime, state: 'booked', status: 'booked' });
  await createTestAppointment(undefined, { patientId: patient.patientId, episodeId: anotherEpisode.id, timeSlotId: busy.id,
    startTime, endTime: new Date(startTime.getTime() + 1800000) });
  expect(await contains()).toBe(false);
  await db.query('UPDATE available_time_slots SET user_id=$2 WHERE id=$1', [busy.id, user.id]);
  expect((await query(slot.id, user)).status).toBe(409);
  await db.query("UPDATE available_time_slots SET state='held' WHERE id=$1", [slot.id]);
  expect((await query(slot.id, user)).status).toBe(409);
});
