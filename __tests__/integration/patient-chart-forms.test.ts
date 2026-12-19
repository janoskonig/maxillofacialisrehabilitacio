import { afterEach, describe, it, expect } from 'vitest';
import { getDbPool } from '@/lib/db';
import { GET as list, POST } from '@/app/api/patients/route';
import { PUT } from '@/app/api/patients/[id]/route';
import { GET as chart, PATCH } from '@/app/api/patients/[id]/chart/route';
import { getPatientCompletenessRow } from '@/lib/patient-data-completeness';
import { authedRequest } from './helpers/auth';
import { createTestPatient, createTestUser, cleanupCreated } from './helpers/factories';

afterEach(cleanupCreated);
describe('limited patient forms',()=>{
  it('keeps quick intake and referrals without manufacturing negative findings or opening an episode',async()=>{
    const doctor=await createTestUser(undefined,{role:'admin'});
    const user={...doctor,role:'admin' as const};
    const body={nev:'Szintetikus regisztráció',beutaloIndokolas:'Konzílium',radioterapia:false,chemoterapia:false,meglevoFogak:{},kezelesiTervFelso:[]};
    const result=await POST(await authedRequest('http://test.local/api/patients',{user,method:'POST',body}));
    expect(result.status).toBe(201);
    const {patient,episode}=await result.json();
    try {
      expect(episode).toBeNull();
      expect(patient).toMatchObject({beutaloIndokolas:body.beutaloIndokolas,radioterapia:null,felsoFogpotlasElegedett:null});
    } finally {await getDbPool().query('DELETE FROM patients WHERE id=$1',[patient.id]);}
  });
  it('only writes fields belonging to the selected tab, refusing a stale tab',async()=>{
    const db = getDbPool();
    const patient=await createTestPatient();
    const doctor=await createTestUser(undefined,{role:'admin'});
    const url = `http://test.local/api/patients/${patient.id}`;
    const user = {...doctor,role:'admin' as const};
    const context={params:{id:patient.id}};
    const token = async()=>new Date((await db.query('SELECT updated_at FROM patients WHERE id=$1',[patient.id])).rows[0].updated_at).toISOString();
    const put=async(body:unknown,scope?:string,ifMatch?:string)=>{
      const req=await authedRequest(url,{method:'PUT',body,user});
      req.headers.set('if-match',ifMatch??await token());
      if (scope) req.headers.set('x-patient-section',scope);
      return PUT(req,context);
    };
    const reason = 'onkológiai kezelés utáni állapot';
    const original = {
      nev:'Teszt Elek', email:'teszt-karton@integration.local', kezelesreErkezesIndoka:reason, primerMutetLeirasa:'Megőrzendő műtét',
      meglevoFogak:{11:{status:'M'}}, szakorvosiVelemény:'Megőrzendő vélemény',
    };
    expect((await put(original)).status).toBe(409);
    expect((await POST(await authedRequest('http://test.local/api/patients',{user,method:'POST',body:original}),context)).status).toBe(409);
    // Seed a genuine pre-migration chart. Neither profile nor document writes may overwrite it.
    await db.query('UPDATE patients SET email=$2 WHERE id=$1',[patient.id,original.email]);
    await db.query('INSERT INTO patient_referral(patient_id,primer_mutet_leirasa) VALUES($1,$2)',[patient.id,original.primerMutetLeirasa]);
    await db.query('INSERT INTO patient_anamnesis(patient_id,kezelesre_erkezes_indoka) VALUES($1,$2)',[patient.id,reason]);
    await db.query('INSERT INTO patient_dental_status(patient_id,meglevo_fogak) VALUES($1,$2)',[patient.id,original.meglevoFogak]);
    await db.query('INSERT INTO patient_treatment_plans(patient_id,szakorvosi_velemeny) VALUES($1,$2)',[patient.id,original.szakorvosiVelemény]);
    const stale = await token();
    expect((await put({nev:'Teszt Minta'},'profile')).status).toBe(200);
    expect((await put({nev:'Teszt Elek',kortortenetiOsszefoglalo:'Régi szerkesztés'},'documents',stale)).status).toBe(409);
    expect((await put({nev:'Hibás név',kortortenetiOsszefoglalo:'Új összefoglaló'},'documents')).status).toBe(409);
    const saved=(await db.query('SELECT * FROM patients_full WHERE id=$1',[patient.id])).rows[0];
    expect(saved).toMatchObject({
      nev:'Teszt Minta', email:original.email, kezelesre_erkezes_indoka:reason,primer_mutet_leirasa:original.primerMutetLeirasa,
      meglevo_fogak:original.meglevoFogak,szakorvosi_velemeny:original.szakorvosiVelemény,kortorteneti_osszefoglalo:null,
    });
    const data = await getPatientCompletenessRow(patient.id);
    expect(data?.etiologia).toBe(reason);
    expect(data?.clinicalMissing.some(gap=>gap.key==='kezelesreErkezesIndoka')).toBe(false);
    const chartResponse=await chart(await authedRequest(url+'/chart',{user}),context);
    expect(chartResponse.status).toBe(200);
    expect((await chartResponse.json()).reason).toBe(reason);
    const listing=await list(await authedRequest('http://test.local/api/patients?filters=missing_data&includeFilterCounts=true&q=Teszt%20Minta',{user}),{params:{}});
    expect(listing.status).toBe(200);
  });

  it('saves a referral with the profile and preserves neighboring surgery and assignment data', async () => {
    const db = getDbPool();
    const patient = await createTestPatient();
    const doctor = await createTestUser(undefined, {role:'admin'});
    const user = { ...doctor, role:'admin' as const };
    const url = `http://test.local/api/patients/${patient.id}`;
    const token = async () => new Date((await db.query('SELECT updated_at FROM patients WHERE id=$1', [patient.id])).rows[0].updated_at).toISOString();
    const put = async (data: object, section = 'profile-referral', stale?: string) => {
      const req = await authedRequest(url, { user, body: data, method: 'PUT' });
      req.headers.set('if-match', stale ?? await token());
      req.headers.set('x-patient-section', section);
      return PUT(req, { params: { id: patient.id } });
    };
    await db.query("UPDATE patients SET kezeleoorvos='Minta Kezelő' WHERE id=$1", [patient.id]);
    await db.query("INSERT INTO patient_referral(patient_id,primer_mutet_leirasa,szovettani_diagnozis) VALUES($1,'Műtét','Szövettan')", [patient.id]);
    const old = await token();
    const referral = { beutaloOrvos:'Minta Orvos', beutaloIntezmeny:'Minta Egyetem', beutaloIndokolas:'Konzílium' };
    const result = await put({ ...referral, varos:'Budapest', kezeleoorvos:'Másik', primerMutetLeirasa:'Másik' });
    expect(result.status).toBe(200);
    expect((await result.json()).patient).toMatchObject({ ...referral, varos:'Budapest', kezeleoorvos:'Minta Kezelő' });
    expect((await put({ beutaloOrvos:null }, 'profile-referral', old)).status).toBe(409);
    expect((await put({ nev:'Teszt Elek', beutaloOrvos:null }, 'profile')).status).toBe(200);
    expect((await put({ beutaloIndokolas:null })).status).toBe(200);
    expect((await db.query('SELECT * FROM patients_full WHERE id=$1', [patient.id])).rows[0]).toMatchObject({
      nev:'Teszt Elek', varos:'Budapest', beutalo_orvos:'Minta Orvos', beutalo_intezmeny:'Minta Egyetem',
      beutalo_indokolas:null, primer_mutet_leirasa:'Műtét', szovettani_diagnozis:'Szövettan',
    });
  });
  it('does not disclose or allow changes to the chart to technicians',async()=>{
    const tech=await createTestUser(undefined,{role:'technikus'}),patient=await createTestPatient();
    const user={...tech,role:'technikus' as const};
    const context={params:{id:patient.id}};
    const url=`http://test.local/api/patients/${patient.id}/chart`;
    expect((await chart(await authedRequest(url,{user}),context)).status).toBe(403);
    expect((await PATCH(await authedRequest(url,{method:'PATCH',user,body:{}}),context)).status).toBe(403);
  });
});
