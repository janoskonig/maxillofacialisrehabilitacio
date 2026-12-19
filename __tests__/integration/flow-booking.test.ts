import { afterEach, expect, it, vi } from 'vitest';
import { GET as board } from '@/app/api/episodes/[id]/work-phases/route';
import { PATCH as save } from '@/app/api/episodes/[id]/visits/plan/route';
import { GET as worklist } from '@/app/api/worklists/wip-next-appointments/route';
import { GET as slots } from '@/app/api/worklists/slots-for-booking/route';
import { POST as book } from '@/app/api/appointments/route';
import { DELETE as cancel, PUT as move } from '@/app/api/appointments/[id]/route';
import { getDbPool } from '@/lib/db';
import { loadEpisodePlan } from '@/components/visit-plan/planner/flow/clinic';
import { loadFlowSnapshot } from '@/components/visit-plan/planner/flow/snapshot';
import { fetchPlannerSlots } from '@/components/visit-plan/planner/live';
import { authedRequest, type TestAuthUser } from './helpers/auth';
import { cleanupCreated, createTestEpisode, createTestPatient, createTestSlot, createTestUser } from './helpers/factories';

// Use real authenticated handlers and PostgreSQL. Nothing leaves the test process.
vi.mock('@/lib/appointment-service', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/appointment-service')>(), sendAppointmentNotifications: vi.fn(async () => {}),
}));
vi.mock('@/lib/recompute-kezeleoorvos', () => ({ recomputeKezeleoorvosSilent: vi.fn() }));
vi.mock('@/lib/email', () => ({
  sendAppointmentModificationNotification: vi.fn(), sendAppointmentModificationNotificationToPatient: vi.fn(),
  sendAppointmentCancellationNotification: vi.fn(), sendAppointmentCancellationNotificationToPatient: vi.fn(),
}));
vi.mock('@/lib/google-calendar', () => ({ createGoogleCalendarEvent: vi.fn(), deleteGoogleCalendarEvent: vi.fn() }));
vi.mock('@/lib/appointment-calendar-release', () => ({ releaseGoogleCalendarEventForCancelledSlot: vi.fn() }));

afterEach(async () => { vi.unstubAllGlobals(); await cleanupCreated(); });

