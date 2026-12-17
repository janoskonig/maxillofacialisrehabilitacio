import type { PoolClient } from 'pg';
import type { Patient } from '@/lib/types';

export async function requiresEpisode(db: Pick<PoolClient, 'query'>) {
  const result = await db.query("SELECT to_regclass('public.exam_drafts') AS ready");
  return Boolean(result.rows[0]?.ready);
}

export const episodeRequired = {
  code: 'CLINICAL_EPISODE_REQUIRED',
  error: 'Klinikai adat az Anamnézis és vizsgálat lapon, kiválasztott aktív epizódban rögzíthető.',
};

const administrative = new Set([
  'id',
  'nev',
  'szuletesiDatum',
  'nem',
  'taj',
  'telefonszam',
  'email',
  'cim',
  'varos',
  'iranyitoszam',
  'halalDatum',
  'torvenyesKepviseloNev',
  'torvenyesKepviseloKapcsolat',
  'torvenyesKepviseloEmail',
  'createdAt',
  'updatedAt',
  'createdBy',
  'updatedBy',
  'kezeleoorvos',
  'kezeleoorvosIntezete',
  'felvetelDatuma',
  'beutaloOrvos',
  'beutaloIntezmeny',
  'beutaloIndokolas',
]);
const defaults = new Set(['radioterapia', 'chemoterapia', 'nemIsmertPoziciokbanImplantatum']);

/** Legacy registration forms submit empty nested arrays and false boolean defaults. */
export function hasLegacyClinicalInput(patient: Patient) {
  return Object.entries(patient).some(([field, value]) => {
    if (
      administrative.has(field) ||
      value == null ||
      value === '' ||
      (value === false && defaults.has(field))
    )
      return false;
    return typeof value !== 'object' || Object.keys(value).length > 0;
  });
}
