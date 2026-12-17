/**
 * Az alsó állcsont 12 jelölhető defektusrégiója, a klinikai számozás szerint.
 * A stabil, névvel ellátott kulcsok a meglévő mandibula_defektus_raszter
 * JSONB tömbbe kerülnek. A korábbi rNcN kulcsok ettől elkülönülve megmaradnak;
 * régiókra történő automatikus átsorolásuk nem lenne egyértelmű.
 */
export const MANDIBULA_DEFECT_REGIONS = [
  { key: 'mand-frontal-ridge', number: 1, label: 'Frontális gerinc/fogak', side: 'midline' },
  { key: 'mand-lateral-ridge-left', number: 2, label: 'Bal lateralis gerinc/fogak', side: 'left' },
  { key: 'mand-lateral-ridge-right', number: 3, label: 'Jobb lateralis gerinc/fogak', side: 'right' },
  { key: 'mand-labial-fold-right', number: 4, label: 'Labiális áthajlás – jobb', side: 'right' },
  { key: 'mand-labial-fold-left', number: 5, label: 'Labiális áthajlás – bal', side: 'left' },
  {
    key: 'mand-sublingual',
    number: 6,
    label: 'Sublingualis regio',
    side: 'midline',
    description: 'Páratlan régió a frenulum linguae két oldalán, a linea mylohyoidea kezdetéig.',
  },
  {
    key: 'mand-buccal-shelf-right',
    number: 7,
    label: 'Bukkális áthajlás – jobb',
    side: 'right',
    description: 'Buccal shelf.',
  },
  {
    key: 'mand-buccal-shelf-left',
    number: 8,
    label: 'Bukkális áthajlás – bal',
    side: 'left',
    description: 'Buccal shelf.',
  },
  {
    key: 'mand-paralingual-right',
    number: 9,
    label: 'Paralingualis regio – jobb',
    side: 'right',
    description: 'A linea mylohyoidea kezdetétől a tuberculum alveolare mandibulae vonaláig.',
  },
  {
    key: 'mand-paralingual-left',
    number: 10,
    label: 'Paralingualis regio – bal',
    side: 'left',
    description: 'A linea mylohyoidea kezdetétől a tuberculum alveolare mandibulae vonaláig.',
  },
  {
    key: 'mand-tuberculum-right',
    number: 11,
    label: 'Tuberculum alveolare mandibulae – jobb',
    side: 'right',
  },
  { key: 'mand-tuberculum-left', number: 12, label: 'Tuberculum alveolare mandibulae – bal', side: 'left' },
] as const;

export type MandibulaDefectRegionKey = (typeof MANDIBULA_DEFECT_REGIONS)[number]['key'];

export function mandibulaRegion(key: unknown) {
  return MANDIBULA_DEFECT_REGIONS.find((region) => region.key === key);
}
