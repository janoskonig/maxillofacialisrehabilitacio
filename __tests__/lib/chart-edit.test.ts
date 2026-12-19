import { expect, it } from 'vitest';
import { chartEditPacket, hasChartFields, importChartFields } from '@/lib/episode-clinical/chart-edit';
import { asContent, initialPacket, packetSchema, type Workspace } from '@/lib/episode-clinical/guide-data';
import { prepareExamPacket } from '@/lib/episode-clinical/exam-plan';
import { clinicalTemplate } from '@/lib/episode-clinical/model';
import type { Patient } from '@/lib/types';
import { clinicalFacts } from '@/components/patient-chart/snapshotFacts';

function setup(): Workspace {
  const template = clinicalTemplate({}, 'traumás sérülés');
  return {
    episode: { id: 'episode', status: 'open', reason: template.reason, chiefComplaint: 'Panasz' },
    template, templateProvenance: 'legacy_unreviewed', latestVersion: 0, current: null, history: [], availableReviews: [],
    guidedContext: {
      reviews: [], patientBasics: template.basics, appointments: [], draft: null, devices: [], legacy: template,
      hasOP: false, planVersion: 2, plan: 'Vizsgálat',
    },
  };
}

it('opens an untouched exam without inventing legacy observations', () => {
  const w = setup();
  expect(hasChartFields(w)).toBe(false);
  w.guidedContext.legacy = clinicalTemplate({
    diagnozis: 'Korábbi lelet', radioterapia: false, maxilladefektusVan: false,
    meglevoFogak: { 11: {}, 12: { status: 'M' }, 13: { base: 'filled', caries: true } },
    meglevoImplantatumok: { 12: 'Implantátum' },
  }, w.template.reason);
  const blank = chartEditPacket(w);
  expect(blank.guide.fields.complaint).toBe('Panasz');
  expect(blank.guide.plan).toBe('');
  expect(blank.planVersion).toBeUndefined();
  expect(blank.guide.fields.diagnosis).toBeUndefined();
  expect(hasChartFields(w)).toBe(true);
  const imported = packetSchema.parse(importChartFields(w, blank));
  expect(imported.guide.fields.diagnosis).toBe('Korábbi lelet');
  expect(imported.guide.fields.irradiation).toBeUndefined();
  expect(imported.ancillary.maxilladefektusVan).toBeNull();
  expect(imported.guide.teeth['11']).toBeUndefined();
  expect(imported.guide.teeth['12'].status).toBe('missing');
  expect(imported.guide.teeth['13'].status).toBe('caries');
  expect(imported.dental.meglevoImplantatumok?.['12']).toBe('Implantátum');
  expect(blank.guide.teeth).toEqual({});
});

it('preserves the examination identity on correction, isolates edits and resumes a draft first', () => {
  const w = setup();
  const original = chartEditPacket(w);
  original.ancillary.kortortenetiOsszefoglalo = 'Rögzített előzmények';
  w.current = {
    id: crypto.randomUUID(), episodeId: 'episode', patientId: 'patient', recordedAt: '2026-01-03T08:30:00Z',
    source: 'Vizsgálat', note: 'Megjegyzés', effectiveOn: '2026-01-03', version: 1, sourceReviewId: null,
    recordedBy: 'user', recorder: 'Orvos', content: asContent(original, [], w.template.reason),
  };
  w.latestVersion = 4;
  const next = chartEditPacket(w);
  expect(next.guide.examId).toBe(original.guide.examId);
  expect(next.guide.supersedesReviewId).toBe(w.current.id);
  expect(next.day).toBe(w.current.effectiveOn);
  expect(next.expectedVersion).toBe(4);
  next.guide.fields.complaint = 'Javítás';
  next.ancillary.kortortenetiOsszefoglalo = 'Másik szöveg';
  expect(w.current.content.guided?.fields.complaint).toBe('Panasz');
  expect(clinicalFacts({} as Patient, [w.current])).toContainEqual(expect.objectContaining({
    label: 'Kórtörténeti összefoglaló', value: 'Rögzített előzmények',
  }));
  const payload = initialPacket(w, 'control');
  w.guidedContext.draft = { id: 'draft', version: 3, payload, recordedAt: '2026-01-04T08:00:00Z' };
  expect(chartEditPacket(w)).toEqual(payload);
});

it('keeps old unfinished work separate from the plan and ignores incoming plan fields', () => {
  const draft = initialPacket(setup());
  draft.planVersion = 2;
  draft.guide.plan = 'Be nem fejezett terv';
  draft.guide.steps = [{ id: crypto.randomUUID(), label: 'Próba', tooth: '12', wait: '5', prosthesisId: crypto.randomUUID() }];
  draft.guide.copies.plan = { source: crypto.randomUUID(), decision: 'pending' };
  const clean = prepareExamPacket(draft);
  expect(clean.guide).toMatchObject({ plan: '', steps: [], copies: {} });
  expect(clean.guide.legacyPlanDraft).toBeUndefined();
  const resumed = packetSchema.parse(prepareExamPacket(draft, draft));
  expect(resumed.guide.legacyPlanDraft).toEqual({
    plan: draft.guide.plan, steps: draft.guide.steps, planVersion: 2,
    planAccepted: false, copy: draft.guide.copies.plan,
  });
  expect(resumed.guide.copies.plan).toBeUndefined();
  const edited = structuredClone(resumed);
  edited.guide.legacyPlanDraft!.plan = 'Másik szöveg';
  expect(prepareExamPacket(edited, resumed)).toEqual(resumed);
});

it('takes the historical plan and device links of a correction only from the saved review', () => {
  const draft = initialPacket(setup());
  const original = structuredClone(draft.guide);
  original.plan = 'Eredeti terv';
  original.steps = [{ id: crypto.randomUUID(), label: 'Próba', tooth: '12', wait: '5', prosthesisId: crypto.randomUUID() }];
  original.planAccepted = true;
  draft.guide.supersedesReviewId = crypto.randomUUID();
  draft.guide.plan = 'Új terv';
  const restored = prepareExamPacket(draft, undefined, original);
  expect(restored.guide).toMatchObject({ plan: original.plan, steps: original.steps, planAccepted: true });
  expect(restored.guide.legacyPlanDraft).toBeUndefined();
});
