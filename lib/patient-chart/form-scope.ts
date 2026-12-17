import type { Patient } from '@/lib/types';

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

/** The clinical history is read-only on the profile and document tabs. */
export function patientFormFields(patient: Patient, scope?: 'profile' | 'documents'): Partial<Patient> {
  if (!scope) return patient;
  if (scope === 'documents') return { id: patient.id, updatedAt: patient.updatedAt };
  return Object.fromEntries(Object.entries(patient).filter(([field]) => profile.has(field)));
}
