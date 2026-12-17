import type { Pool } from 'pg';
import { REASON_VALUES } from '@/lib/types/episode';
import { parseTNM, statuses } from '@/lib/episode-clinical/guide';
import { conditions, exclusive, thinners, routes } from '@/lib/episode-clinical/history-options';
import { histologies, sites, procedures, regions, relapseTypes } from '@/lib/episode-clinical/oncology-options';
import {
  chronological,
  collectRecords,
  list,
  object,
  timeline,
  type ChartRecords,
  type RecordData,
} from '@/lib/patient-chart/export-source';
import type { Cell, FlatRow } from '@/lib/patient-chart/spreadsheet';
import { anonymizedSubjectKey, computeAgeBand } from './research-patient-view';
import { assertExportPhiSafe } from './phi-safety';

type Unit = 'wide' | 'long';
const key = (id: unknown, kind: string) => (id ? anonymizedSubjectKey(String(id), kind) : null);
const index = (n: number) => String(n + 1).padStart(2, '0');
const date = (value: unknown) =>
  typeof value === 'string' && /^\d{4}(?:-\d\d(?:-\d\d)?)?$/.test(value) ? value : null;
function day(value: unknown) {
  if (typeof value !== 'string') return null;
  if (date(value)) return value;
  return /^\d{4}-\d\d-\d\dT/.test(value) && Number.isFinite(Date.parse(value))
    ? new Date(value).toLocaleDateString('sv-SE', { timeZone: 'Europe/Budapest' })
    : null;
}
const allowed = (value: unknown, codes: readonly string[]) =>
  typeof value === 'string' && codes.includes(value) ? value : null;
const number = (v: unknown) =>
  /^\d{1,5}(?:[.,]\d{1,5})?$/.test(String(v)) ? Number(String(v).replace(',', '.')) : null;
const drinkNumber = (v: unknown) => {
  const text = String(v).trim().replace(',', '.');
  return /^(?:\d{1,5}(?:\.\d{0,14})?|\.\d{1,14})(?:e-\d{1,3})?$/.test(text) ? Number(text) : null;
};
const categories = [
  ...conditions,
  ...exclusive,
  ...thinners,
  ...routes,
  ...Object.values(sites).flat(),
  ...Object.values(histologies).flat(),
  ...Object.values(procedures).flat(),
  ...regions,
  ...relapseTypes,
  'Igen',
  'Nem',
  'Nem ismert',
  'Ismeretlen',
  'Nem kérdezték',
  'Megtagadta',
  'Igazolt',
  'Gyanú',
  'Nincs',
  'Nem jelez',
  'Soha nem dohányzott',
  'Dohányzik',
  'Korábban fogyasztott',
  '1–2',
  '3–4',
  '5–6',
  '7–9',
  '10+',
  'Közlekedési',
  'Munkahelyi',
  'Sport',
  'Elesés',
  'Bántalmazás',
  'Fogcsírahiány',
  'Ajakhasadék',
  'Alveolushasadék',
  'Keményszájpad-hasadék',
  'Lágyszájpad-hasadék',
  'Lágyszájpad-inszufficiencia',
  'Középvonali',
  'Gyógyult',
  'Recidíva',
  'Angiogenezisgátló',
  'Onkológiai betegség',
  'Célzott terápia',
  'Hormonterápia',
  'Szájon át',
  'IV',
  'SC',
  'Egyik sem',
  'Nem történt',
  'Fogeltávolítás',
  'Implantáció',
  'Egyéb műtét',
  'Nyálkahártya-trauma',
  'Spontán',
  'Soha',
  'Korábban',
  'Jelenleg',
  'Leszokott',
  'Aktív',
  'Alkalmanként',
  'Ritkán',
  'Naponta',
  'Hetente',
  'Havonta',
  'Felső',
  'Alsó',
  'Mindkettő',
  'Maxilla',
  'Mandibula',
  'Jobb',
  'Bal',
  'Kétoldali',
  'Egyéb',
  'Osteoporosis',
  'Onkológiai',
  'Biszfoszfonát',
  'Denosumab',
  'Antiangiogén',
  '0',
  '1',
  '2',
  '3',
  'I',
  'II',
  'III',
  'Törésjavítás',
  'Alábélelés',
  'Igazítás',
  'Javítás',
  'Obturátor',
  'Foghiány',
  'Fájdalom',
  'Trauma',
  'Egyéb craniofacialis',
  'Egyéb veleszületett',
  'Lokális lebeny',
  'Regionális nyeles lebeny',
  'Mikrosebészeti lágyrész-szabadlebeny',
  'Mikrosebészeti csontos szabadlebeny',
  'Nem vaszkularizált csontgraft',
  'Rekonstrukciós lemez',
  'Apixaban',
  'Rivaroxaban',
  'Warfarin',
  'Penicillin',
  'Nikkel',
  'Latex',
  'Fém',
  'Akrilát',
  'Kemoterápia',
  'Immunterápia',
];
/** Notes, names, arbitrary question keys and free text never enter the research workbook. */
function measure(value: unknown): Cell {
  if (typeof value === 'boolean') return value;
  if (typeof value !== 'string' || !value.trim()) return null;
  return allowed(value, categories) ?? 'Dokumentált szöveg';
}
function choices(row: FlatRow, field: string, value: unknown) {
  const values = typeof value === 'string' ? value.split(field === 'comorbidities' ? /;\s*/ : ' · ') : [];
  if (values.length < 2) row[field] = measure(value);
  else
    values.forEach((v, i) => {
      row[field + index(i)] = measure(v);
    });
}
const fieldNames = [
  'diagnosis',
  'bno',
  'comorbidities',
  'comorbidityOther',
  'anticoagulant',
  'drug',
  'smoker',
  'alcohol',
  'alcoholLitres',
  'amount',
  'allergy',
  'allergen',
  'otherTobacco',
  'stage',
  'jaw',
  'state',
  'indication',
  'drugClass',
  'quit',
  'operation',
  'irradiation',
  'chemo',
  'relapse',
  'site',
  'tumourSide',
  'histology',
  'diagnosed',
  'onset',
  'mronjDate',
  'relapseDay',
  'relapseSite',
  'conservative',
  'surgery',
  'newRadiation',
  'newOperation',
  'defects',
  'syndrome',
  'side',
  'cause',
  'trigger',
  'injury',
  'accident',
];

