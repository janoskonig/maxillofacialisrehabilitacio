import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { withRollback } from './helpers/db';
import { createTestPatient, createTestUser } from './helpers/factories';
import { readChartInTransaction, saveChartInTransaction } from '@/lib/patient-chart/service';
import { chartCommand } from '@/lib/patient-chart/model';

import * as legacy from '@/lib/patient-chart/legacy-writes';

it('retains the old chart but disallows a clinical write after the guided schema arrives',()=>withRollback(async db=>{
  const actor=await createTestUser(db), {id}=await createTestPatient(db);
  const {chart}=await readChartInTransaction(db,id);
  expect(chart).toMatchObject({editable:false,episodeOnly:true});
  const command=chartCommand.parse({kind:'history',requestKey:crypto.randomUUID(),expected:chart.expected,summary:'Kísérlet'});
  await expect(saveChartInTransaction(db,id,actor.id,command)).rejects.toMatchObject({status:409});
  expect((await readChartInTransaction(db,id)).chart).toEqual(chart);
}));

describe('patient chart ledger before migration 130',()=>{
  beforeEach(()=>{vi.spyOn(legacy,'requiresEpisode').mockResolvedValue(false);});
  afterEach(()=>{vi.restoreAllMocks();});
  it('can roll back just the chart view or lock writes without losing any saved observations',()=>withRollback(async db=>{
    const actor=await createTestUser(db), {id}=await createTestPatient(db);
    try {
      vi.stubEnv('PATIENT_CHART_READ_ONLY','false');
      vi.stubEnv('PATIENT_CHART_LEGACY_VIEW','false');
      const {chart}=await readChartInTransaction(db,id);
      const command=chartCommand.parse({kind:'history',requestKey:crypto.randomUUID(),expected:chart.expected,summary:'Megőrzendő adat'});
      const saved=await saveChartInTransaction(db,id,actor.id,command);
      vi.stubEnv('PATIENT_CHART_LEGACY_VIEW','true');
      const legacy=await readChartInTransaction(db,id);
      expect(legacy.chart).toEqual({...saved.chart,legacyView:true,editable:true});
      vi.stubEnv('PATIENT_CHART_LEGACY_VIEW','false');
      vi.stubEnv('PATIENT_CHART_READ_ONLY','true');
      const locked=await readChartInTransaction(db,id);
      expect(locked.chart).toEqual({...saved.chart,legacyView:false,editable:false});
      await expect(saveChartInTransaction(db,id,actor.id,command)).rejects.toMatchObject({status:503});
    } finally { vi.unstubAllEnvs(); }
  }));
  it('updates the shared reason without touching a prior operation, a plan or creating an episode',()=>withRollback(async db=>{
    const actor = await createTestUser(db);
    const {id} = await createTestPatient(db);
    await db.query(`INSERT INTO patient_referral(patient_id,primer_mutet_leirasa,mutet_ideje)
      VALUES ($1,'Eredeti leírás','2017-12-01')
      ON CONFLICT(patient_id) DO UPDATE SET primer_mutet_leirasa='Eredeti leírás',mutet_ideje='2017-12-01'`,[id]);
    const initial = await readChartInTransaction(db,id);
    expect(initial.chart.surgeries[0].surgery.occurredOn).toBe('2017-12-01');
    expect(initial.chart.reason).toBeNull();
    const reason = chartCommand.parse({kind:'reason',reason:'traumás sérülés',requestKey:crypto.randomUUID(),expected:initial.chart.expected});
    const result = await saveChartInTransaction(db,id,actor.id,reason);
    expect(result.chart.reason).toBe('traumás sérülés');
    expect(result.patient.updatedAt).not.toEqual(initial.patient.updatedAt);
    expect(result.patient.kezelesreErkezesIndoka).toBe('traumás sérülés');
    const retry = await saveChartInTransaction(db,id,actor.id,reason);
    expect(retry.chart.changes).toHaveLength(1);
    expect(retry.chart.expected).toBe(result.chart.expected);
    await expect(saveChartInTransaction(db,id,actor.id,{...reason,requestKey:crypto.randomUUID()})).rejects.toMatchObject({status:409});
    const change = chartCommand.parse({kind:'surgery',isNew:false,
      surgery:{...initial.chart.surgeries[0].surgery,procedure:'Pontosított leírás',source:'Zárójelentés'},
      requestKey:crypto.randomUUID(),expected:retry.chart.expected});
    const corrected = await saveChartInTransaction(db,id,actor.id,change);
    expect(corrected.chart.surgeries).toHaveLength(1);
    expect(corrected.chart.surgeries[0].surgery.procedure).toBe('Pontosított leírás');
    expect(corrected.chart.surgeries[0].previous[0].surgery.procedure).toBe('Eredeti leírás');
    expect(corrected.patient.primerMutetLeirasa).toBe('Eredeti leírás');
    expect(corrected.chart.exams).toEqual([]);
    expect(corrected.chart.episodes).toEqual([]);
    expect(corrected.patient.kezelesiTervFelso).toEqual(initial.patient.kezelesiTervFelso);
    expect((await db.query('SELECT 1 FROM clinical_dental_states WHERE patient_id=$1',[id])).rowCount).toBe(0);
    expect((await db.query('SELECT 1 FROM patient_chart_revisions WHERE patient_id=$1',[id])).rowCount).toBe(2);
  }));

  it('keeps new referrals separate and rejects edits addressed to a different patient',()=>withRollback(async db=>{
    const actor=await createTestUser(db), first=await createTestPatient(db), other=await createTestPatient(db);
    const initial = await readChartInTransaction(db,first.id);
    const surgery = {id:crypto.randomUUID(),occurredOn:null,approximateDate:'2015',procedure:'Első műtét',source:'Karton',institution:'',indication:''};
    const save = chartCommand.parse({kind:'surgery',isNew:true,surgery,requestKey:crypto.randomUUID(),expected:initial.chart.expected});
    const firstSave = await saveChartInTransaction(db,first.id,actor.id,save);
    const otherChart = await readChartInTransaction(db,other.id);
    const wrong = chartCommand.parse({...save,isNew:false,expected:otherChart.chart.expected});
    await expect(saveChartInTransaction(db,other.id,actor.id,wrong)).rejects.toMatchObject({status:409});
    const history=await saveChartInTransaction(db,first.id,actor.id,chartCommand.parse({kind:'history',requestKey:crypto.randomUUID(),expected:firstSave.chart.expected,summary:'Kórtörténeti összefoglaló'}));
    expect(history.chart.summary).toBe('Kórtörténeti összefoglaló');
    let expected = history.chart.expected;
    for (const day of ['2021-10-28','2021-10-29']) {
      const result = await saveChartInTransaction(db,first.id,actor.id,chartCommand.parse({
        kind:'referral',day,doctor:'Beutaló orvos',institution:'Intézet',indication:'Kivizsgálás',requestKey:crypto.randomUUID(),expected,
      }));
      expected=result.chart.expected;
    }
    const after = await readChartInTransaction(db,first.id);
    expect(after.chart.referrals.map(r=>r.day)).toEqual(['2021-10-29','2021-10-28']);
    expect(after.chart.surgeries).toHaveLength(1);
  }));
});
