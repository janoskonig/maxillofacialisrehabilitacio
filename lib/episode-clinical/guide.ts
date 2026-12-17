import { z } from 'zod';
import { REASON_VALUES } from '@/lib/types/episode';
import { clinicalDay } from '@/lib/prosthesis-lifecycle/model';
import type { EpisodeClinicalReview } from './model';
import { annualLitres } from './history';
import { relapseTypes, tumourSides } from './oncology-options';

export const arches = [
  ['18', '17', '16', '15', '14', '13', '12', '11', '21', '22', '23', '24', '25', '26', '27', '28'],
  ['48', '47', '46', '45', '44', '43', '42', '41', '31', '32', '33', '34', '35', '36', '37', '38'],
];
export const fdi = arches.flat();
export const statuses = {
  sound: 'Ép',
  filled: 'Tömött',
  caries: 'Szuvas',
  crown: 'Korona',
  implant: 'Implantátum',
  missing: 'Hiányzik',
  absent: 'Fogcsírahiány',
  blocked: 'Nem vizsgálható',
  root_canal: 'Gyökérkezelt',
  inlay: 'Betét',
  impacted: 'Impaktált',
  root_remnant: 'Gyökérmaradvány',
  bridge_abutment: 'Hídpillér',
  bridge_pontic: 'Hídtag',
  denture_tooth: 'Műfog',
  necrotic: 'Elhalt',
};
export const labels = {
  complaint: 'Aktuális panasz',
  diagnosis: 'Fogpótlástani diagnózis',
  bno: 'BNO-kód',
  comorbidities: 'Társbetegségek',
  comorbidityOther: 'Egyéb társbetegség',
  anticoagulant: 'Vérhígító',
  drug: 'Vérhígító neve',
  smoker: 'Dohányzás',
  quit: 'Leszokás éve',
  otherTobacco: 'Egyéb dohánytermék',
  alcohol: 'Alkoholfogyasztás',
  alcoholLitres: 'Tiszta szesz (liter/év)',
  amount: 'Egység alkalmanként',
  allergy: 'Allergia vagy gyanú',
  allergen: 'Allergén',
  notes: 'Egyéb megjegyzés',
  defects: 'Eltérés típusa',
  otherDefect: 'Egyéb eltérés megnevezése',
  syndrome: 'Szindróma',
  syndromeName: 'Szindróma neve',
  side: 'Oldaliság',
  site: 'Primer lokalizáció',
  tumourSide: 'Primer daganat oldalisága',
  histology: 'Szövettan',
  diagnosed: 'Diagnózis időpontja',
  operation: 'Daganatsebészeti műtét',
  irradiation: 'Sugárkezelés',
  chemo: 'Gyógyszeres onkológiai kezelés',
  relapse: 'Recidíva',
  relapseDay: 'Recidíva időpontja',
  relapseSite: 'Recidíva lokalizációja',
  injury: 'Sérülés leírása',
  accident: 'Baleset időpontja',
  cause: 'Baleset etiológiája',
  indication: 'Gyógyszeres indikáció',
  drugClass: 'Gyógyszercsoport',
  jaw: 'Érintett állcsont',
  stage: 'MRONJ-stádium',
  mronjDate: 'MRONJ diagnózisának időpontja',
  state: 'Jelenlegi állapot',
  onset: 'Első tünetek',
  trigger: 'Feltételezett kiváltó esemény',
  conservative: 'Konzervatív kezelés',
  conservativeNote: 'Konzervatív kezelés részletei',
  surgery: 'Korábbi műtét',
  tumour: 'Daganat',
  newRadiation: 'Újabb sugárkezelés',
  newOperation: 'Újabb műtét',
  changes: 'Változások',
};
export const transferable = [
  'comorbidities',
  'anticoagulant',
  'drug',
  'smoker',
  'quit',
  'otherTobacco',
  'alcohol',
  'amount',
  'allergy',
  'allergen',
];
export const decision = z.enum(['pending', 'confirmed', 'changed', 'skipped']);
const id = z.string().uuid(),
  txt = z.string().max(10000),
  key = z.string().regex(/^[A-Za-z0-9_-]{1,60}$/);