function finding(row: RecordData): FlatRow {
  const content = object(row.content),
    g = object(content.guided),
    a = object(content.anamnesis);
  const fields: RecordData = {
    diagnosis: a.diagnozis,
    bno: a.bno,
    irradiation: a.radioterapia,
    chemo: a.chemoterapia,
    ...object(g.fields),
  };
  const result: FlatRow = {};
  for (const k of fieldNames) {
    const value = fields[k];
    const missing = allowed(object(g.missing)[k], ['na', 'notAsked', 'refused']);
    if (missing) result[k + '_hiany'] = missing;
    if (value == null || value === '') continue;
    if (k === 'bno')
      result[k] = /^[A-Z]\d\d(?:\.?[A-Z\d]{1,3})?$/i.test(String(value))
        ? String(value).toUpperCase()
        : 'Ismeretlen kód';
    else if (['diagnosed', 'onset', 'mronjDate', 'relapseDay', 'accident'].includes(k))
      result[k] = date(value) ?? measure(value);
    else if (['amount', 'quit'].includes(k)) result[k] = number(value) ?? measure(value);
    else if (k === 'alcoholLitres') result[k] = drinkNumber(value);
    else if (k === 'defects' || k === 'comorbidities') choices(result, k, value);
    else result[k] = measure(value);
  }
  if (number(g.packYears) != null) result.csomagev = number(g.packYears);
  const teeth = { ...object(object(content.dental).meglevoFogak), ...object(g.teeth) };
  for (const [position, value] of Object.entries(teeth)) {
    if (!/^[1-4][1-8]$/.test(position)) continue;
    const t = object(value);
    const status = allowed(t.status ?? (t.caries ? 'caries' : t.base), Object.keys(statuses));
    if (status) result['fog_' + position] = status;
  }
  return result;
}

