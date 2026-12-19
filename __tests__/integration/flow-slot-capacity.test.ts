import { afterEach, expect, it } from 'vitest';
import { getDbPool } from '@/lib/db';
import { refreshEpisodeNextStepCache, resolveEpisodeIdFromEvent } from '@/lib/refresh-episode-next-step-cache';
import { hasFreeSlotInWindow } from '@/lib/scheduling-service';
import { fetchVirtualAppointments } from '@/lib/virtual-appointments-service';
import {
  cleanupCreated, createTestAppointment, createTestEpisode, createTestPatient,
  createTestSlot, createTestUser, createTestWorkPhase,
} from './helpers/factories';

afterEach(cleanupCreated);

const daysFromNow = (days: number) => new Date(new Date().setUTCHours(12, 0, 0, 0) + days * 86_400_000);

it('exposes a 45-minute work phase when the only matching opening is 20 minutes, including after a blocked result', async () => {
  const db = getDbPool();
  const provider = await createTestUser();
  const other = await createTestUser();
  const patient = await createTestPatient();
  const episode = await createTestEpisode(undefined, patient.id);
  await db.query('UPDATE patient_episodes SET assigned_provider_id=$2 WHERE id=$1', [episode.id, provider.id]);
  const phase = await createTestWorkPhase(undefined, episode.id, { durationMinutes: 45 });
  const startTime = daysFromNow(9);
  const cached = async () => (await db.query(
    'SELECT status, duration_minutes, blocked_reason FROM episode_next_step_cache WHERE episode_id=$1', [episode.id]
  )).rows[0];

  await createTestSlot(undefined, other.id, { startTime, durationMinutes: 60 });
  await createTestSlot(undefined, provider.id, { startTime, slotPurpose: 'control', durationMinutes: 60 });
  await createTestSlot(undefined, provider.id, { startTime: daysFromNow(60), durationMinutes: 60 });
  await refreshEpisodeNextStepCache(episode.id);
  expect(await cached()).toMatchObject({ status: 'blocked', blocked_reason: expect.stringContaining('BLOCKED_CAPACITY') });

  await createTestSlot(undefined, provider.id, { startTime: daysFromNow(10), durationMinutes: 20 });
  await refreshEpisodeNextStepCache(episode.id);
  expect(await cached()).toEqual({ status: 'ready', duration_minutes: 45, blocked_reason: null });
  const day = daysFromNow(10).toISOString().slice(0, 10);
  const { items } = await fetchVirtualAppointments({ providerId: provider.id, rangeStartDate: day, rangeEndDate: day });
  expect(items).toMatchObject([{
    patientId: patient.id, episodeId: episode.id, stepCode: phase.work_phase_code, durationMinutes: 45,
  }]);

  await db.query('UPDATE patient_episodes SET assigned_provider_id=NULL WHERE id=$1', [episode.id]);
  await refreshEpisodeNextStepCache(episode.id);
  expect(await cached()).toBeUndefined();
  expect(await resolveEpisodeIdFromEvent(db, 'episode', episode.id)).toBe(episode.id);
  expect(await resolveEpisodeIdFromEvent(db, 'episode', crypto.randomUUID())).toBeNull();
});

it('counts flexible openings but excludes held slots and real conflicts using the booked slot boundaries', async () => {
  const provider = await createTestUser();
  const patient = await createTestPatient();
  const start = daysFromNow(3);
  const at = (minutes: number) => new Date(start.getTime() + minutes * 60_000);
  const hasSlot = () => hasFreeSlotInWindow('work', start, at(60), provider.id);
  await createTestSlot(undefined, provider.id, { startTime: start, state: 'held' });
  expect(await hasSlot()).toBe(false);
  await createTestSlot(undefined, provider.id, { startTime: at(15), durationMinutes: 10, slotPurpose: 'flexible' });
  expect(await hasSlot()).toBe(true);
  const booked = await createTestSlot(undefined, provider.id, { startTime: at(20), durationMinutes: 30, state: 'booked', status: 'booked' });
  await createTestAppointment(undefined, { patientId: patient.id, timeSlotId: booked.id, startTime: at(20), endTime: at(50) });
  expect(await hasSlot()).toBe(false);
  await createTestSlot(undefined, provider.id, { startTime: at(50), durationMinutes: 10 });
  expect(await hasSlot()).toBe(true);
});
