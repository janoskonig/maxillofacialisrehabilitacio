import { describe, expect, it } from 'vitest';
import { createTestPatient, createTestEpisode, createTestUser } from './helpers/factories';
import { withRollback } from './helpers/db';
import { habitContexts, loadPortalHabits, missingHabits, submitPortalHabits } from '@/lib/portal-habits';

describe('Portal self-reports', () => {
  it('also prevents direct submissions after the registration has been deleted', async () =>
    withRollback(async (db) => {
      const patient = await createTestPatient(db);
      const episode = await createTestEpisode(db, patient.id);
      await db.query("UPDATE patients SET intake_status='DELETED' WHERE id=$1", [patient.id]);
      await expect(
        db.query(
          `INSERT INTO episode_portal_habits(patient_id,episode_id,version,answers,request_key,request_hash)
           VALUES($1,$2,1,'{"alkoholfogyasztas":"soha"}',gen_random_uuid(),'x')`,
          [patient.id, episode.id],
        ),
      ).rejects.toMatchObject({ code: '23514' });
    }));

  it('retains the original chart, protects the patient submission and only completes the addressed task', async () =>
    withRollback(async (db) => {
      const p = await createTestPatient(db);
      const u = await createTestUser(db);
      const e = await createTestEpisode(db, p.id);
      await db.query(
        `INSERT INTO patient_anamnesis(patient_id,dohanyzas_szam) VALUES($1,'korábbi')
      ON CONFLICT(patient_id) DO UPDATE SET dohanyzas_szam='korábbi'`,
        [p.id],
      );
      await db.query(
        `INSERT INTO patient_dental_status(patient_id,felso_fogpotlas_van) VALUES($1,true)
      ON CONFLICT(patient_id) DO UPDATE SET felso_fogpotlas_van=true`,
        [p.id],
      );
      const unrelated = crypto.randomUUID();
      for (const id of [e.id, unrelated]) {
        await db.query(
          `INSERT INTO user_tasks(assignee_kind,assignee_patient_id,patient_id,task_type,title,metadata,created_by_user_id)
        VALUES('patient',$1,$1,'missing_data','Teszt',$2::jsonb,$3)`,
          [p.id, JSON.stringify({ source: 'patient_selffill', episodeId: id }), u.id],
        );
      }
      const before = await loadPortalHabits(p.id, db);
      expect(before.legacy.dohanyzasSzam).toBe('korábbi');
      expect(before.episodes[0]).toMatchObject({ version: 0, answers: null, felsoFogpotlasVan: true });
      const first = {
        episodeId: e.id,
        version: 0,
        requestKey: crypto.randomUUID(),
        answers: { dohanyzasSzam: 'új', felsoFogpotlasElegedett: false, felsoFogpotlasProblema: 'nyom' },
      };
      const ack = await submitPortalHabits(db, p.id, first);
      expect(await submitPortalHabits(db, p.id, first)).toEqual(ack);
      await expect(
        submitPortalHabits(db, p.id, { ...first, answers: { dohanyzasSzam: 'eltér' } }),
      ).rejects.toMatchObject({ status: 409 });
      await expect(
        submitPortalHabits(db, p.id, { ...first, requestKey: crypto.randomUUID() }),
      ).rejects.toMatchObject({ status: 409 });
      const [context] = await habitContexts(db, p.id, e.id);
      expect(missingHabits(context).map((m) => m.key)).toEqual(['alkohol']);
      expect(
        (
          await db.query(
            "SELECT metadata->'missingKeys' AS keys FROM user_tasks WHERE patient_id=$1 AND metadata->>'episodeId'=$2",
            [p.id, e.id],
          )
        ).rows[0].keys,
      ).toEqual(['alkohol']);
      const next = await submitPortalHabits(db, p.id, {
        ...first,
        version: 1,
        requestKey: crypto.randomUUID(),
        answers: { alkoholfogyasztas: 'soha', felsoFogpotlasElegedett: true },
      });
      expect(next.episode.answers).toMatchObject({
        dohanyzasSzam: 'új',
        alkoholfogyasztas: 'soha',
        felsoFogpotlasProblema: null,
      });
      expect((await loadPortalHabits(p.id, db)).legacy).toEqual(before.legacy);
      const history = (
        await db.query(
          'SELECT source,answers FROM episode_portal_habits WHERE patient_id=$1 ORDER BY version',
          [p.id],
        )
      ).rows;
      expect(history).toHaveLength(2);
      expect(history[0]).toMatchObject({ source: 'patient_portal', answers: first.answers });
      expect(
        (
          await db.query(
            "SELECT metadata->>'episodeId' AS id FROM user_tasks WHERE patient_id=$1 AND status='open' AND task_type='missing_data'",
            [p.id],
          )
        ).rows,
      ).toEqual([{ id: unrelated }]);
      await expect(
        db.query('DELETE FROM episode_portal_habits WHERE patient_id=$1', [p.id]),
      ).rejects.toMatchObject({ code: '23514' });
    }));

  it('refuses another patient and a closed target even when a new episode is active', async () =>
    withRollback(async (db) => {
      const p = await createTestPatient(db),
        other = await createTestPatient(db);
      const e = await createTestEpisode(db, p.id);
      const cmd = {
        episodeId: e.id,
        version: 0,
        requestKey: crypto.randomUUID(),
        answers: { alkoholfogyasztas: 'soha' },
      };
      await expect(submitPortalHabits(db, other.id, cmd)).rejects.toMatchObject({ status: 404 });
      await submitPortalHabits(db, p.id, cmd);
      await db.query("UPDATE patient_episodes SET status='closed',closed_at=now() WHERE id=$1", [e.id]);
      const newer = await createTestEpisode(db, p.id);
      await expect(
        submitPortalHabits(db, p.id, { ...cmd, version: 1, requestKey: crypto.randomUUID() }),
      ).rejects.toMatchObject({ status: 409 });
      const after = await loadPortalHabits(p.id, db);
      expect(after.episodes.find((row) => row.episodeId === e.id)).toMatchObject({
        editable: false,
        version: 1,
        answers: cmd.answers,
      });
      expect(after.episodes.find((row) => row.episodeId === newer.id)).toMatchObject({
        editable: true,
        version: 0,
        answers: null,
      });
      await expect(
        db.query(
          `INSERT INTO episode_portal_habits(patient_id,episode_id,version,answers,request_key,request_hash)
      VALUES($1,$2,2,$3,gen_random_uuid(),'x')`,
          [p.id, e.id, JSON.stringify(cmd.answers)],
        ),
      ).rejects.toMatchObject({ code: '23514' });
    }));
});