function course(item: RecordData, type: string): FlatRow {
  const out: FlatRow = { azon: key(item.id, type) };
  for (const k of ['start', 'end', 'day', 'date', 'last', 'occurredOn', 'approximateDate'])
    if (date(item[k])) out[k] = date(item[k]);
  for (const k of ['dose', 'fractions', 'daily', 'years', 'wait'])
    if (number(item[k]) != null) out[k] = number(item[k]);
  for (const k of [
    'type',
    'procedure',
    'result',
    'indication',
    'location',
    'drug',
    'route',
    'cause',
    'injury',
    'flap',
    'status',
    'unknown',
    'site',
    'label',
    'jaw',
    'active',
    'area',
    'region',
    'side',
    'neck',
    'frequency',
    'reconstruction',
  ]) {
    if (item[k]) choices(out, k, item[k]);
  }
  if (item.name) out[type === 'allergia' ? 'allergen' : 'keszitmeny'] = measure(item.name);
  if (type === 'allergia' && item.reaction) out.reakcio = measure(item.reaction);
  if (type === 'mutet' && item.category === 'oncology') out.onkologiai = true;
  if (type === 'ital') {
    out.kind = allowed(item.kind, ['beer', 'wine', 'spirit', 'other']);
    out.period = allowed(item.period, ['day', 'week', 'month', 'year']);
    for (const k of ['ml', 'abv', 'count']) out[k] = drinkNumber(item[k]);
  }
  if (type === 'gyogyszer' || type === 'mronj') {
    const dose = String(item.dose ?? '').match(
      /^(\d{1,5}(?:[.,]\d{1,5})?)\s*(mg|g|μg|µg|mcg|ml|mg\/m²|mg\/kg|NE)$/i,
    );
    if (dose) {
      out.dose = number(dose[1]);
      out.dose_unit = dose[2];
    } else if (item.dose && out.dose == null) out.dose = measure(item.dose);
  }
  if (type === 'sugar') out.dose_unit = 'Gy';
  if (type === 'tnm') {
    // Apply structured overrides to the recognized components and reject
    // unparsed text, including arbitrary annotations inside parentheses.
    const { parts } = parseTNM(String(item.original ?? ''));
    const valid = /^(?:yc|yp|c|p|r)?[TNM](?:is|X|[0-9]{1,2})[a-d]?(?:\((?:sn|i[+-]|mol[+-])\))?$/;
    let count = 0;
    for (const axis of ['T', 'N', 'M']) {
      const part = parts.find((p) => p.axis === axis);
      const value = item[axis] ?? (part ? axis + part.category + part.suffix : '');
      const checked = String(item[axis + 'Prefix'] ?? part?.prefix ?? '') + value;
      if (String(value).startsWith(axis) && valid.test(checked)) out['komponens' + index(count++)] = checked;
    }
    if (number(item.edition) != null) out.kiadas = number(item.edition);
  }
  if (item.prosthesisId) out.potlas = key(item.prosthesisId, 'p');
  return out;
}

function components(review: RecordData) {
  const c = object(review.content),
    g = object(c.guided),
    rows = object(g.rows);
  const groups: Record<string, RecordData[]> = {
    baleset: list(rows.accidents),
    mutet: list(rows.surgeries ?? c.surgeries),
    sugar: list(rows.radiation),
    tnm: list(rows.tnm),
    recidiva: list(rows.relapses),
    verhigito: list(rows.bloodThinners),
    allergia: list(rows.allergies),
    ital: list(rows.drinks),
    gyogyszer: list(rows.medication),
    mronj: list(rows.mronjDrugs),
    dohanyzas: list(g.smoking),
    beavatkozas: list(g.interventions),
    lepes: list(g.steps),
  };
  return Object.entries(groups).flatMap(([kind, items]) =>
    items.map((item, i) => ({
      kind,
      id: String(item.id ?? review.id + ':' + kind + ':' + i),
      day: date(item.day ?? item.occurredOn ?? item.start ?? item.date) ?? day(review.effective_on),
      data: { ...course(item, kind), daganat: key(g.tumourId, 'tumour') },
    })),
  );
}

