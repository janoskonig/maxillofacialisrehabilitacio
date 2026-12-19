import { describe, it, expect } from 'vitest';
import { getDbPool } from '@/lib/db';
import { createTestPatient, createTestEpisode, createTestUser } from './helpers/factories';
import { initialPacket, commandSchema, type Workspace } from '@/lib/episode-clinical/guide-data';
import { loadGuided, saveGuided } from '@/lib/episode-clinical/guide-service';
import { executeClinicalCommand, loadClinicalWorkspace } from '@/lib/prosthesis-lifecycle/service';
import { clinicalCommandSchema } from '@/lib/prosthesis-lifecycle/model';
import { copyItem, decide } from '@/lib/episode-clinical/guide-data';
import { GET, POST } from '@/app/api/patients/[id]/episodes/[episodeId]/clinical/route';
import { authedRequest } from './helpers/auth';
import { GET as completeness } from '@/app/api/patients/[id]/completeness/route';
import { fdi } from '@/lib/episode-clinical/guide';

async function setup() {
  const db = getDbPool(),
    u = await createTestUser(undefined, { role: 'admin' }),
    p = await createTestPatient(),
    e = await createTestEpisode(undefined, p.id);
  await db.query('UPDATE patient_episodes SET chief_complaint=NULL,reason=NULL WHERE id=$1', [e.id]);
  const load = async () => (await loadGuided(p.id, e.id)) as Workspace;
  const payload = initialPacket(await load());
  const id = crypto.randomUUID();
  const command = (action: string, version = 0) =>
    commandSchema.parse({ action, version, payload, id, requestKey: crypto.randomUUID() });
  const save = (c: ReturnType<typeof command>) => saveGuided(p.id, e.id, u.id, c);
  const plan = (treatmentPlan: string) => executeClinicalCommand(p.id, u.id, clinicalCommandSchema.parse({
    action: 'plan', episodeId: e.id, requestKey: crypto.randomUUID(), occurredOn: payload.day,
    source: 'Treatment Flow', approved: false, narratives: { treatmentPlan },
  }));
  return { load, command, save, plan, db, p, e, payload, u };
}
describe('Guided clinical transaction', () => {
  it('retains the original oncology record, derives totals, and exposes only finalized allergies to clinicians', async () => {
    const { p, u, save, command, payload, load } = await setup();
    const header = async (role: 'admin' | 'technikus', restrictedView = false) => {
      const req = await authedRequest('http://test.local/api/patients/' + p.id + '/completeness', {
        method: 'GET', user: { id: u.id, email: u.email, role, restrictedView },
      });
      const res = await completeness(req, { params: { id: p.id } });
      expect(res.status).toBe(200);
      return (await res.json()).allergy;
    };
    const g = payload.guide;
    g.reason = 'onkológiai kezelés utáni állapot';
    g.fields = {
      complaint: 'Pótlás', diagnosis: 'Hiány', anticoagulant: 'Igen', site: 'Szájfenék',
      operation: 'Igen', irradiation: 'Nem', alcohol: 'Hetente', alcoholLitres: '999',
    };
    g.rows.drinks = [{ id: crypto.randomUUID(), kind: 'beer', count: '2', ml: '500', abv: '5', period: 'week' }];
    g.rows.allergies = [
      { id: crypto.randomUUID(), name: 'Penicillin', reaction: 'Urticaria', status: 'Igazolt' },
      { id: crypto.randomUUID(), name: 'Nikkel', reaction: '', status: 'Gyanú' },
    ];
    g.rows.bloodThinners = [{ id: crypto.randomUUID(), name: 'Minta', route: 'Per os' }];
    g.rows.tnm = [{ id: crypto.randomUUID(), original: 'pT2 pN2b cM0', T: 'T3', TPrefix: 'p' }];
    g.rows.surgeries = [{ id: crypto.randomUUID(), category: 'oncology', procedure: 'Minta műtét', day: '2021' }];
    for (const n of fdi) g.teeth[n] = { status: 'sound', reason: '' };
    await save(command('draft'));
    expect(await header('admin')).toBeUndefined();
    await save(command('final', 1));
    const { content } = (await load()).current!;
    expect(content.guided!.fields).toMatchObject({ allergy: 'Igazolt', alcoholLitres: '2.6', drug: 'Minta (Per os)' });
    expect(content.guided!.rows.tnm[0]).toMatchObject({ original: 'pT2 pN2b cM0', T: 'T3' });
    expect(content.surgeries).toHaveLength(1);
    const warning = await header('admin');
    expect(warning.detail).toContain('Nikkel');
    expect(warning.detail).toContain('Urticaria');
    expect(await header('technikus')).toBeUndefined();
    expect(await header('admin', true)).toBeUndefined();
  });
  it('requires a refreshed closure after a concurrent draft and leaves the reviewed draft readable', async () => {
    const { command, save, load, e, p, payload, u } = await setup();
    const preview = async () => (await loadClinicalWorkspace(p.id)).closurePreviews[e.id];
    const close = (revision: string) =>
      executeClinicalCommand(
        p.id,
        u.id,
        clinicalCommandSchema.parse({
          action: 'close_episode',
          source: 'Orvosi lezárás',
          occurredOn: payload.day,
          episodeId: e.id,
          revision,
          requestKey: crypto.randomUUID(),
          confirmed: true,
          outcome: 'failed',
          goals: [{ kind: 'episode', id: e.id, fulfilled: false, reason: 'patient_choice' }],
        }),
      );
    const first = await preview();
    payload.guide.fields.complaint = 'Félbehagyott vizsgálat';
    await save(command('draft'));
    await expect(close(first.revision)).rejects.toMatchObject({ status: 409 });
    const current = await preview();
    expect(current.draftVersion).toBe(1);
    await close(current.revision);
    expect((await load()).guidedContext.draft?.payload.guide.fields.complaint).toBe('Félbehagyott vizsgálat');
    await expect(save(command('draft', 1))).rejects.toMatchObject({ status: 409 });
  });
  it('serializes competing writes, rejects incomplete final and never reroutes a closed draft', async () => {
    const { command, save, load, db, e, p } = await setup();
    const c = command('draft'),
      ack = await save(c);
    expect((await save(c)).version).toBe(ack.version);
    await expect(save(command('final', 1))).rejects.toMatchObject({ status: 400 });
    expect((await load()).guidedContext.draft?.version).toBe(1);
    const two = await Promise.allSettled([save(command('draft', 1)), save(command('draft', 1))]);
    expect(two.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    await db.query("UPDATE patient_episodes SET status='closed',closed_at=now() WHERE id=$1", [e.id]);
    const next = await createTestEpisode(undefined, p.id);
    await expect(save(command('draft', 2))).rejects.toMatchObject({ status: 409 });
    expect(((await loadGuided(p.id, next.id)) as Workspace).guidedContext.draft).toBeNull();
  });
  it('records 32 explicit positions without publishing any client-supplied plan or steps', async () => {
    const { command, save, load, payload, db, e } = await setup(),
      g = payload.guide;
    g.reason = 'traumás sérülés';
    g.fields = { complaint: 'Fogpótlás', diagnosis: 'Hiány', anticoagulant: 'Nem', allergy: 'Nem ismert' };
    payload.planVersion = 999;
    g.plan = 'Téves terv';
    g.steps = [
      { id: crypto.randomUUID(), label: 'Alsó részleges lemez', prosthesisId: crypto.randomUUID(), tooth: '', wait: '' },
    ];
    g.copies.plan = { source: crypto.randomUUID(), decision: 'pending' };
    for (const n of fdi) g.teeth[n] = { status: 'sound', reason: '' };
    const c = command('final'),
      ack = await save(c);
    expect((await save(c)).reviewId).toBe(ack.reviewId);
    const w = await load();
    expect(w.current?.id).toBe(ack.reviewId);
    expect(w.current?.content.guided).toMatchObject({ plan: '', steps: [], planAccepted: false });
    expect(w.current?.content.guided?.copies.plan).toBeUndefined();
    expect(w.current?.content.guided?.legacyPlanDraft).toBeUndefined();
    expect((await db.query('SELECT id FROM prosthesis_plan_versions WHERE episode_id=$1', [e.id])).rowCount).toBe(0);
    expect(w.guidedContext.draft).toBeNull();
    expect(w.current?.content.dental?.meglevoFogak?.['11']).toMatchObject({ base: 'sound' });
    payload.expectedVersion = 1;
    g.supersedesReviewId = ack.reviewId;
    g.fields.diagnosis = 'Pontosítás';
    await save({ ...command('final'), id: crypto.randomUUID() });
    const after = await load();
    expect(after.history).toHaveLength(2);
    expect(after.guidedContext.reviews).toHaveLength(1);
    expect((await db.query('SELECT id FROM clinical_visits WHERE episode_id=$1', [e.id])).rows).toHaveLength(
      1,
    );
  });
  it('snapshots the current plan at finalization and preserves that version across exam corrections', async () => {
    const { command, save, plan, load, payload, db, e } = await setup();
    const g = payload.guide;
    g.kind = 'control';
    g.reason = 'traumás sérülés';
    g.fields.changes = 'Javult';
    await save(command('draft'));
    const first = await plan('Terv a vizsgálatkor');
    payload.planVersion = 0;
    const initial = await save(command('final', 1));
    expect((await load()).current?.content.guided?.plan).toBe('Terv a vizsgálatkor');
    await plan('Újabb terv');
    payload.expectedVersion = 1;
    g.supersedesReviewId = initial.reviewId;
    g.plan = 'A javítás ne módosítsa a tervet';
    g.fields.changes = 'Pontosított lelet';
    const corrected = await save({ ...command('final'), id: crypto.randomUUID() });
    expect((await load()).current?.content.guided?.plan).toBe('Terv a vizsgálatkor');
    const links = await db.query('SELECT plan_id FROM clinical_review_links WHERE review_id=ANY($1::uuid[])',
      [[initial.reviewId, corrected.reviewId]]);
    expect(links.rows.map(row => row.plan_id)).toEqual([first.id, first.id]);
    expect((await db.query('SELECT treatment_plan FROM patient_episodes WHERE id=$1', [e.id])).rows[0].treatment_plan).toBe('Újabb terv');
    expect((await db.query('SELECT id FROM prosthesis_plan_versions WHERE episode_id=$1', [e.id])).rowCount).toBe(2);
  });

  it('resumes pre-Flow drafts without adopting pending copies or a future plan on a backdated exam', async () => {
    const { command, save, plan, load, payload, db, e, p, u } = await setup();
    await plan('Későbbi terv');
    const old = command('draft');
    const previous = old.payload;
    previous.day = new Date(Date.parse(payload.day) - 86400000).toISOString().slice(0, 10);
    previous.planVersion = 0;
    previous.guide.kind = 'control';
    previous.guide.reason = 'traumás sérülés';
    previous.guide.fields.changes = 'Rögzített változás';
    previous.guide.plan = 'Félbehagyott terv';
    previous.guide.steps = [{ id: crypto.randomUUID(), label: '', tooth: '', wait: '?', prosthesisId: crypto.randomUUID() }];
    previous.guide.copies.plan = { source: crypto.randomUUID(), decision: 'pending' };
    await db.query(
      'INSERT INTO exam_drafts(id, patient_id, episode_id, version, payload, recorded_by) VALUES($1,$2,$3,1,$4,$5)',
      [old.id, p.id, e.id, JSON.stringify(previous), u.id],
    );
    const restored = (await load()).guidedContext.draft!.payload;
    expect(restored.guide.legacyPlanDraft).toMatchObject({
      plan: previous.guide.plan, steps: previous.guide.steps, copy: previous.guide.copies.plan,
    });
    expect(restored.guide.copies.plan).toBeUndefined();
    await save({ ...command('draft', 1), payload: restored });
    delete restored.guide.legacyPlanDraft;
    const ack = await save({ ...command('final', 2), payload: restored });
    const final = (await load()).current!.content.guided!;
    expect(final.plan).toBe('');
    expect(final.legacyPlanDraft?.plan).toBe('Félbehagyott terv');
    expect((await db.query('SELECT plan_id FROM clinical_review_links WHERE review_id=$1', [ack.reviewId])).rows[0].plan_id).toBeNull();
    expect((await db.query('SELECT id FROM prosthesis_plan_versions WHERE episode_id=$1', [e.id])).rowCount).toBe(1);
  });

  it('blocks an intervention with another patient’s device and an unknown source', async () => {
    const { save, command, payload } = await setup(),
      g = payload.guide;
    g.kind = 'treatment';
    g.interventions = [
      {
        id: crypto.randomUUID(),
        procedure: 'Igazítás',
        prosthesisId: crypto.randomUUID(),
        result: '',
        note: '',
      },
    ];
    await expect(save(command('draft'))).rejects.toMatchObject({ status: 409 });
    g.interventions = [];
    g.copies.allergy = { source: crypto.randomUUID(), decision: 'confirmed' };
    await expect(save(command('draft'))).rejects.toMatchObject({ status: 409 });
  });
  it('restores a draft via the authenticated route and rejects an invalid final without a visit', async () => {
    const { u, p, e, command, db } = await setup();
    const request = (method: string, body?: unknown) =>
      authedRequest('http://test.local/api/patients/' + p.id + '/episodes/' + e.id + '/clinical', {
        method,
        user: { id: u.id, email: u.email, role: 'admin' },
        body,
      });
    const params = { id: p.id, episodeId: e.id };
    expect((await POST(await request('POST', command('draft')), { params })).status).toBe(200);
    const fromServer = await (await GET(await request('GET'), { params })).json();
    expect(fromServer.guidedContext.draft.version).toBe(1);
    expect((await POST(await request('POST', command('final', 1)), { params })).status).toBe(400);
    expect((await db.query('SELECT id FROM clinical_visits WHERE episode_id=$1', [e.id])).rowCount).toBe(0);
  });
  it('keeps prior findings when only one tooth changes, even with an unchanged assessment of the history', async () => {
    const { p, load, save, command, payload } = await setup(),
      g = payload.guide;
    g.reason = 'traumás sérülés';
    g.fields = { complaint: 'Pótlás', diagnosis: 'Hiány', anticoagulant: 'Nem', allergy: 'Gyanú' };
    for (const n of fdi) g.teeth[n] = { status: 'sound', reason: '' };
    const ack = await save(command('final')),
      w = await load();
    const next = initialPacket(w, 'control');
    next.guide = copyItem(next.guide, w.current!.content.guided!, ack.reviewId, 'allergy');
    next.guide.unchanged = true;
    const draft = { ...command('draft'), id: crypto.randomUUID(), payload: next };
    await save(draft);
    next.guide.teeth['11'] = { status: 'filled', reason: '' };
    const final = { ...draft, version: 1, action: 'final' as const, requestKey: crypto.randomUUID() };
    await expect(save(final)).rejects.toMatchObject({ status: 400 });
    next.guide = decide(next.guide, 'allergy', 'confirmed');
    await save(final);
    const c = await loadClinicalWorkspace(p.id);
    expect(c.actual.teeth['11']).toMatchObject({ base: 'filled' });
    expect(c.actual.teeth['12']).toMatchObject({ base: 'sound' });
    expect((await load()).current?.content.guided?.copies.allergy).toMatchObject({
      decision: 'confirmed',
      source: ack.reviewId,
      value: 'Gyanú',
    });
  });
  it('can document two devices or procedures on one visit, and the same request cannot create another visit', async () => {
    const { db, e, command, save, payload } = await setup(),
      g = payload.guide;
    g.kind = 'treatment';
    g.reason = 'MRONJ';
    g.interventions = ['Felső lenyomat', 'Alsó igazítás'].map((procedure) => ({
      id: crypto.randomUUID(),
      procedure,
      prosthesisId: null,
      result: 'Elvégezve',
      note: '',
    }));
    const c = command('final');
    await Promise.all([save(c), save(c)]);
    const result = await db.query(
      'SELECT v.id,i.id FROM clinical_visits v JOIN clinical_exams x ON v.id=x.visit_id JOIN clinical_interventions i ON i.review_id=x.current_review_id WHERE v.episode_id=$1',
      [e.id],
    );
    expect(result.rowCount).toBe(2);
    expect((await db.query('SELECT id FROM clinical_visits WHERE episode_id=$1', [e.id])).rowCount).toBe(1);
  });
});
