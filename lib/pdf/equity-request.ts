import type { Patient } from '@/lib/types';
import { budapestToday } from '@/lib/aftercare/model';
import { EQUITY_REQUEST_CONFIG as provider } from '@/lib/equity-request-config';
import { fillFnmt, identityFields } from './fnmt';

export interface FormOptions {
  treatmentPlanSummary?: string;
  doctor?: { name: string; stamp: string };
  hasQuote?: boolean;
  date?: string;
  clinicalAttachments?: boolean;
}

/** All clinical and physician data come from the selected, reviewed submission. */
export async function generateEquityRequestPDF(patient: Patient, options: FormOptions = {}): Promise<Buffer> {
  const [year, month, day] = (options.date ?? budapestToday()).split('-');
  const doctor = options.doctor;
  const history = 'Kórtörténeti összefoglaló 3 hónapnál nem régebbi';
  return fillFnmt(152, {
    ...identityFields(patient),
    'Fogorvos neve': doctor?.name ?? '',
    'Fogorvos pecsét száma': doctor?.stamp ?? '',
    'Szolgáltató neve': provider.szolgaltatoNeve,
    'Szolgáltató címe': provider.cim,
    'Szolgálttó vármegyekód': provider.varmegyeKod,
    'Szolgáltató NEAK kód': provider.neakKod,
    'Szolgáltató munkahely 9 jegyű azonosító': provider.munkahelyAzonosito,
    'Diagnózis': patient.diagnozis ?? '',
    'BNO kód': patient.bno ?? '',
    [history]: patient.kortortenetiOsszefoglalo ?? '',
    'Kezelési_terv': options.treatmentPlanSummary ?? '',
    'Szakorvosi vélemény': patient.szakorvosiVelemény ?? '',
    'Részletes árajánlat': options.hasQuote ? 'Lásd melléklet' : '',
    'kelt_helység': 'Budapest',
    'kelt_év': year, 'kelt_hónap': month, 'kelt_nap': day,
  }, options.clinicalAttachments ? {
    'Diagnózis': 'Az 1. melléklet szerint.',
    [history]: 'A teljes kórtörténeti összefoglalót az 1. melléklet tartalmazza.',
    'Szakorvosi vélemény': 'A teljes szakorvosi véleményt az 1. melléklet tartalmazza.',
    'Kezelési_terv': 'A jóváhagyott kezelési tervet a 3. melléklet tartalmazza.',
  } : {});
}