function entityData(kind: string, r: RecordData): FlatRow {
  switch (kind) {
    case 'ohip': {
      const row: FlatRow = {
        idopont: allowed(r.timepoint, ['T0', 'T1', 'T2', 'T3', 'T4', 'T5']),
        beteg_toltotte_ki: r.completed_by_patient === true,
      };
      for (const [k, v] of Object.entries(r)) if (/^(?:q\d{1,2}_\w+|\w+_score)$/.test(k)) row[k] = number(v);
      return row;
    }
    case 'p':
      return {
        allcsont: allowed(r.jaw, ['felso', 'also']),
        szerep: allowed(r.role, ['provisional', 'definitive', 'unknown']),
        tipus: allowed(r.prosthesis_type, [
          'removable',
          'fixed',
          'combined_fixed_removable',
          'screw_retained_implant_bridge',
          'obturator',
          'other',
        ]),
        atadas: day(r.delivery_date),
        elozmeny: key(r.replaces_id, 'p'),
      };
    case 'j':
      return {
        potlas: key(r.prosthesis_id, 'p'),
        tipus: measure(r.repair_type ?? r.reason),
        terv: measure(r.plan),
      };
    case 'terv':
      return {
        verzio: number(r.version),
        jovahagyva: r.approved === true,
        leiras: measure(object(r.content).description),
        statusz: key(r.baseline_state_id, 'fogallapot'),
      };
    case 'vizsgalat': {
      const c = object(r.content),
        g = object(c.guided);
      return {
        vizsgalat: key(r.exam_id ?? g.examId ?? r.id, 'exam'),
        vizit: key(g.visitId, 'v'),
        verzio: number(r.version),
        tipus: allowed(g.kind, ['full', 'control', 'treatment']) ?? 'legacy',
        indok: allowed(c.reason, REASON_VALUES),
        panasz: measure(object(g.fields).complaint),
        terv: measure(g.plan),
        ...finding(r),
      };
    }
    case 'esemeny':
      return {
        potlas: key(r.prosthesis_id, 'p'),
        tipus: allowed(r.kind, [
          'accepted',
          'registered',
          'visit',
          'delivered',
          'repair_opened',
          'repair_completed',
          'remake',
          'episode_closed',
          'status',
          'plan',
          'episode_clinical_reviewed',
        ]),
      };
    case 'stadium':
      return {
        stadium: allowed(r.stage_code, [
          'STAGE_0',
          'STAGE_1',
          'STAGE_2',
          'STAGE_3',
          'STAGE_4',
          'STAGE_5',
          'STAGE_6',
          'STAGE_7',
        ]),
      };
    case 'finanszirozas':
      return {
        mod: allowed(r.mode, ['neak', 'equity', 'self_pay', 'mixed', 'other', 'unknown']),
        osszeg: typeof r.total_amount === 'number' ? r.total_amount : null,
      };
    case 'fogkezeles':
      return {
        fog: number(r.tooth_number),
        allapot: allowed(r.status, ['pending', 'episode_linked', 'completed']),
      };
    case 'fazis':
      return {
        allapot: allowed(r.status, ['pending', 'scheduled', 'completed', 'skipped']),
        perc: number(r.duration_minutes),
      };
    case 'epizod':
      return { allapot: allowed(r.status, ['open', 'closed', 'paused']), lezaras: day(r.closed_at) };
    default:
      return {};
  }
}

function reviewSuperseded(r: RecordData) {
  return r.supersedes_review_id ?? object(object(r.content).guided).supersedesReviewId;
}

