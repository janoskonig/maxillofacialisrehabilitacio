import type { Patient } from '@/lib/types';
import { fillFnmt, identityFields } from './fnmt';

export interface PatientDataEquityResult {
  pdf: Buffer;
  missingFields: string[];
}

export async function generatePatientDataEquityPDF(patient: Patient): Promise<PatientDataEquityResult> {
  const missingFields = ['születési hely', 'anyja neve'];
  if ((patient.taj ?? '').replace(/\D/g, '').length !== 9) missingFields.push('TAJ');
  const pdf = await fillFnmt(150, {
    ...identityFields(patient),
    'Elérhetősége (telefon/mobil/e-mail)': [patient.telefonszam, patient.email].filter(Boolean).join(', '),
    'Törvényes képviselő (gondnok) neve:': patient.torvenyesKepviseloNev ?? '',
  });
  return { pdf, missingFields };
}
