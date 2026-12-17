import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { NextRequest } from 'next/server';
import { getDbPool } from '@/lib/db';
import { clinicDateKey } from '@/lib/datetime';
import { ohip14Questions } from '@/lib/ohip14-questions';
import { getOhipPatientContext, pendingOhipTimepoint } from '@/lib/ohip14-stage';
import { confirmOhipAnchor, getOhipAnchor } from '@/lib/ohip14-anchor';
import { clinicalCommandSchema } from '@/lib/prosthesis-lifecycle/model';
import { executeClinicalCommand } from '@/lib/prosthesis-lifecycle/service';
import { GET as exportPortal } from '@/app/api/patient-portal/my-data/export/route';
import { GET as listPortalTasks } from '@/app/api/patient-portal/tasks/route';
import { ensurePatientOhipTask } from '@/lib/ohip14-patient-tasks';
import { GET as listPortal } from '@/app/api/patient-portal/ohip14/route';
import { POST as submitPortal } from '@/app/api/patient-portal/ohip14/[timepoint]/route';
import { GET as listStaff } from '@/app/api/patients/[id]/ohip14/route';
import { POST as submitStaff } from '@/app/api/patients/[id]/ohip14/[timepoint]/route';
import { POST as confirmStaff } from '@/app/api/patients/[id]/ohip14/anchor/route';
import { authedRequest } from './helpers/auth';
import { createTestUser, createTestPatient, createTestEpisode, cleanupCreated } from './helpers/factories';

let patientId: string;
vi.mock('@/lib/patient-portal-server', () => ({ verifyPatientPortalSession: async () => patientId }));

const day = (ago: number) => clinicDateKey(new Date(Date.now() - ago * 86_400_000));
const answers = Object.fromEntries(ohip14Questions.map((q) => [`${q.id}_${q.dimension}`, 0]));
const ctx = (id: string) => getOhipPatientContext(getDbPool(), patientId, id);
const anchor = async (id: string) => getOhipAnchor(getDbPool(), patientId, await ctx(id));
const portal = (id: string, tp: string) =>
  submitPortal(
    new NextRequest(`https://test.local/api/patient-portal/ohip14/${tp}`, {
      method: 'POST',
      body: JSON.stringify({ ...answers, episodeId: id }),
    }),
    { params: { timepoint: tp } },
  );

afterEach(async () => {
  const db = getDbPool();
  await db.query('DELETE FROM user_tasks WHERE patient_id=$1', [patientId]);
  await db.query('DELETE FROM ohip14_responses WHERE patient_id=$1', [patientId]);
  await db.query('DELETE FROM stage_events WHERE patient_id=$1', [patientId]);
  await db.query('DELETE FROM prosthesis_plan_versions WHERE patient_id=$1', [patientId]);
  await db.query('DELETE FROM prosthesis_clinical_events WHERE patient_id=$1', [patientId]);
  await db.query(
    'DELETE FROM prosthesis_episode_links WHERE episode_id IN (SELECT id FROM patient_episodes WHERE patient_id=$1)',
    [patientId],
  );
  await db.query('DELETE FROM prostheses WHERE patient_id=$1', [patientId]);
  await cleanupCreated();
});

async function setup() {
  const db = getDbPool();
  const user = { ...(await createTestUser(undefined, { role: 'admin' })), role: 'admin' as const };
  const auth = { userId: user.id, email: user.email, role: user.role };
  patientId = (await createTestPatient()).id;
  const { id } = await createTestEpisode(undefined, patientId);
  const base = `https://test.local/api/patients/${patientId}/ohip14`;
  const add = async (
    role: 'definitive' | 'provisional',
    delivered: string | null,
    jaw = 'felso',
    origin: 'local' | 'external' = 'local',
  ) => {
    const { rows } = await db.query(
      `INSERT INTO prostheses(patient_id, episode_id, jaw, prosthesis_type, label, baseline, original_plan, created_by,
         origin, role, delivery_date, mapping_review_required)
       VALUES ($1,$2,$3,'fixed','Próba','{}','{}',$4,$5,$6,$7,false) RETURNING id`,
      [patientId, origin === 'local' ? id : null, jaw, user.id, origin, role, delivered],
    );
    return rows[0].id as string;
  };
  return { db, id, user, auth, base, add };
}