function project(chart: ChartRecords, subject: FlatRow, unit: Unit) {
  const episodes = chart.epizod ?? [];
  const reviews = chart.vizsgalat ?? [];
  const removed = new Set(
    [...reviews.map(reviewSuperseded), ...(chart.esemeny ?? []).map((e) => e.supersedes_id)].filter(Boolean),
  );
  const live = (r: RecordData) =>
    !removed.has(r.id) && !removed.has(r.event_id) && (!r.current_review_id || r.current_review_id === r.id);
  if (unit === 'long') {
    const result: FlatRow[] = [];
    for (const [kind, entries] of Object.entries(chart)) {
      for (const r of entries) {
        const base = {
          ...subject,
          epizod: key(kind === 'epizod' ? r.id : r.episode_id, 'treatment'),
          ervenyes: live(r),
        };
        const source = key(r.id, kind);
        result.push({
          ...base,
          esemeny: kind,
          forras: source,
          datum: day(timeline(r)),
          ...entityData(kind, r),
        });
        if (kind === 'vizsgalat')
          for (const child of components(r)) {
            result.push({ ...base, esemeny: child.kind, forras: source, datum: child.day, ...child.data });
          }
      }
    }
    return result.sort(
      (a, b) =>
        String(a.datum).localeCompare(String(b.datum)) || String(a.forras).localeCompare(String(b.forras)),
    );
  }
  return episodes.map((ep) => {
    const row: FlatRow = {
      ...subject,
      epizod: key(ep.id, 'treatment'),
      kezdet: day(ep.opened_at),
      ...entityData('epizod', ep),
    };
    const active = (type: string) =>
      (chart[type] ?? []).filter((r) => r.episode_id === ep.id && live(r)).sort(chronological);
    const examined = active('vizsgalat');
    const first = examined.find((r) => object(object(r.content).guided).kind === 'full');
    row.indok = first ? allowed(object(first.content).reason, REASON_VALUES) : null;
    row.panasz = first ? measure(object(object(object(first.content).guided).fields).complaint) : null;
    row.elso_teljes_datum = day(first?.effective_on);
    row.vizsgalat_db = examined.length;
    const measurements = examined.map((r) => ({ datum: day(r.effective_on), values: finding(r) }));
    const variables = new Set([
      ...fieldNames,
      'csomagev',
      ...measurements.flatMap((m) => Object.keys(m.values)),
    ]);
    for (const field of Array.from(variables)) {
      const values = measurements.filter((m) => m.values[field] != null);
      const last = values.length > 1 ? values[values.length - 1] : undefined;
      row[field + '_elso'] = values[0]?.values[field] ?? null;
      row[field + '_elso_datum'] = values[0]?.datum ?? null;
      row[field + '_utolso'] = last?.values[field] ?? null;
      row[field + '_utolso_datum'] = last?.datum ?? null;
    }
    const add = (prefix: string, data: FlatRow) => {
      for (const [k, v] of Object.entries(data)) row[prefix + '_' + k] = v;
    };
    const tumours = new Set<unknown>();
    for (const review of examined) {
      const g = object(object(review.content).guided);
      if (!g.tumourId || tumours.has(g.tumourId)) continue;
      const fields = object(g.fields);
      add('daganat' + index(tumours.size), {
        azon: key(g.tumourId, 'tumour'),
        datum: date(fields.diagnosed) ?? day(review.effective_on),
        lokalizacio: measure(fields.site),
        oldalisag: measure(fields.tumourSide),
        szovettan: measure(fields.histology),
      });
      tumours.add(g.tumourId);
    }
    const repeated = examined
      .flatMap(components)
      .sort((a, b) => String(a.day).localeCompare(String(b.day)) || a.id.localeCompare(b.id));
    const counts: Record<string, number> = {};
    const seen = new Set<string>();
    for (const component of repeated) {
      const id = component.kind + component.id;
      if (seen.has(id)) continue;
      seen.add(id);
      const n = counts[component.kind] ?? 0;
      add(component.kind + index(n), { datum: component.day, ...component.data });
      counts[component.kind] = n + 1;
    }
    for (const type of ['p', 'j'])
      active(type).forEach((r, i) => {
        add(type + index(i), { azon: key(r.id, type), datum: day(timeline(r)), ...entityData(type, r) });
      });
    const plans = active('terv').filter((r) => r.approved === true);
    const guidedPlans = examined.filter((r) => object(object(r.content).guided).plan);
    const writePlan = (label: string, i: number) => {
      const r = plans[i];
      if (r) add(label, { datum: day(r.occurred_on), ...entityData('terv', r) });
      else if (!plans.length && guidedPlans[i])
        add(label, {
          datum: day(guidedPlans[i].effective_on),
          leiras: measure(object(object(guidedPlans[i].content).guided).plan),
        });
      else row[label + '_datum'] = null;
    };
    writePlan('terv_eredeti', 0);
    const length = plans.length || guidedPlans.length;
    writePlan('terv_utolso', length > 1 ? length - 1 : -1);
    row.ohip_alap_datum = day(active('ohip_alap')[0]?.delivery_date);
    for (let i = 0; i < 6; i++) {
      const response = active('ohip').find((r) => r.timepoint === 'T' + i);
      add('ohip_t' + i, {
        datum: day(response?.completed_at),
        total_score: null,
        ...(response ? entityData('ohip', response) : {}),
      });
    }
    return row;
  });
}

/** Only server-selected, consent-cleared subjects are projected. No patient IDs in output rows. */
export function projectResearchChart(chart: ChartRecords, patient: RecordData, unit: Unit) {
  const rows = project(
    chart,
    {
      beteg: key(patient.id, 'patient'),
      nem: allowed(patient.nem, ['ferfi', 'no']),
      korcsoport: computeAgeBand(patient.szuletesi_datum as string | null),
    },
    unit,
  );
  assertExportPhiSafe(rows);
  return rows;
}

export async function researchCases(db: Pick<Pool, 'query'>, patients: RecordData[], unit: Unit) {
  const rows: FlatRow[] = [];
  const patientIds: string[] = [];
  for (let offset = 0; offset < patients.length; offset += 50) {
    const batch = patients.slice(offset, offset + 50);
    const charts = await collectRecords(
      db,
      batch.map((p) => String(p.id)),
      'research',
    );
    for (const patient of batch) {
      const id = String(patient.id);
      const projected = projectResearchChart(charts.get(id) ?? {}, patient, unit);
      if (projected.length) patientIds.push(id);
      rows.push(...projected);
    }
  }
  return { rows, patientIds };
}
