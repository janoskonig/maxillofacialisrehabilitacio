import { afterEach, describe, expect, it } from 'vitest';
import { GET } from '@/app/api/episodes/[id]/work-phases/route';
import { GET as worklist } from '@/app/api/worklists/wip-next-appointments/route';
import { PATCH } from '@/app/api/episodes/[id]/visits/plan/route';
import { getDbPool } from '@/lib/db';
import { authedRequest, type TestAuthUser } from './helpers/auth';
import { cleanupCreated, createTestEpisode, createTestPatient, createTestUser } from './helpers/factories';
import {
  cleanupCreatedWp07, createWp07ToothTreatment, createWp07ToothTreatmentCatalogEntry,
} from './helpers/factories-wp07';

const deviceIds: string[] = [];
afterEach(async () => {
  if (deviceIds.length) {
    const db = getDbPool();
    await db.query('DELETE FROM work_phase_prostheses WHERE prosthesis_id=ANY($1::uuid[])', [deviceIds]);
    await db.query('DELETE FROM episode_prosthesis_goals WHERE definitive_prosthesis_id=ANY($1::uuid[])', [deviceIds]);
    await db.query('DELETE FROM prosthesis_episode_links WHERE prosthesis_id=ANY($1::uuid[])', [deviceIds]);
    await db.query('DELETE FROM prostheses WHERE id=ANY($1::uuid[])', [deviceIds]);
    deviceIds.length = 0;
  }
  await cleanupCreatedWp07();
  await cleanupCreated();
});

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
  const device = async (jaw: 'felso' | 'also', unverified = false) => {
    const result = await getDbPool().query(
      `INSERT INTO prostheses(patient_id,episode_id,jaw,prosthesis_type,label,baseline,original_plan,created_by,origin,role,mapping_review_required)
       VALUES($1,$2,$3,'fixed','Próba','{}','{}',$4,'local','definitive',$5) RETURNING id`,
      [patient.id, id, jaw, user.id, unverified],
    );
    const value = result.rows[0].id as string;
    deviceIds.push(value);
    return value;
  };
  return { id, user, patient, read, save, device };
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

  it('allows referring doctors to edit timing but not to write, clear or remove clinical scope', async () => {
    const { read, save } = await setup();
    const account = await createTestUser(undefined, { role: 'beutalo_orvos' });
    const referrer: TestAuthUser = { id: account.id, email: account.email, role: 'beutalo_orvos' };
    const initial = await read();
    const scoped = { ...first, teeth: ['11'] };
    expect((await save(initial.planRevision, [scoped], [], referrer)).status).toBe(403);
    expect((await save(initial.planRevision, [scoped])).status).toBe(200);
    const { planRevision, visits: [visit] } = await read();
    expect((await save(planRevision, [{ id: visit.id, teeth: [] }], [], referrer)).status).toBe(403);
    expect((await save(planRevision, [{ id: visit.id, prosthesisIds: [] }], [], referrer)).status).toBe(403);
    expect((await save(planRevision, [], [visit.id], referrer)).status).toBe(403);
    expect((await save(planRevision, [{ id: visit.id, gap: 5 }], [], referrer)).status).toBe(200);
    expect((await read()).workPhases[0]).toMatchObject({ teeth: ['11'], clinicalScope: 'review' });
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
    expect((await save(planRevision, [{ id: a.visitId, teeth: ['11'] }])).status).toBe(409);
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
    expect((await save(planRevision, [{ id: b.id, prosthesisIds: [] }])).status).toBe(409);
    expect((await save(planRevision, [{ id: b.id }, { id: a.id }])).status).toBe(409);
    expect((await save(planRevision, [{ id: a.id, gap: 3 }])).status).toBe(200);
    expect((await read()).visits).toMatchObject([{ id: a.id, daysOffset: 3 }, { id: b.id }]);
  });

  it('saves teeth and clinical goal links independently, preserving unresolved work until an explicit selection', async () => {
    const { id, user, patient, device, read, save } = await setup();
    const db = getDbPool();
    const upper = await device('felso');
    const lower = await device('also');
    const goal = (await db.query(
      `INSERT INTO episode_prosthesis_goals(patient_id,episode_id,jaw,definitive_prosthesis_id,created_by)
       VALUES($1,$2,'felso',$3,$4) RETURNING id`, [patient.id, id, upper, user.id],
    )).rows[0].id;
    const start = await read();
    expect((await save(start.planRevision, [
      { ...first, teeth: ['22', '11'], prosthesisIds: [lower, upper] }, { ...second, teeth: ['31'] },
    ])).status).toBe(200);
    const created = await read();
    const [a, b] = created.workPhases;
    expect(a).toMatchObject({
      clinicalScope: 'prosthesis', teeth: ['11', '22'], prosthesisIds: [upper, lower].sort(), repairCaseId: null,
    });
    expect(b).toMatchObject({ clinicalScope: 'review', teeth: ['31'], prosthesisIds: [] });
    const links = await db.query('SELECT prosthesis_id,goal_id FROM work_phase_prostheses WHERE work_phase_id=$1', [a.id]);
    expect(links.rows).toEqual(expect.arrayContaining([
      { prosthesis_id: upper, goal_id: goal }, { prosthesis_id: lower, goal_id: null },
    ]));
    expect((await save(created.planRevision, [{ id: a.visitId, teeth: ['12'] }])).status).toBe(200);
    const edited = await read();
    expect(edited.workPhases[0]).toMatchObject({ teeth: ['12'], prosthesisIds: a.prosthesisIds });
    expect((await save(created.planRevision, [{ id: a.visitId, teeth: [] }])).status).toBe(409);
    expect((await save(edited.planRevision, [{ id: a.visitId, prosthesisIds: [] }, { id: b.visitId, teeth: [] }])).status).toBe(200);
    const cleared = await read();
    expect(cleared.workPhases).toMatchObject([
      { clinicalScope: 'episode', teeth: ['12'], prosthesisIds: [] },
      { clinicalScope: 'review', teeth: [], prosthesisIds: [] },
    ]);
    expect((await save(edited.planRevision, [{ id: a.visitId, prosthesisIds: [upper] }])).status).toBe(409);
    expect((await save(cleared.planRevision, [{ id: b.visitId, prosthesisIds: [lower] }])).status).toBe(200);
    expect((await read()).workPhases[1]).toMatchObject({ clinicalScope: 'prosthesis', prosthesisIds: [lower] });
    expect((await db.query("SELECT id FROM episode_work_phase_audit WHERE episode_id=$1 AND change_type='scope_change'", [id])).rowCount).toBeGreaterThan(0);
  });

  it('rejects invalid FDI, duplicate, foreign or unverified devices without partial writes', async () => {
    const own = await setup();
    const foreign = await setup();
    const unverified = await own.device('felso', true);
    const other = await foreign.device('felso');
    const { planRevision } = await own.read();
    for (const bad of [{ teeth: ['19'] }, { teeth: [11] }, { teeth: ['11', '11'] }, { prosthesisIds: [other, other] }]) {
      expect((await own.save(planRevision, [{ ...first, ...bad }])).status).toBe(400);
    }
    for (const value of [unverified, other, crypto.randomUUID()]) {
      expect((await own.save(planRevision, [first, { ...second, teeth: ['11'], prosthesisIds: [value] }])).status).toBe(409);
    }
    expect((await own.read()).visits).toHaveLength(0);
  });

  it('protects jaw constraints and phases belonging to a tooth treatment', async () => {
    const { read, save, patient, id, device } = await setup();
    const db = getDbPool();
    const lower = await device('also');
    expect((await save((await read()).planRevision, [first])).status).toBe(200);
    const [phase] = (await read()).workPhases;
    await db.query("UPDATE episode_work_phases SET jaw='felso' WHERE id=$1", [phase.id]);
    const visit = { id: phase.visitId };
    const before = await read();
    expect((await save(before.planRevision, [{ ...visit, teeth: ['31'] }])).status).toBe(400);
    expect((await save(before.planRevision, [{ ...visit, prosthesisIds: [lower] }])).status).toBe(409);
    const catalog = await createWp07ToothTreatmentCatalogEntry();
    const treatment = await createWp07ToothTreatment(undefined, patient.id, id, catalog.code);
    await db.query('UPDATE episode_work_phases SET tooth_treatment_id=$2 WHERE id=$1', [phase.id, treatment.id]);
    expect((await save((await read()).planRevision, [{ ...visit, teeth: ['11'] }])).status).toBe(409);
    expect((await read()).workPhases[0]).toMatchObject({ teeth: [], prosthesisIds: [], toothTreatmentId: treatment.id });
  });
});
