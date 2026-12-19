import type { Patient } from '@/lib/types';

export type PatientFormScope = 'profile' | 'profile-referral' | 'documents';

const profile = new Set([
  'id',
  'updatedAt',
  'nev',
  'szuletesiDatum',
  'nem',
  'taj',
  'telefonszam',
  'email',
  'cim',
  'varos',
  'iranyitoszam',
  'torvenyesKepviseloNev',
  'torvenyesKepviseloKapcsolat',
  'torvenyesKepviseloEmail',
  'halalDatum',
]);

const referral = new Set(['beutaloOrvos', 'beutaloIntezmeny', 'beutaloIndokolas']);

/** Only the dedicated edit view owns the referral. Never include a surgical history in its payload. */
export function patientFormFields(patient: Patient, scope?: PatientFormScope): Partial<Patient> {
  if (!scope) return patient;
  if (scope === 'documents') return { id: patient.id, updatedAt: patient.updatedAt };
  return Object.fromEntries(Object.entries(patient).filter(([field]) =>
    profile.has(field) || (scope === 'profile-referral' && referral.has(field)),
  ));
}
