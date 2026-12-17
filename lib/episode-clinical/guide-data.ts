import { z } from 'zod';
import { normalizeHistory } from './history';
import { effectiveTNMText } from './guide';
import type { HabitSubmission } from '@/lib/portal-habits';
import { canonical } from '@/lib/prosthesis-lifecycle/model';
import {
  clinicalContentSchema,
  clinicalTemplate,
  hasDentalData,
  episodeDentalSchema,
  type EpisodeClinicalContent,
  type EpisodeClinicalReview,
  type EpisodeClinicalWorkspace,
} from './model';
import { draftSchema, facts, fdi, newGuide, packYears, planSummary, transferable, type Guide } from './guide';
import { REASON_VALUES } from '@/lib/types/episode';
import { budapestToday } from '@/lib/aftercare/model';
import { normalizeToothData } from '@/lib/tooth-data';

export const packetSchema = draftSchema.extend({
  dental: episodeDentalSchema,
  basics: clinicalContentSchema.innerType().shape.basics,
  ancillary: clinicalContentSchema.innerType().shape.anamnesis,
});
export type Packet = z.infer<typeof packetSchema>;
export const commandSchema = z.object({
  action: z.enum(['draft', 'final']),
  id: z.string().uuid(),
  requestKey: z.string().uuid(),
  version: z.number().int().min(0),
  payload: packetSchema,
});
export type Command = z.infer<typeof commandSchema>;
export type GuidedContext = {
  portalHabits?: HabitSubmission[];
  draft: { id: string; version: number; payload: Packet; recordedAt: string } | null;
  reviews: EpisodeClinicalReview[];
  patientBasics: Packet['basics'];
  legacy: EpisodeClinicalContent;
  devices: { id: string; label: string; jaw: string; role: string }[];
  planVersion: number;
  plan: string;
  hasOP: boolean;
  appointments: { id: string; day: string }[];
};
export type Workspace = EpisodeClinicalWorkspace & { guidedContext: GuidedContext };
export function initialPacket(w: Workspace, kind: Guide['kind'] = 'full'): Packet {
  const g = newGuide(),
    ctx = w.guidedContext;
  g.kind = kind;
  g.baselineReviewId = kind === 'control' ? (w.current?.id ?? null) : null;
  if (kind !== 'full') g.reason = w.episode.reason ?? '';
  g.plan = ctx.plan;
  const empty = clinicalTemplate({}, REASON_VALUES[0]);
  return {
    guide: g,
    day: budapestToday(),
    step: 0,
    note: '',
    source: 'Saját vizsgálat és a beteg kikérdezése',
    expectedVersion: w.latestVersion,
    planVersion: ctx.planVersion,
    basics: ctx.patientBasics,
    dental: empty.dental!,
    ancillary: empty.anamnesis,
  };
}
export function normalizeGuide(guide: Guide) {
  const g = normalizeHistory(guide);
  for (const [k, v] of Object.entries(g.fields)) if (v?.trim()) delete g.missing[k];
  const excluded: Record<string, boolean> = {
    drug: g.fields.anticoagulant === 'Nem',
    allergen: g.fields.allergy === 'Nem jelez',
    quit: ['Soha nem dohányzott', 'Dohányzik'].includes(g.fields.smoker),
    amount: ['Soha', 'Korábban fogyasztott'].includes(g.fields.alcohol),
  };
  for (const [k, na] of Object.entries(excluded)) {
    if (na && !g.fields[k]) g.missing[k] = 'na';
    else if (g.missing[k] === 'na') delete g.missing[k];
  }
  g.packYears = ['Dohányzik', 'Leszokott'].includes(g.fields.smoker) ? packYears(g.smoking) : null;
  return g;
}
export function drugRow(k: string) {
  const match = /^(medication|mronjDrugs)_([a-f0-9-]{36})$/i.exec(k);
  return match ? { key: match[1], id: match[2] } : null;
}
// A copied observation and its details share one review decision. Keep legacy
// string-only data readable without guessing rows from previous free text.
function detailKey(k: string) {
  return k === 'drug' ? 'bloodThinners' : k === 'allergy' ? 'allergies' : k === 'alcohol' ? 'drinks' : null;
}
export function copyValue(g: Guide, k: string) {
  const drug = drugRow(k);
  if (drug) return g.rows[drug.key]?.find((r) => r.id === drug.id);
  if (k === 'plan')
    return { plan: g.plan, steps: g.steps.map(({ label, tooth, wait }) => ({ label, tooth, wait })) };
  const group = detailKey(k);
  if (group && g.rows[group]?.length) return { value: g.fields[k], rows: g.rows[group] };
  if (k === 'comorbidities' && g.fields.comorbidityOther)
    return { value: g.fields[k], other: g.fields.comorbidityOther };
  if (k === 'smoker') return { smoker: g.fields.smoker, smoking: g.smoking };
  if (k.startsWith('tooth')) return g.teeth[k.slice(5)];
  return g.fields[k];
}
export function copyAllowed(k: string) {
  return (
    !!drugRow(k) ||
    transferable.includes(k) ||
    k === 'plan' ||
    (k.startsWith('tooth') && fdi.includes(k.slice(5)))
  );
}
export function hasValue(g: Guide, k: string) {
  if (drugRow(k)) return !!copyValue(g, k);
  if (k === 'plan') return !!(g.plan.trim() || g.steps.length);
  if (k.startsWith('tooth')) return !!g.teeth[k.slice(5)];
  const group = detailKey(k);
  if (group && g.rows[group]?.length) return true;
  if (k === 'comorbidities' && g.fields.comorbidityOther?.trim()) return true;
  return !!g.fields[k]?.trim() || (k === 'smoker' && !!g.smoking.length);
}
export function eligibleCopyTarget(g: Guide, k: string) {
  if (k === 'drug') return g.fields.anticoagulant === 'Igen';
  if (k === 'amount') return ['Alkalmanként', 'Hetente', 'Naponta'].includes(g.fields.alcohol);
  if (k === 'quit') return g.fields.smoker === 'Leszokott';
  if (k === 'allergen') return !g.rows.allergies?.length && ['Gyanú', 'Igazolt'].includes(g.fields.allergy);
  if (drugRow(k)?.key === 'medication') return g.fields.chemo === 'Igen';
  return true;
}
export function copyItem(current: Guide, previous: Guide, source: string, k: string): Guide {
  if (!copyAllowed(k) || !eligibleCopyTarget(current, k) || hasValue(current, k) || !hasValue(previous, k))
    return current;
  const next = structuredClone(current);
  const drug = drugRow(k);
  if (drug) {
    if (drug.key === 'medication' && current.fields.chemo !== 'Igen') return current;
    next.rows[drug.key] = [
      ...(next.rows[drug.key] ?? []),
      { ...previous.rows[drug.key].find((x) => x.id === drug.id)! },
    ];
  } else if (k === 'plan') {
    next.plan = previous.plan;
    next.steps = previous.steps.map((s) => ({ ...s, id: crypto.randomUUID(), prosthesisId: null }));
    next.planAccepted = false;
  } else if (k.startsWith('tooth')) {
    const n = k.slice(5),
      t = previous.teeth[n];
    if (t.status === 'absent' || t.status === 'blocked') return current;
    next.teeth[n] = { ...t };
  } else {
    if (k === 'allergen' && previous.rows.allergies?.length) return current;
    if (previous.fields[k] !== undefined) next.fields[k] = previous.fields[k];
    if (k === 'comorbidities' && previous.fields.comorbidityOther)
      next.fields.comorbidityOther = previous.fields.comorbidityOther;
    const group = detailKey(k);
    if (group && previous.rows[group]?.length) next.rows[group] = structuredClone(previous.rows[group]);
    if (k === 'smoker') next.smoking = structuredClone(previous.smoking);
  }
  next.copies[k] = { source, decision: 'pending' };
  return normalizeHistory(next);
}
export function decide(g: Guide, k: string, decision: Guide['copies'][string]['decision']) {
  const next = structuredClone(g);
  if (!next.copies[k]) return next;
  next.copies[k].decision = decision;
  if (decision === 'skipped') {
    const drug = drugRow(k);
    if (drug) next.rows[drug.key] = next.rows[drug.key]?.filter((x) => x.id !== drug.id) ?? [];
    else if (k === 'plan') {
      next.steps = [];
      next.plan = '';
      next.planAccepted = false;
    } else if (k.startsWith('tooth')) delete next.teeth[k.slice(5)];
    else {
      delete next.fields[k];
      const group = detailKey(k);
      if (group) delete next.rows[group];
      if (k === 'comorbidities') delete next.fields.comorbidityOther;
      if (k === 'allergy' && g.rows.allergies?.length) delete next.fields.allergen;
      if (k === 'alcohol') delete next.fields.alcoholLitres;
      if (k === 'smoker') next.smoking = [];
    }
  }
  return next;
}
export function copyEqual(a: Guide, b: Guide, k: string) {
  return canonical(copyValue(a, k)) === canonical(copyValue(b, k));
}
const booleanValue = (x: string) => (x === 'Igen' ? true : x === 'Nem' ? false : null);
export function asContent(
  p: Packet,
  reviews: EpisodeClinicalReview[],
  reason: EpisodeClinicalContent['reason'],
): EpisodeClinicalContent {
  const g = normalizeGuide(p.guide),
    f = g.fields,
    history = facts(g, reviews);
  const result = clinicalTemplate({}, reason);
  result.basics = p.basics;
  result.guided = g;
  const a = (result.anamnesis = { ...p.ancillary });
  a.diagnozis = f.diagnosis || null;
  a.bno = f.bno || null;
  a.alkoholfogyasztas = [f.alcohol, f.amount, f.alcoholLitres && f.alcoholLitres + ' l tiszta szesz/év'].filter(Boolean).join(' · ') || null;
  a.dohanyzasSzam = f.smoker
    ? [f.smoker, g.packYears != null ? g.packYears + ' csomagév' : null].filter(Boolean).join(' · ')
    : null;
  a.radioterapia = history.irradiation || f.newRadiation === 'Igen' ? true : booleanValue(f.irradiation);
  a.chemoterapia = booleanValue(f.chemo);
  a.szovettaniDiagnozis = f.histology || null;
  a.tnmStaging = g.rows.tnm?.map((r) => r.original?.trim() ? r.original : effectiveTNMText(r)).join('\n') || null;
  a.radioterapiaDozis =
    g.rows.radiation
      ?.map((r) => (r.dose ? r.dose + ' Gy' : r.unknown))
      .filter(Boolean)
      .join(' / ') || null;
  a.radioterapiaDatumIntervallum =
    g.rows.radiation?.map((r) => [r.start, r.end].filter(Boolean).join(' – ')).join(' / ') || null;
  a.veleszuletettRendellenessegek = f.defects?.split(' · ') ?? [];
  a.balesetIdopont = /^\d{4}-\d\d-\d\d$/.test(f.accident) ? f.accident : null;
  a.balesetEtiologiaja = f.cause || null;
  a.balesetEgyeb = f.injury || null;
  result.surgeries = (g.rows.surgeries ?? [])
    .filter((r) => r.procedure?.trim())
    .map((r) => ({
      id: r.id,
      procedure: r.procedure,
      institution: r.institution || '',
      source: r.source || p.source,
      indication: r.indication || '',
      occurredOn: /^\d{4}-\d\d-\d\d$/.test(r.day) ? r.day : null,
      approximateDate: /^\d{4}-\d\d-\d\d$/.test(r.day) ? '' : r.day || '',
    }));
  result.surgicalHistory = result.surgeries.length ? 'documented' : f.surgery === 'Nem' ? 'none' : 'unknown';
  const dental = structuredClone(p.dental);
  dental.meglevoFogak ??= {};
  for (const n of fdi) {
    const t =
      g.teeth[n] ?? (g.kind === 'full' && history.agenesis.has(n) ? { status: 'absent', reason: '' } : null);
    if (!t) continue;
    if (t.status === 'blocked') {
      delete dental.meglevoFogak[n];
      continue;
    }
    const old = normalizeToothData(dental.meglevoFogak[n]) ?? {};
    const base =
      t.status === 'caries'
        ? old.base && old.base !== 'missing'
          ? old.base
          : 'sound'
        : t.status === 'absent'
          ? 'missing'
          : t.status;
    dental.meglevoFogak[n] = {
      ...old,
      base,
      caries: t.status === 'caries' || (old.base === base && !!old.caries),
      ...(t.status === 'absent' ? { description: 'Igazolt fogcsírahiány' } : {}),
    };
  }
  if (g.kind !== 'full' && !hasDentalData(dental)) delete result.dental;
  else result.dental = dental;
  return result;
}
export function narrative(g: Guide) {
  return g.plan.trim() || planSummary(g);
}
