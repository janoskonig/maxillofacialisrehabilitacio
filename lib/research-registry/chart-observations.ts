import type { Pool } from 'pg';
import { researchCases } from './clinical-observations';
import { anonymizedSubjectKey, deidentifyPatientRow } from './research-patient-view';

export const chartUnits = ['patient','treatment','examination','wide','long'] as const;
export type ChartUnit = typeof chartUnits[number];
export const sourceDateFields:Record<ChartUnit,string>={
  wide:'patient_episodes.opened_at',
  long:'event.clinical_date',
  patient:'patients.created_at',
  treatment:'patient_episodes.opened_at',
  examination:'episode_clinical_reviews.effective_on',
};

type Observation = {
  patient_id:string; source_id:string; source_day:string|null;
  episode_id?:string; auto_created?:boolean; version?:number;
};

/** One source table per projection. Never join sibling treatments to a patient's other exams. */
export async function researchObservations(
  db:Pick<Pool,'query'>,
  eligiblePatients:Record<string,unknown>[],
  unit:ChartUnit,
) {
  if (unit==='wide' || unit==='long') return researchCases(db,eligiblePatients,unit);
  const subjects = new Map(eligiblePatients.map(p=>[String(p.id),p] as const));
  let observations:Observation[];
  if (unit==='patient') {
    observations=eligiblePatients.map(p=>({patient_id:String(p.id),source_id:String(p.id),source_day:p.source_day?String(p.source_day):null}));
  } else {
    const sql = unit==='treatment'
      ? `SELECT patient_id,id AS source_id,(opened_at AT TIME ZONE 'Europe/Budapest')::date::text AS source_day,auto_created
         FROM patient_episodes WHERE patient_id=ANY($1::uuid[])`
      : `SELECT patient_id,id AS source_id,effective_on::text AS source_day,episode_id,version
         FROM episode_clinical_reviews r WHERE patient_id=ANY($1::uuid[])
           AND NOT EXISTS (SELECT 1 FROM clinical_review_links l WHERE l.supersedes_review_id=r.id)`;
    observations=(await db.query<Observation>(sql,[Array.from(subjects.keys())])).rows;
  }
  const included = new Set<string>();
  const rows = observations.flatMap(o=>{
    const patient=subjects.get(o.patient_id);
    if (!patient) return [];
    included.add(o.patient_id);
    const {patientId,...subject}=deidentifyPatientRow(patient);
    return [{
      ...subject, observationUnit:unit, sourceDay:o.source_day,
      observationKey:anonymizedSubjectKey(o.source_id,unit),
      ...(unit==='treatment'?{automaticallyCreated:o.auto_created}:{}),
      ...(unit==='examination'&&o.episode_id?{treatmentKey:anonymizedSubjectKey(o.episode_id,'treatment'),reviewVersion:o.version}:{}),
    }];
  });
  return {rows,patientIds:Array.from(included)};
}
