import { it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { getDbPool } from '@/lib/db';
import {
  createTestAppointment,
  createTestEpisode,
  createTestPatient,
  createTestSlot,
  createTestUser,
  createTestWorkPhase,
} from './helpers/factories';
import { withRollback } from './helpers/db';
import { collectSources, releaseCatalog } from '@/lib/episode-source-ledger/catalog';
import { inventoryPatient, listSourceReviews, recordSourceChoice } from '@/lib/episode-source-ledger/service';

it('matches individual classification and fingerprints across owners in a release batch', async () => {
  await withRollback(async db => {
    const a = await createTestPatient(db);
    const b = await createTestPatient(db);
    await createTestEpisode(db, a.id);
    await createTestEpisode(db, b.id, { status: 'closed' });
    const actor = await createTestUser(db, { role: 'admin' });
    const slot = await createTestSlot(db, actor.id);
    await createTestAppointment(db, { patientId: a.id, timeSlotId: slot.id });
    await db.query("SET LOCAL TIME ZONE 'UTC'; SET LOCAL jit = off");
    const batch = await db.query(releaseCatalog + ' WHERE release_owner.id = ANY($1::uuid[])', [[a.id, b.id]]);
    for (const owner of [a, b]) {
      const expected = (await collectSources(db, owner.id)).map(({ preview, review_episode_id, ...row }) => ({
        patient_id: owner.id, ...row,
      }));
      expect(expected.length).toBeGreaterThan(0);
      const actual = batch.rows.filter(x => x.patient_id === owner.id);
      expect(actual.length).toBe(expected.length);
      expect(actual).toEqual(expect.arrayContaining(expected));
    }
  });
});

it('keeps an unassigned appointment separate when a reciprocal phase identifies a candidate', async () => {
  await withRollback(async (db) => {
    const patient = await createTestPatient(db);
    const actor = await createTestUser(db, { role: 'admin' });
    const own = await createTestEpisode(db, patient.id);
    const older = await createTestEpisode(db, patient.id, { status: 'closed' });
    const phase = await createTestWorkPhase(db, own.id);
    const slot = await createTestSlot(db, actor.id);
    const appt = await createTestAppointment(db, {
      patientId: patient.id,
      timeSlotId: slot.id,
      workPhaseId: phase.id,
    });
    expect((await inventoryPatient(db, patient.id)).invalid).toBe(1);
    await db.query('UPDATE episode_work_phases SET appointment_id=$1 WHERE id=$2', [appt.id, phase.id]);
    const batch = await inventoryPatient(db, patient.id, randomUUID());
    expect(batch.invalid).toBe(0);
    const { items } = await listSourceReviews(db, patient.id);
    const review = items.find((s) => s.source_table === 'appointments')!;
    expect(review).toMatchObject({
      issue: 'appointment_phase_unassigned',
      original_episode_id: null,
      episodeId: null,
      review_episode_id: own.id,
      decision: 'review',
    });
    const command = {
      requestKey: randomUUID(),
      sourceId: review.id,
      expectedDecisionId: review.decisionId,
      reason: 'Ellenőrzött időpont',
      decision: 'linked' as const,
      episodeId: older.id,
    };
    await expect(recordSourceChoice(db, patient.id, actor.id, command)).rejects.toMatchObject({
      status: 409,
    });
    await recordSourceChoice(db, patient.id, actor.id, { ...command, episodeId: own.id });
    expect(
      (await db.query('SELECT episode_id FROM appointments WHERE id=$1', [appt.id])).rows[0].episode_id,
    ).toBeNull();
    expect((await inventoryPatient(db, patient.id, randomUUID())).created).toBe(0);
    await db.query('UPDATE appointments SET episode_id=$1 WHERE id=$2', [older.id, appt.id]);
    expect((await inventoryPatient(db, patient.id)).invalid).toBe(2);
    const other = await createTestPatient(db);
    await db.query('UPDATE appointments SET episode_id=NULL,patient_id=$1 WHERE id=$2', [other.id, appt.id]);
    const foreign = (await collectSources(db, other.id)).find((s) => s.source_table === 'appointments');
    expect(foreign).toMatchObject({
      classification: 'invalid',
      original_episode_id: null,
      review_episode_id: null,
    });
    expect((await inventoryPatient(db, patient.id)).invalid).toBe(1);
  });
});

it('inventories references once, quarantines ownership errors and preserves manual decisions across retries', async () => {
  const db = await getDbPool().connect();
  try {
    await db.query('BEGIN');
    const p = await createTestPatient(db),
      other = await createTestPatient(db);
    const ep = await createTestEpisode(db, p.id),
      foreign = await createTestEpisode(db, other.id);
    const actor = await createTestUser(db, { role: 'admin' });
    await db.query(
      `INSERT INTO ohip14_responses(patient_id,episode_id,timepoint) VALUES($1,NULL,'T1'),($1,$2,'T2'),($1,$3,'T0')`,
      [p.id, foreign.id, ep.id],
    );
    await db.query(
      `INSERT INTO patient_anamnesis(patient_id,diagnozis) VALUES($1,'Korábbi adat')
       ON CONFLICT(patient_id) DO UPDATE SET diagnozis=EXCLUDED.diagnozis`,
      [p.id],
    );
    await db.query(
      `INSERT INTO patient_chart_revisions(patient_id,request_key,kind,command,recorded_by)
       VALUES($1,gen_random_uuid(),'history','{"kind":"history","summary":"Leírás"}',$2)`,
      [p.id, actor.id],
    );
    const event = (
      await db.query(
        `INSERT INTO prosthesis_clinical_events(patient_id,episode_id,kind,occurred_on,
      time_precision,source,recorded_by,request_key) VALUES($1,$2,'review',CURRENT_DATE,'day','Karton',$3,gen_random_uuid()) RETURNING id`,
        [p.id, ep.id, actor.id],
      )
    ).rows[0];
    await db.query(
      `INSERT INTO episode_clinical_reviews(patient_id,episode_id,version,event_id,effective_on,source,content,recorded_by)
      VALUES($1,$2,1,$3,CURRENT_DATE,'Karton','{"legacy":true}',$4)`,
      [p.id, ep.id, event.id, actor.id],
    );
    await db.query(
      `INSERT INTO prostheses(patient_id,episode_id,jaw,prosthesis_type,label,baseline,original_plan,created_by,origin,role)
      VALUES($1,$2,'felso','fixed','Ellenőrizendő','{}','{}',$3,'local','definitive')`,
      [p.id, ep.id, actor.id],
    );
    const preview = await inventoryPatient(db, p.id);
    expect(preview.created).toBe(0);
    expect(preview.invalid).toBe(1);
    expect(preview.review).toBeGreaterThan(0);
    expect(preview.retained).toBeGreaterThan(0);
    expect(preview.proven).toBeGreaterThan(0);
    const first = await inventoryPatient(db, p.id, randomUUID());
    expect(first.fingerprint).toBe(preview.fingerprint);
    expect(first.created).toBe(first.total);
    const { items } = await listSourceReviews(db, p.id);
    expect(items.some((i) => i.original_episode_id === foreign.id)).toBe(false);
    expect(items.some((i) => i.source_table === 'prostheses' && i.issue === 'device_uncertain')).toBe(true);
    expect(
      items.some((i) => i.source_table === 'patient_chart_revisions' && i.classification === 'retained'),
    ).toBe(true);
    const original = await db.query(
      `SELECT s.classification,r.content FROM episode_source_inventory s
      JOIN episode_clinical_reviews r ON s.source_key=r.id::text AND s.patient_id=r.patient_id
      WHERE s.patient_id=$1 AND s.source_table='episode_clinical_reviews'`,
      [p.id],
    );
    expect(original.rows).toEqual([{ classification: 'proven', content: { legacy: true } }]);
    expect((await db.query('SELECT 1 FROM clinical_visits WHERE patient_id=$1', [p.id])).rowCount).toBe(0);
    const row = items.find((i) => i.field_path === 'diagnozis')!;
    const cmd = {
      requestKey: randomUUID(),
      sourceId: row.id,
      expectedDecisionId: row.decisionId,
      decision: 'linked' as const,
      reason: 'Ellenőrzött hivatkozás',
      episodeId: ep.id,
    };
    await expect(
      recordSourceChoice(db, p.id, actor.id, { ...cmd, episodeId: foreign.id }),
    ).rejects.toMatchObject({ status: 404 });
    const id = await recordSourceChoice(db, p.id, actor.id, cmd);
    expect(await recordSourceChoice(db, p.id, actor.id, cmd)).toBe(id);
    expect((await inventoryPatient(db, p.id, randomUUID())).created).toBe(0);
    expect((await listSourceReviews(db, p.id)).items.find((i) => i.id === row.id)?.decisionId).toBe(id);
    await db.query("UPDATE patient_anamnesis SET diagnozis='Új' WHERE patient_id=$1", [p.id]);
    await expect(
      recordSourceChoice(db, p.id, actor.id, { ...cmd, requestKey: randomUUID(), expectedDecisionId: id }),
    ).rejects.toMatchObject({ status: 409 });
    expect((await inventoryPatient(db, p.id, randomUUID())).created).toBe(1);
    expect(
      (await db.query('SELECT count(*)::int AS c FROM episode_source_decisions WHERE patient_id=$1', [p.id]))
        .rows[0].c,
    ).toBe(first.total + 2);
    expect(
      (
        await db.query('SELECT episode_id FROM ohip14_responses WHERE patient_id=$1 AND timepoint=$2', [
          p.id,
          'T1',
        ])
      ).rows[0].episode_id,
    ).toBeNull();
  } finally {
    await db.query('ROLLBACK');
    db.release();
  }
});
