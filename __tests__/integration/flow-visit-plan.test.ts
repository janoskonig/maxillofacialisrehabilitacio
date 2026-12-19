import { afterEach, describe, expect, it } from 'vitest';
import { GET } from '@/app/api/episodes/[id]/work-phases/route';
import { GET as worklist } from '@/app/api/worklists/wip-next-appointments/route';
import { PATCH } from '@/app/api/episodes/[id]/visits/plan/route';
import { getDbPool } from '@/lib/db';
import { authedRequest, type TestAuthUser } from './helpers/auth';
import { cleanupCreated, createTestEpisode, createTestPatient, createTestUser } from './helpers/factories';

afterEach(cleanupCreated);

const first = { id: null, pool: 'consult', name: 'Konzultáció', gap: 0, minutes: 25 };
const second = { id: null, pool: 'work', name: 'Próba', gap: 12, minutes: 45 };
async function setup() {
  const account = await createTestUser();
  const user: TestAuthUser = { id: account.id, email: account.email, role: 'fogpótlástanász' };
  const patient = await createTestPatient();
  const { id } = await createTestEpisode(undefined, patient.id);
  const base = 'http://test.local/api/episodes/' + id;
  const read = async () => {
    const req = await authedRequest(base + '/work-phases', { user });
    req.headers.set('X-Plan-Read-Only', '1');
    const result = await GET(req, { params: { id } });
    expect(result.status).toBe(200);
    return result.json();
  };
  const save = async (revision: string, rows: unknown[], remove: string[] = [], actor = user, patientId = patient.id) =>
    PATCH(await authedRequest(base + '/visits/plan', {
      user: actor, method: 'PATCH', body: { patientId, revision, rows, remove },
    }), { params: { id } });
  return { id, user, patient, read, save };
}

describe('Treatment Flow visit plan persistence', () => {
  it('creates bookable phases for an empty episode and saves edits, reordering and explicit removals', async () => {
    const { id, user, patient, read, save } = await setup();
    const empty = await read();
    expect(empty.visits).toHaveLength(0);
    expect((await save(empty.planRevision, [first, second])).status).toBe(200);
    const created = await read();
    const [a, b] = created.visits;
    expect(created.workPhases).toMatchObject([
      { visitId: a.id, pool: 'consult', customLabel: first.name, durationMinutes: 25, status: 'pending' },
      { visitId: b.id, pool: 'work', customLabel: second.name, durationMinutes: 45, status: 'pending' },
    ]);
    const queue = await worklist(await authedRequest(
      'http://test.local/api/worklists/wip-next-appointments?readOnly=1&patientId=' + patient.id, { user }
    ));
    expect(queue.status).toBe(200);
    expect((await queue.json()).items).toEqual(expect.arrayContaining(created.workPhases.map(
      (phase: {id: string}) => expect.objectContaining({ workPhaseId: phase.id, episodeId: id, patientId: patient.id })
    )));
    expect((await save(created.planRevision, [{ id: b.id }, { id: a.id, gap: 7, minutes: 50, name: 'Kontroll' }])).status).toBe(200);
    const edited = await read();
    expect(edited.visits).toMatchObject([{ id: b.id }, { id: a.id, label: 'Kontroll', daysOffset: 7, plannedDurationMinutes: 50 }]);
    expect(edited.workPhases).toMatchObject([{ visitId: b.id, seq: 0 }, { visitId: a.id, seq: 1, durationMinutes: 50, customLabel: 'Kontroll' }]);
    expect((await save(edited.planRevision, [{ id: a.id }], [b.id])).status).toBe(200);
    const saved = await read();
    expect(saved.visits).toMatchObject([{ id: a.id, seq: 0 }]);
    expect(saved.workPhases).toMatchObject([{ visitId: a.id, seq: 0 }]);
    const changes = await getDbPool().query('SELECT change_type FROM episode_work_phase_audit WHERE episode_id = $1', [id]);
    expect(changes.rows.map(r => r.change_type)).toEqual(expect.arrayContaining(['create','visit_change','delete']));
  });

  it('serializes competing writes and rejects stale versions, mismatched patients and restricted accounts', async () => {
    const { read, save, user } = await setup();
    const { planRevision } = await read();
    expect((await save(planRevision, [first], [], { ...user, restrictedView: true })).status).toBe(403);
    expect((await save(planRevision, [first], [], user, (await createTestPatient()).id)).status).toBe(404);
    const attempts = await Promise.all([save(planRevision, [first]), save(planRevision, [second])]);
    expect(attempts.map(r => r.status).sort()).toEqual([200, 409]);
    expect((await read()).visits).toHaveLength(1);
  });

  it('edits a merged visit as a unit and rejects deletion of its clinical phases', async () => {
    const { read, save } = await setup();
    expect((await save((await read()).planRevision, [first, second])).status).toBe(200);
    const [a, b] = (await read()).workPhases;
    await getDbPool().query(
      'UPDATE episode_work_phases SET visit_id = $1, merged_into_episode_work_phase_id = $2 WHERE id = $3',
      [a.visitId, a.id, b.id]
    );
    const { planRevision } = await read();
    expect((await save(planRevision, [], [a.visitId])).status).toBe(409);
    expect((await save(planRevision, [{ id: a.visitId, name: 'Közös alkalom', minutes: 75 }])).status).toBe(200);
    const result = await read();
    expect(result.workPhases).toEqual([a, { ...b, visitId: a.visitId, mergedIntoWorkPhaseId: a.id }]);
    expect(result.visits[0]).toMatchObject({ label: 'Közös alkalom', plannedDurationMinutes: 75 });
  });

  it('rolls back earlier deletions if a later row is protected, and preserves omitted visits', async () => {
    const { read, save } = await setup();
    expect((await save((await read()).planRevision, [first, second])).status).toBe(200);
    const [a, b] = (await read()).visits;
    await getDbPool().query("UPDATE episode_work_phases SET status = 'completed', completed_at = now() WHERE visit_id = $1", [b.id]);
    const { planRevision } = await read();
    expect((await save(planRevision, [], [a.id, b.id])).status).toBe(409);
    expect((await save(planRevision, [{ id: b.id, name: 'Új név' }])).status).toBe(409);
    expect((await save(planRevision, [{ id: b.id }, { id: a.id }])).status).toBe(409);
    expect((await save(planRevision, [{ id: a.id, gap: 3 }])).status).toBe(200);
    expect((await read()).visits).toMatchObject([{ id: a.id, daysOffset: 3 }, { id: b.id }]);
  });
});