it('saves an episode, books a shorter real slot, moves and deletes the visit with stale and overlap protection', async () => {
  const account = await createTestUser();
  const user: TestAuthUser = { ...account, role: 'fogpótlástanász' };
  const { id: patientId } = await createTestPatient();
  const { id: episodeId } = await createTestEpisode(undefined, patientId);
  const db = getDbPool();
  await db.query('UPDATE patient_episodes SET assigned_provider_id=$2 WHERE id=$1', [episodeId, user.id]);
  const api = 'http://test.local/api';
  const base = api + '/episodes/' + episodeId;
  const appointments = api + '/appointments';
  const noon = new Date().setUTCHours(12, 0, 0, 0);
  const slot = async (delta: number) => {
    const startTime = new Date(noon + delta * 60_000);
    const opening = await createTestSlot(undefined, user.id, { startTime, durationMinutes: 20, slotPurpose: 'work' });
    return { timeSlotId: opening.id, expectedSlot: { providerId: user.id, startTime: startTime.toISOString(), durationMinutes: 20 } };
  };
  const original = await slot(21 * 1440);
  const overlapping = await slot(21 * 1440 + 5);
  const next = await slot(24 * 1440);
  const read = () => loadEpisodePlan(patientId, episodeId, new AbortController().signal);
  vi.stubGlobal('fetch', async (path: string) => {
    const req = await authedRequest('http://test.local' + path, { user });
    if (path === '/api/episodes/' + episodeId + '/work-phases') {
      req.headers.set('X-Plan-Read-Only', '1');
      return board(req, { params: { id: episodeId } });
    }
    if (path.startsWith('/api/worklists/wip-next-appointments?')) return worklist(req);
    if (path.startsWith('/api/worklists/slots-for-booking?')) return slots(req);
    throw new Error('Unexpected request');
  });
  const revision = (await read()).planRevisions[episodeId];
  const response = await save(await authedRequest(base + '/visits/plan', {
    user, method: 'PATCH', body: { patientId, revision, rows: [
      { id: null, pool: 'work', name: 'Kezelés', gap: 0, minutes: 45 },
    ], remove: [] },
  }), { params: { id: episodeId } });
  expect(response.status, await response.text()).toBe(200);
  const { visits } = await read();
  expect(visits).toHaveLength(1);
  const [visit] = visits;
  expect(visit.unavailable).toBeUndefined();
  expect(visit.item?.workPhaseId).toBe(visit.phase?.id);
  const { snapshot } = await loadFlowSnapshot({
    visits, patientName: 'Teszt', treatment: 'Kezelés', providerId: user.id, loadSlots: fetchPlannerSlots,
  }, new AbortController().signal);
  expect(snapshot.steps[0].eligibleSlots).toContain(original.timeSlotId);
  const body = { patientId, episodeId, expectedVisitId: visit.id, expectedAppointmentId: null,
    workPhaseId: visit.phase?.id, pool: visit.item?.pool, stepCode: visit.item?.stepCode,
    stepSeq: visit.item?.stepSeq, createdVia: 'worklist', ...original };
  const create = async (data: object) => book(await authedRequest(appointments, { user, method: 'POST', body: data }));
  expect((await create({ ...body, expectedSlot: next.expectedSlot })).status).toBe(409);
  expect((await create({ ...body, expectedVisitId: crypto.randomUUID() })).status).toBe(409);
  const restricted = { ...user, restrictedView: true };
  expect((await book(await authedRequest(appointments, { user: restricted, method: 'POST', body }))).status).toBe(403);
  const booked = await create(body);
  const result = await booked.json();
  expect(booked.status, JSON.stringify(result)).toBe(201);
  const id = result.appointment.id;
  expect((await read()).visits[0]).toMatchObject({ status: 'booked', appointmentId: id });
  expect((await create({ patientId, ...overlapping, pool: 'work', episodeId })).status).toBe(409);
  const lookup = async () => (await db.query('SELECT xmin::text AS version, time_slot_id, start_time FROM appointments WHERE id=$1', [id])).rows[0];
  const update = async (version: string, target?: typeof next) => {
    const req = await authedRequest(appointments + '/' + id, { user, method: target ? 'PUT' : 'DELETE', body: target });
    req.headers.set('If-Match', '"' + version + '"');
    return (target ? move : cancel)(req, { params: { id } });
  };
  const before = await lookup();
  const url = appointments + '/' + id;
  expect((await move(await authedRequest(url, { user: restricted, method: 'PUT', body: next }), { params: { id } })).status).toBe(403);
  expect((await cancel(await authedRequest(url, { user: restricted, method: 'DELETE' }), { params: { id } })).status).toBe(403);
  expect((await update('stale', next)).status).toBe(409);
  expect((await update(before.version, { ...next, expectedSlot: original.expectedSlot })).status).toBe(409);
  const moved = await update(before.version, next);
  expect(moved.status, await moved.text()).toBe(200);
  const after = await lookup();
  expect(after.time_slot_id).toBe(next.timeSlotId);
  expect(after.start_time.toISOString()).toBe(next.expectedSlot.startTime);
  expect((await update(before.version)).status).toBe(409);
  const removed = await update(after.version);
  expect(removed.status, await removed.text()).toBe(200);
  const reopened = (await read()).visits[0];
  expect(reopened).toMatchObject({ status: 'open', id: visit.id });
  expect(reopened.unavailable).toBeUndefined();
  expect((await db.query("SELECT id FROM available_time_slots WHERE id=ANY($1) AND state='free'", [[original.timeSlotId, next.timeSlotId]])).rows).toHaveLength(2);
  const rebook = await create(body);
  expect(rebook.status, await rebook.text()).toBe(201);
  expect((await read()).visits[0]).toMatchObject({ status: 'booked', id: visit.id });
});

it('books a work slot directly from the calendar even without a pathway template', async () => {
  const account = await createTestUser();
  const user: TestAuthUser = { ...account, role: 'fogpótlástanász' };
  const { id: patientId } = await createTestPatient();
  const { id: episodeId } = await createTestEpisode(undefined, patientId);
  const startTime = new Date(Date.now() + 21 * 86400000);
  const slot = await createTestSlot(undefined, user.id, { startTime, durationMinutes: 20, slotPurpose: 'work' });
  const result = await book(await authedRequest('http://test.local/api/appointments', {
    user, method: 'POST', body: {
      patientId, episodeId, timeSlotId: slot.id, pool: 'work', appointmentType: 'munkafazis', createdVia: 'worklist',
      expectedSlot: { providerId: user.id, durationMinutes: 20, startTime: startTime.toISOString() },
    },
  }));
  expect(result.status, await result.text()).toBe(201);
  const stored = await getDbPool().query('SELECT episode_id, pool, time_slot_id FROM appointments WHERE patient_id=$1', [patientId]);
  expect(stored.rows).toEqual([{ episode_id: episodeId, pool: 'work', time_slot_id: slot.id }]);
});
