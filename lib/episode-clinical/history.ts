import type { FieldMap, Guide } from './guide';

const periods = new Map([['day', 365], ['week', 52], ['month', 12], ['year', 1]]);

function decimal(value?: string) {
  const clean = value?.trim() ?? '';
  if (!/^(?:\d+(?:[.,]\d*)?|[.,]\d+)$/.test(clean)) return NaN;
  return Number(clean.replace(',', '.'));
}

/** Litres of pure ethanol per year. An incomplete estimate is never a measured zero. */
export function annualLitres(rows: FieldMap[]): number | null {
  if (!rows.length) return null;
  let total = 0;
  for (const row of rows) {
    const ml = decimal(row.ml), abv = decimal(row.abv), count = decimal(row.count);
    const multiplier = periods.get(row.period);
    if (!multiplier || !(ml > 0) || !(abv >= 0 && abv <= 100) || !(count >= 0)) return null;
    total += ml * abv * count * multiplier / 100000;
  }
  return Number.isFinite(total) ? Number(total.toPrecision(12)) : null;
}

function describe(name: string, detail?: string) {
  return name.trim() + (detail ? ' (' + detail + ')' : '');
}

export function allergySummary(g?: Guide | null) {
  if (!g) return '';
  const rows = g.rows.allergies;
  if (rows?.length) {
    return rows.filter(r => r.name?.trim()).map(r =>
      describe(r.name, [r.status, r.reaction?.trim()].filter(Boolean).join(' · ')),
    ).join(', ');
  }
  const { allergy, allergen } = g.fields;
  return ['Gyanú', 'Igazolt'].includes(allergy) ? describe(allergen || 'Allergia', allergy) : '';
}

/** Derive display/legacy fields from the individual observations on the server too. */
export function normalizeHistory(guide: Guide): Guide {
  const g = structuredClone(guide);
  const f = g.fields;
  if (g.rows.bloodThinners?.length) {
    f.drug = g.rows.bloodThinners.filter(r => r.name?.trim()).map(r => describe(r.name, r.route)).join(', ');
  }
  if (g.rows.allergies?.length) {
    const named = g.rows.allergies.filter(r => r.name?.trim());
    if (named.some(r => r.status === 'Igazolt')) f.allergy = 'Igazolt';
    else if (named.some(r => r.status === 'Gyanú')) f.allergy = 'Gyanú';
    f.allergen = allergySummary(g);
  }
  const litres = annualLitres(g.rows.drinks ?? []);
  if (litres === null) delete f.alcoholLitres;
  else f.alcoholLitres = String(litres);
  return g;
}
