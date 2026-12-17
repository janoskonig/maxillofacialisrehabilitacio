import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { describe, expect, it } from 'vitest';
import { getDbPool } from '@/lib/db';
import { inventoryPatient } from '@/lib/episode-source-ledger/service';
import { mergeRegistrations } from '@/lib/patient-merge';
import { createTestEpisode, createTestUser } from './helpers/factories';

async function fixture(work: (db: PoolClient, primary: string, a: string, b: string,
  merge: (...sources: string[]) => Promise<void>) => Promise<void>) {
  const db = await getDbPool().connect();
  try {
    await db.query('BEGIN');
    const actor = await createTestUser(db, { role: 'admin' });
    const [primary, a, b] = [randomUUID(), randomUUID(), randomUUID()];
    await db.query(`INSERT INTO patients(id, nev, szuletesi_datum)
      SELECT id, 'Teszt Regisztráció', '1986-01-03' FROM unnest($1::uuid[]) id`, [[primary, a, b]]);
    await db.query("UPDATE patients SET telefonszam='123' WHERE id=$1", [a]);
    const merge = (...sources: string[]) => mergeRegistrations(db, {
      primaryPatientId: primary, secondaryPatientIds: sources,
    }, { userId: actor.id, email: actor.email });
    await work(db, primary, a, b, merge);
  } finally {
    await db.query('ROLLBACK');
    db.release();
  }
}