describe('OHIP-14 delivery and follow-up are episode scoped', () => {
  it('includes later constructions before confirmation even with an empty or outdated plan snapshot', async () => {
    const { id, add, db, auth, user } = await setup();
    const savePlan = () =>
      executeClinicalCommand(
        patientId,
        user.id,
        clinicalCommandSchema.parse({
          action: 'plan',
          episodeId: id,
          requestKey: crypto.randomUUID(),
          occurredOn: day(40),
          source: 'Vezetett vizsgálat',
          approved: false,
          narratives: { treatmentPlan: 'Mindkét állcsont ellátása' },
        }),
      );
    await savePlan();
    const upper = await add('definitive', day(35));
    expect(await anchor(id)).toMatchObject({
      status: 'ready',
      suggestedDate: day(35),
      devices: [{ id: upper }],
    });

    await add('provisional', day(2));
    const previous = await add('definitive', day(60), 'also', 'external');
    await db.query(
      "INSERT INTO prosthesis_episode_links(episode_id,prosthesis_id,purpose) VALUES ($1,$2,'repair')",
      [id, previous],
    );
    await savePlan();
    const first = await anchor(id);
    expect(first).toMatchObject({ status: 'ready', suggestedDate: day(35), devices: [{ id: upper }] });
    const lower = await add('definitive', null, 'also');
    const partial = await anchor(id);
    expect(partial).toMatchObject({
      status: 'partial',
      suggestedDate: null,
      devices: [{ id: upper }, { id: lower }],
    });
    await expect(
      confirmOhipAnchor(db, patientId, auth, {
        episodeId: id,
        deliveryDate: day(35),
        revision: first!.revision!,
      }),
    ).rejects.toMatchObject({ status: 409 });

    await db.query('UPDATE prostheses SET delivery_date=$2 WHERE id=$1', [lower, day(5)]);
    const ready = await anchor(id);
    expect(ready).toMatchObject({ status: 'ready', suggestedDate: day(5) });
    await confirmOhipAnchor(db, patientId, auth, {
      episodeId: id,
      deliveryDate: day(5),
      revision: ready!.revision!,
    });
    await add('definitive', null);
    expect(await anchor(id)).toMatchObject({
      status: 'confirmed',
      deliveryDate: day(5),
      devices: ready!.devices,
    });
  });

  it('requires all definitive deliveries for the proposed date, rechecks revisions and never restarts on additions', async () => {
    const { id, add, db, auth, user, base } = await setup();
    await add('provisional', day(1));
    expect(await anchor(id)).toMatchObject({ status: 'waiting', suggestedDate: null });
    await add('definitive', day(35));
    const lower = await add('definitive', null, 'also');
    const partial = await anchor(id);
    expect(partial).toMatchObject({ status: 'partial', suggestedDate: null });
    expect((await portal(id, 'T1')).status).toBe(403);
    const input = { episodeId: id, deliveryDate: day(5), revision: partial!.revision! };
    await expect(confirmOhipAnchor(db, patientId, auth, input)).rejects.toMatchObject({ status: 400 });
    await db.query(
      `INSERT INTO prosthesis_clinical_events(patient_id,episode_id,prosthesis_id,kind,occurred_on,
       time_precision,source,recorded_by,request_key) VALUES($1,$2,$3,'delivered',$4,'day','Karton',$5,gen_random_uuid())`,
      [patientId, id, lower, day(5), user.id],
    );
    await expect(confirmOhipAnchor(db, patientId, auth, input)).rejects.toMatchObject({ status: 409 });
    const ready = await anchor(id);
    expect(ready).toMatchObject({ status: 'ready', suggestedDate: day(5) });
    expect((await ctx(id)).deliveryDate).toBeNull();
    const response = await confirmStaff(
      await authedRequest(`${base}/anchor`, {
        method: 'POST',
        user,
        body: { ...input, revision: ready!.revision },
      }),
      { params: { id: patientId } },
    );
    expect(response.status).toBe(201);
    await add('definitive', day(0));
    expect(await anchor(id)).toMatchObject({ status: 'confirmed', deliveryDate: day(5) });
    expect(pendingOhipTimepoint(await ctx(id))).toBe('T1');
    await expect(confirmOhipAnchor(db, patientId, auth, input)).rejects.toMatchObject({ status: 409 });
  });

  it('records a justified partial exception and rejects another patient or a restricted clinician', async () => {
    const { id, add, db, auth } = await setup();
    await add('definitive', day(35));
    await add('definitive', null, 'also');
    const input = {
      episodeId: id,
      deliveryDate: day(35),
      revision: (await anchor(id))!.revision!,
      overrideReason: 'A második pótlás elmaradt.',
    };
    await expect(
      confirmOhipAnchor(db, patientId, { ...auth, restrictedView: true }, input),
    ).rejects.toMatchObject({ status: 403 });
    await expect(confirmOhipAnchor(db, (await createTestPatient()).id, auth, input)).rejects.toMatchObject({
      status: 404,
    });
    await confirmOhipAnchor(db, patientId, auth, input);
    expect(await anchor(id)).toMatchObject({
      overrideReason: input.overrideReason,
      deliveryDate: input.deliveryDate,
    });
    expect(pendingOhipTimepoint(await ctx(id))).toBe('T2');
  });

  it('preserves a started series on its original closed episode and arbitrates overlapping staff and patient submissions', async () => {
    const { id, db, user, base } = await setup();
    await db.query(
      `INSERT INTO stage_events(patient_id,episode_id,stage_code,at) VALUES
      ($1,$2,'STAGE_6',now()-interval '35 days'), ($1,$2,'STAGE_6',now()-interval '3 days')`,
      [patientId, id],
    );
    await db.query(
      `INSERT INTO ohip14_responses(patient_id, episode_id, timepoint, completed_at)
      VALUES ($1,$2,'T1',now()-interval '34 days'), ($1,NULL,'T2',now())`,
      [patientId, id],
    );
    await db.query("UPDATE patient_episodes SET status='closed',closed_at=now() WHERE id=$1", [id]);
    const newer = await createTestEpisode(undefined, patientId);
    // Re-run the idempotent data step against a pre-migration series in the disposable test DB.
    const migration = readFileSync('database/migrations/131_ohip_episode_anchor.sql', 'utf8');
    const backfill = migration.slice(migration.indexOf('WITH started'), migration.indexOf('DROP TRIGGER'));
    await db.query(backfill);
    await db.query(backfill);
    expect(await anchor(id)).toMatchObject({ status: 'legacy', deliveryDate: day(35) });
    const result = await listPortal(new NextRequest('https://test.local/api/patient-portal/ohip14'));
    const data = await result.json();
    expect(data.context).toBeNull();
    expect(data.choices).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ episodeId: newer.id, timepoint: 'T0' }),
        expect.objectContaining({ episodeId: id, timepoint: 'T2' }),
      ]),
    );
    const taskRequest = () => listPortalTasks(new NextRequest('https://test.local/api/patient-portal/tasks'));
    expect((await (await taskRequest()).json()).items).toHaveLength(2);
    await db.query('UPDATE patients SET kerdoiv_emlekezteto_tiltva=true WHERE id=$1', [patientId]);
    expect((await (await taskRequest()).json()).items).toHaveLength(0);
    const voluntary = await listPortal(
      new NextRequest(`https://test.local/api/patient-portal/ohip14?episodeId=${id}`),
    );
    expect((await voluntary.json()).context).toMatchObject({ episodeId: id, pendingTimepoint: 'T2' });
    await db.query('UPDATE patients SET kerdoiv_emlekezteto_tiltva=false WHERE id=$1', [patientId]);
    expect(await ensurePatientOhipTask(db, patientId, 'T0', newer.id)).toBe(true);
    expect(await ensurePatientOhipTask(db, patientId, 'T2', id)).toBe(true);
    expect(await ensurePatientOhipTask(db, patientId, 'T2', id)).toBe(false);
    expect((await portal(id, 'T0')).status).toBe(403);
    expect((await portal(newer.id, 'T2')).status).toBe(403);
    expect(
      (await portal((await createTestEpisode(undefined, (await createTestPatient()).id)).id, 'T0')).status,
    ).toBe(404);
    const staffRequest = await authedRequest(`${base}/T2`, {
      user,
      method: 'POST',
      body: { ...answers, episodeId: id },
    });
    const concurrent = await Promise.all([
      submitStaff(staffRequest, { params: { id: patientId, timepoint: 'T2' } }),
      portal(id, 'T2'),
    ]);
    expect(concurrent.map((r) => r.status).sort()).toEqual([201, 409]);
    const read = await listStaff(await authedRequest(`${base}?episodeId=${id}`, { user }), {
      params: { id: patientId },
    });
    const saved = await read.json();
    expect(saved.responses).toHaveLength(2);
    expect(saved.responses[1]).toMatchObject({ timepoint: 'T2', episodeId: id, totalScore: 0 });
    expect(pendingOhipTimepoint(await ctx(newer.id))).toBe('T0');
    expect((await ctx(id)).episodeStatus).toBe('closed');
    const tasks = await db.query(
      `SELECT metadata->>'episodeId' AS id, status FROM user_tasks WHERE patient_id=$1 ORDER BY status`,
      [patientId],
    );
    expect(tasks.rows).toEqual([
      { id, status: 'done' },
      { id: newer.id, status: 'open' },
    ]);
    const exported = await exportPortal(
      new NextRequest('https://test.local/api/patient-portal/my-data/export'),
    );
    expect(exported.status).toBe(200);
    const { ohip14Responses } = await exported.json();
    expect(ohip14Responses).toHaveLength(3);
    expect(ohip14Responses).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ episode_id: id, followup_start_date: day(35), total_score: 0 }),
        expect.objectContaining({ episode_id: null, followup_start_date: null }),
      ]),
    );
  });
});