const fields = z.record(key, txt);
const event = fields.refine((r) => id.safeParse(r.id).success, 'A tétel azonosítója hiányzik.');
const answers: Record<string, string[]> = {
  anticoagulant: ['Igen', 'Nem', 'Nem ismert'],
  allergy: ['Nem jelez', 'Igazolt', 'Gyanú', 'Nem ismert'],
  smoker: ['Soha nem dohányzott', 'Leszokott', 'Dohányzik', 'Nem ismert'],
  alcohol: ['Soha', 'Korábban fogyasztott', 'Alkalmanként', 'Hetente', 'Naponta', 'Nem ismert'],
  amount: ['1–2', '3–4', '5–6', '7–9', '10+'],
  tumourSide: tumourSides,
  jaw: ['Maxilla', 'Mandibula', 'Mindkettő'],
  drugClass: ['Biszfoszfonát', 'Denosumab', 'Angiogenezisgátló', 'Egyéb', 'Nem ismert'],
  indication: ['Osteoporosis', 'Onkológiai betegség', 'Egyéb', 'Nem ismert'],
  stage: ['0', '1', '2', '3', 'Nem ismert'],
};
for (const k of [
  'operation',
  'irradiation',
  'newRadiation',
  'newOperation',
  'chemo',
  'relapse',
  'surgery',
  'conservative',
])
  answers[k] = answers.anticoagulant;

const item = z.object({
  id,
  label: z.string().max(500),
  prosthesisId: id.nullable(),
  tooth: z.string().max(16),
  wait: z.string().max(10),
});
const tooth = z.object({
  status: z.enum(Object.keys(statuses) as [keyof typeof statuses, ...(keyof typeof statuses)[]]),
  reason: z.string().max(500),
});
const unique = <T extends { id: string }>(xs: T[]) => new Set(xs.map((x) => x.id)).size === xs.length;
export const guidedSchema = z.object({
  examId: id,
  visitId: id,
  supersedesReviewId: id.nullable(),
  kind: z.enum(['full', 'control', 'treatment']),
  appointmentId: id.nullable(),
  reason: z.union([z.literal(''), z.enum(REASON_VALUES)]),
  fields,
  rows: z.record(
    key,
    z
      .array(event)
      .max(200)
      .refine((rows) => new Set(rows.map((r) => r.id)).size === rows.length),
  ),
  smoking: z
    .array(z.object({ id, daily: z.string().max(10), years: z.string().max(10) }))
    .max(100)
    .refine(unique),
  packYears: z.number().nullable(),
  teeth: z.record(z.string().regex(/^[1-4][1-8]$/), tooth),
  plan: z.string().max(20000),
  steps: z.array(item).max(300).refine(unique),
  planAccepted: z.boolean(),
  interventions: z
    .array(z.object({ id, prosthesisId: id.nullable(), procedure: txt, result: txt, note: txt }))
    .max(200)
    .refine(unique),
  copies: z.record(
    key,
    z.object({
      source: id,
      decision,
      by: id.optional(),
      at: z.string().optional(),
      value: z.unknown().optional(),
    }),
  ),
  unchanged: z.boolean(),
  baselineReviewId: id.nullable(),
  tumourId: id.nullable(),
  evidence: z.array(id).default([]),
  missing: z.record(key, z.enum(['refused', 'notAsked', 'na'])).default({}),
});
export type Guide = z.infer<typeof guidedSchema>;
export type Review = EpisodeClinicalReview;
export type FieldMap = Record<string, string>;
export function newGuide(): Guide {
  return {
    examId: crypto.randomUUID(),
    visitId: crypto.randomUUID(),
    kind: 'full',
    reason: '',
    supersedesReviewId: null,
    appointmentId: null,
    fields: {},
    rows: {},
    smoking: [],
    packYears: null,
    teeth: {},
    plan: '',
    steps: [],
    planAccepted: false,
    interventions: [],
    copies: {},
    unchanged: false,
    baselineReviewId: null,
    tumourId: null,
    evidence: [],
    missing: {},
  };
}
export function packYears(periods: Guide['smoking']) {
  if (
    !periods.length ||
    periods.some((p) =>
      [p.daily, p.years].some((n) => !/^\d+(?:[.,]\d+)?$/.test(n) || Number(n.replace(',', '.')) <= 0),
    )
  )
    return null;
  return Number(
    periods
      .reduce(
        (sum, p) => sum + (Number(p.daily.replace(',', '.')) * Number(p.years.replace(',', '.'))) / 20,
        0,
      )
      .toFixed(4),
  );
}
const tnmPattern =
  /(yc|yp|c|p|r)?([TNM])(is|X|[0-9]+)([a-z]*?(?:\([^)]*\))?)(?=\s|[,;/]|$|(?:yc|yp|c|p|r)?[TNM])/g;