describe('Administrative patient merge', () => {
  it('archives blank registrations, leaves the existing episode and empty inventory at their own IDs and retires the source UUID', () =>
    fixture(async (db, primary, a, b, merge) => {
      const ep = await createTestEpisode(db, primary);
      const runId = randomUUID();
      expect((await inventoryPatient(db, a, runId)).total).toBe(0);
      const before = (await db.query('SELECT * FROM episode_inventory_batches WHERE patient_id=$1', [a])).rows;
      await db.query('INSERT INTO patient_treatment_plans(patient_id) VALUES($1)', [b]);
      await merge(a, b);
      const active = await db.query('SELECT id, telefonszam FROM patients WHERE id=ANY($1)', [[primary, a, b]]);
      expect(active.rows).toEqual([{ id: primary, telefonszam: '123' }]);
      const audit = await db.query("SELECT old_value FROM patient_changes WHERE patient_id=$1 AND field_name='merge'", [primary]);
      expect(audit.rows.map(r => r.old_value).sort()).toEqual([a, b].sort());
      const originals = await db.query('SELECT * FROM patient_merge_archive WHERE primary_patient_id=$1', [primary]);
      expect(originals.rows).toHaveLength(2);
      expect(originals.rows.find(r => r.original_id === a)).toMatchObject({
        original_registration: { id: a, telefonszam: '123' }, transferred_fields: ['telefonszam'],
      });
      expect(originals.rows.find(r => r.original_id === b).empty_forms.patient_treatment_plans.patient_id).toBe(b);
      expect((await db.query('SELECT patient_id FROM patient_episodes WHERE id=$1', [ep.id])).rows[0].patient_id).toBe(primary);
      expect((await db.query('SELECT * FROM episode_inventory_batches WHERE patient_id=$1', [a])).rows).toEqual(before);
      const owner = await db.query('SELECT * FROM patient_inventory_owners WHERE patient_id=ANY($1)', [[a, b]]);
      expect(owner.rows).toEqual([{ patient_id: a, active_id: null, archived_id: a }]);
      await db.query('SAVEPOINT retired');
      await expect(db.query('INSERT INTO patients(id) VALUES ($1)', [a])).rejects.toMatchObject({ code: '23505' });
      await db.query('ROLLBACK TO retired');
      await expect(db.query('DELETE FROM patient_merge_archive WHERE original_id=$1', [a])).rejects.toMatchObject({ code: '23514' });
    }));

  it('keeps every immutable hash and system decision when only blank form fields were inventoried', () =>
    fixture(async (db, _primary, a, _b, merge) => {
      await db.query('INSERT INTO patient_treatment_plans(patient_id) VALUES($1)', [a]);
      expect((await inventoryPatient(db, a, randomUUID())).total).toBeGreaterThan(0);
      await inventoryPatient(db, a, randomUUID());
      const ledger = () => db.query(`SELECT to_jsonb(s) AS source, to_jsonb(d) AS decision FROM episode_source_inventory s
        JOIN episode_source_decisions d ON s.id=d.source_id WHERE s.patient_id=$1 ORDER BY s.id`, [a]);
      const before = (await ledger()).rows;
      expect(before.length).toBeGreaterThan(0);
      await merge(a);
      expect((await ledger()).rows).toEqual(before);
    }));

  it('refuses a blank form with a previous negative answer even if the ledger called it empty_or_default', () =>
    fixture(async (db, _primary, a, _b, merge) => {
      await db.query(`INSERT INTO patient_anamnesis(patient_id,maxilladefektus_van,mandibuladefektus_van,
        nyelvmozgasok_akadalyozottak,gombocos_beszed,radioterapia,chemoterapia)
        VALUES ($1,NULL,NULL,NULL,NULL,false,NULL)`, [a]);
      await inventoryPatient(db, a, randomUUID());
      await db.query('UPDATE patient_anamnesis SET radioterapia=NULL WHERE patient_id=$1', [a]);
      await expect(merge(a)).rejects.toMatchObject({ status: 409 });
      expect((await db.query('SELECT 1 FROM patient_merge_archive WHERE original_id=$1', [a])).rowCount).toBe(0);
    }));

  it('refuses the whole batch when both patients have episodes, including immutable source-ledger records', () =>
    fixture(async (db, primary, a, b, merge) => {
      await createTestEpisode(db, primary);
      const ep = await createTestEpisode(db, b);
      await inventoryPatient(db, b, randomUUID());
      await expect(merge(a, b)).rejects.toMatchObject({ status: 409 });
      expect((await db.query('SELECT 1 FROM patients WHERE id=ANY($1)', [[primary, a, b]])).rowCount).toBe(3);
      expect((await db.query('SELECT 1 FROM patient_merge_archive WHERE primary_patient_id=$1', [primary])).rowCount).toBe(0);
      expect((await db.query('SELECT 1 FROM patient_episodes WHERE patient_id=$1 AND id=$2', [b, ep.id])).rowCount).toBe(1);
      expect((await db.query('SELECT 1 FROM episode_source_decisions WHERE patient_id=$1', [b])).rowCount).toBeGreaterThan(0);
    }));

  it('preserves explicit negative answers, even when every other field is empty', () =>
    fixture(async (db, _primary, a, _b, merge) => {
      await db.query(`INSERT INTO patient_anamnesis(patient_id,maxilladefektus_van,mandibuladefektus_van,
        nyelvmozgasok_akadalyozottak,gombocos_beszed,radioterapia,chemoterapia)
        VALUES ($1,NULL,NULL,NULL,NULL,false,NULL)`, [a]);
      await expect(merge(a)).rejects.toMatchObject({ status: 409 });
      expect((await db.query('SELECT radioterapia FROM patient_anamnesis WHERE patient_id=$1', [a])).rows[0].radioterapia).toBe(false);
    }));

  it('discovers new cascade references with unfamiliar column names before writing anything', () =>
    fixture(async (db, primary, a, b, merge) => {
      const table = 'merge_test_' + randomUUID().replace(/-/g, '');
      await db.query(`CREATE TABLE public.${table}(owner uuid REFERENCES patients(id) ON DELETE CASCADE)`);
      await db.query(`INSERT INTO public.${table}(owner) VALUES($1)`, [b]);
      await expect(merge(a, b)).rejects.toMatchObject({ status: 409 });
      expect((await db.query(`SELECT owner FROM public.${table}`)).rows).toEqual([{ owner: b }]);
      expect((await db.query('SELECT telefonszam FROM patients WHERE id=$1', [primary])).rows[0].telefonszam).toBeNull();
    }));
});