export function parseTNM(text: string) {
  const parts: Array<{ prefix: string; axis: string; category: string; suffix: string; raw: string }> = [];
  const rest = text.replace(tnmPattern, (raw, prefix, axis, category, suffix) => {
    parts.push({ prefix: prefix || '', axis, category, suffix, raw });
    return ' ';
  });
  return { parts, unparsed: rest.replace(/[,;/]/g, ' ').trim() };
}
/** Only the first occurrence of each axis is editable. Preserve other stages and free text verbatim. */
export function effectiveTNMText(row: FieldMap) {
  const remaining = new Set(['T', 'N', 'M']);
  const text = (row.original ?? '').replace(tnmPattern, (raw, prefix, axis, category, suffix) => {
    if (!remaining.delete(axis)) return raw;
    const data = row[axis] ?? axis + category + suffix;
    return data ? (row[axis + 'Prefix'] ?? prefix ?? '') + data : '';
  });
  const added = Array.from(remaining, (axis) => row[axis] && (row[axis + 'Prefix'] ?? '') + row[axis]);
  return [text.trim(), ...added].filter(Boolean).join(' ');
}
export function effectiveTNM(row: FieldMap) {
  return parseTNM(effectiveTNMText(row));
}
export function editTNM(row: FieldMap, axis: string, value: string, prefix: boolean): FieldMap {
  const part = parseTNM(row.original ?? '').parts.find((p) => p.axis === axis);
  const start = prefix ? value : (row[axis + 'Prefix'] ?? part?.prefix ?? '');
  const data = prefix ? (row[axis] ?? (part ? axis + part.category + part.suffix : '')) : value;
  const next = { ...row, [axis]: data, [axis + 'Prefix']: start };
  delete next.components;
  return next;
}
export function editTNMText(row: FieldMap, original: string) {
  const next = { ...row, original } as FieldMap;
  for (const axis of ['T', 'N', 'M']) {
    delete next[axis];
    delete next[axis + 'Prefix'];
  }
  delete next.components;
  return next;
}
export const kinds = {
  full: 'Teljes betegvizsgálat',
  control: 'Kontrollvizsgálat',
  treatment: 'Kezelési alkalom',
};
export function activeReviews(all: Review[]) {
  const replaced = new Set(all.map((r) => r.content.guided?.supersedesReviewId));
  return all.filter((r) => !replaced.has(r.id));
}
export function facts(g: Guide, reviews: Review[]) {
  const applicable = activeReviews(reviews).filter((r) => r.content.guided?.examId !== g.examId);
  const same = applicable.filter((r) => g.tumourId && r.content.guided?.tumourId === g.tumourId);
  const positive = (k: string) => same.find((r) => r.content.guided!.fields[k] === 'Igen');
  const site = same.find(
    (r) => r.content.guided?.fields.site && r.content.guided.fields.site !== 'Nem ismert',
  );
  const agenesis = new Set<string>();
  applicable.forEach((r) =>
    Object.entries(r.content.guided?.teeth ?? {}).forEach(([n, t]) => {
      if (t.status === 'absent') agenesis.add(n);
    }),
  );
  return {
    site,
    operation: positive('operation') ?? positive('newOperation'),
    irradiation: positive('irradiation') ?? positive('newRadiation'),
    agenesis,
  };
}
export function documented(g: Guide, history: Review[]) {
  const { agenesis } = facts(g, history);
  return fdi.filter((n) => {
    const t = g.teeth[n];
    if (g.copies['tooth' + n]?.decision === 'pending') return false;
    return t ? t.status !== 'blocked' || !!t.reason.trim() : agenesis.has(n);
  });
}
export function planSummary(g: Guide) {
  return g.steps
    .filter((s) => s.label.trim())
    .map((s) =>
      [s.tooth && s.tooth + '. fog', s.label, s.wait && s.wait + ' nap'].filter(Boolean).join(' · '),
    )
    .join('\n');
}
export function issues(g: Guide, history: Review[]) {
  const f = g.fields,
    h = facts(g, history);
  const items: { step: number; key: string; label: string }[] = [];
  const add = (step: number, key: string, label: string) => items.push({ step, key, label });
  const need = (k: keyof typeof labels) => {
    if (!f[k]?.trim()) add(1, k, labels[k]);
  };
  for (const [k, allowed] of Object.entries(answers))
    if (f[k] && !allowed.includes(f[k]))
      add(1, k, 'Érvénytelen válasz · ' + (labels[k as keyof typeof labels] ?? k));
  if (g.rows.surgeries?.some((r) => r.category === 'oncology' && !r.procedure?.trim()))
    add(1, 'operationSurgeries', 'Daganatsebészeti műtét megnevezése');
  if (g.rows.surgeries?.some((r) => r.category !== 'oncology' && !r.procedure?.trim()))
    add(1, 'surgeries', 'Műtét megnevezése');
  if (g.rows.allergies?.some((r) => r.status && !['Igazolt', 'Gyanú'].includes(r.status)))
    add(1, 'allergy', 'Érvénytelen allergiastátusz');
  if (g.rows.allergies?.length && ['Nem jelez', 'Nem ismert'].includes(f.allergy))
    add(1, 'allergy', 'Az allergiára adott válasz és a felsorolt allergének eltérnek.');
  if (g.rows.bloodThinners?.length && ['Nem', 'Nem ismert'].includes(f.anticoagulant))
    add(1, 'anticoagulant', 'A vérhígítóra adott válasz és a felsorolt készítmények eltérnek.');
  if (g.rows.relapses?.some((r) => r.type && !relapseTypes.includes(r.type)))
    add(1, 'relapses', 'Érvénytelen recidívatípus');
  if (g.rows.relapses?.length && ['Nem', 'Nem ismert'].includes(f.relapse))
    add(1, 'relapse', 'A recidívára adott válasz és a felsorolt események eltérnek.');
  if (g.rows.radiation?.some((r) => r.dose && (!/^\d+(?:[.,]\d+)?$/.test(r.dose) || r.unknown)))
    add(1, 'radiation', 'A dózis Gy-ben vagy ismeretlenként adható meg.');
  if (g.steps.some((s) => s.wait && !/^\d+$/.test(s.wait))) add(3, 'plan', 'Várakozás egész napokban');
  if (!g.plan.trim() && planSummary(g).length > 20000)
    add(3, 'plan', 'A közös összefoglaló legfeljebb 20 000 karakter lehet.');
  if (g.kind === 'full') {
    if (!g.reason) add(1, 'reason', 'Kezelés indoka');
    need('complaint');
    need('diagnosis');
    need('anticoagulant');
    need('allergy');
    if (g.reason === REASON_VALUES[1]) {
      need('defects');
      if (f.defects?.includes('Egyéb')) need('otherDefect');
    } else if (g.reason === REASON_VALUES[2]) {
      if (!h.site) need('site');
      if (!h.operation) need('operation');
      if (!h.irradiation) need('irradiation');
    } else if (g.reason === 'MRONJ') {
      need('indication');
      need('drugClass');
      need('jaw');
    }
    const done = documented(g, history).length;
    if (done < 32) add(2, 'teeth', 'Foghelyek · ' + done + '/32');
    if (!g.plan.trim() && !planSummary(g)) add(3, 'plan', 'Közös terv vagy konkrét kezelési lépés');
  } else if (g.kind === 'control') {
    if (
      !f.changes?.trim() &&
      !(g.unchanged && g.baselineReviewId && history.some((r) => r.id === g.baselineReviewId))
    )
      add(1, 'changes', 'Változás vagy korábbi állapot megerősítése');
  } else if (!g.interventions.length) add(3, 'interventions', 'Elvégzett beavatkozás');
  if (g.interventions.some((i) => !i.procedure.trim())) add(3, 'interventions', 'Beavatkozás megnevezése');
  if (g.steps.some((x) => !x.label.trim())) add(3, 'plan', 'A tervlépéshez adj meg ellátást.');
  if (g.copies.plan && g.copies.plan.decision !== 'skipped' && !g.planAccepted)
    add(3, 'plan', 'Átemelt terv jóváhagyása');
  for (const [k, v] of Object.entries(g.copies))
    if (v.decision === 'pending')
      add(
        k.startsWith('tooth') ? 2 : k === 'plan' ? 3 : 1,
        k,
        'Átemelés · ' + (labels[k as keyof typeof labels] ?? k.replace('tooth', 'Foghely ')),
      );
  return items;
}
export function warnings(g: Guide) {
  const f = g.fields;
  const keys = [
    'bno',
    'smoker',
    'alcohol',
    ...(f.anticoagulant === 'Igen' ? ['drug'] : []),
    ...(['Igazolt', 'Gyanú'].includes(f.allergy) ? ['allergen'] : []),
  ];
  return [
    ...(g.smoking.length && !packYears(g.smoking) ? ['Hiányos dohányzási időszak'] : []),
    ...(g.rows.allergies?.some((r) => r.name?.trim() && !r.status) ? ['Hiányzó allergiastátusz'] : []),
    ...(g.rows.bloodThinners?.some((r) => r.name?.trim() && !r.route) ? ['Vérhígító beadási módja'] : []),
    ...(g.rows.drinks?.length && annualLitres(g.rows.drinks) === null
      ? ['Hiányos vagy érvénytelen alkoholfogyasztási adatok']
      : []),
    ...(g.kind === 'full' ? keys.filter((k) => !f[k] && g.missing[k] !== 'refused') : []),
    ...Object.keys(f).filter((k) => f[k] === 'Nem ismert'),
  ].map((k) => (labels[k as keyof typeof labels] ?? k) + (f[k] ? ' · nem ismert' : ''));
}
export const draftSchema = z.object({
  guide: guidedSchema,
  day: clinicalDay,
  source: txt,
  note: txt,
  planVersion: z.number().int().nonnegative(),
  expectedVersion: z.number().int().nonnegative(),
  step: z.number().int().min(0).max(4),
});
