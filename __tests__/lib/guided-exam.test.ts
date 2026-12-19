import { describe, it, expect } from 'vitest';
import {
  issues,
  newGuide,
  facts,
  documented,
  fdi,
  packYears,
  editTNM,
  editTNMText,
  effectiveTNMText,
  parseTNM,
  activeReviews,
  type Guide,
  type Review,
} from '@/lib/episode-clinical/guide';
import { decide, copyItem, normalizeGuide, packetSchema } from '@/lib/episode-clinical/guide-data';
import { REASON_VALUES } from '@/lib/types/episode';
const uid = () => crypto.randomUUID();
const reference = (g: Guide) => ({ id: uid(), effectiveOn: '2026-03-01', content: { guided: g } }) as Review;
function ready() {
  const g = newGuide();
  g.reason = REASON_VALUES[0];
  g.fields = { complaint: 'Pótlás', diagnosis: 'Hiány', anticoagulant: 'Nem ismert', allergy: 'Gyanú' };
  for (const n of fdi) g.teeth[n] = { status: 'missing', reason: '' };
  return g;
}
describe('Ötlépéses vizsgálat', () => {
  it.each(REASON_VALUES.map((reason, i) => ({ reason, count: [5, 6, 8, 8][i] })))(
    '$reason · $count válasz',
    ({ reason, count }) => {
      const g = newGuide();
      g.reason = reason;
      expect(issues(g, []).filter((x) => x.step === 1)).toHaveLength(count - 1);
    },
  );
  it('csak értelemszerű vérhígító-válasz fogadható el és a stádium lehet 0', () => {
    const g = ready();
    g.reason = 'MRONJ';
    Object.assign(g.fields, {
      stage: '0',
      indication: 'Osteoporosis',
      drugClass: 'Biszfoszfonát',
      jaw: 'Maxilla',
    });
    expect(issues(g, [])).toEqual([]);
    g.fields.anticoagulant = 'na';
    expect(issues(g, [])[0].key).toBe('anticoagulant');
  });
  it('önálló fogcsírahiány és a meg nem vizsgálható helyek', () => {
    const g = ready();
    g.reason = REASON_VALUES[1];
    g.fields.defects = 'Fogcsírahiány';
    const prev = ready();
    prev.teeth['28'].status = 'absent';
    delete g.teeth['27'];
    delete g.teeth['28'];
    expect(documented(g, [])).toHaveLength(30);
    const review = reference(prev);
    expect(documented(g, [review])).toHaveLength(31);
    g.teeth['27'] = { status: 'blocked', reason: '' };
    expect(issues(g, [review])[0].step).toBe(2);
    g.teeth['27'].reason = 'Szájnyitási akadály';
    expect(issues(g, [review])).toEqual([]);
  });
  it('átemelés megtartja a gyanút, a kitöltött célra nem ír rá', () => {
    const src = reference(ready()),
      g = newGuide();
    const copy = copyItem(g, src.content.guided!, src.id, 'allergy');
    expect(copy.copies.allergy.decision).toBe('pending');
    expect(decide(copy, 'allergy', 'confirmed').fields.allergy).toBe('Gyanú');
    expect(decide(copy, 'allergy', 'skipped').fields.allergy).toBeUndefined();
    g.fields.allergy = 'Nem jelez';
    expect(copyItem(g, src.content.guided!, src.id, 'allergy')).toBe(g);
  });
  it('egy dohányzási időszak csak egyszer szerepel, hiányos adatsor esetén nincs összeg', () => {
    const g = ready();
    g.fields.smoker = 'Leszokott';
    g.smoking = [
      { id: uid(), daily: '10', years: '12' },
      { id: uid(), daily: '20', years: '4' },
    ];
    const twice = copyItem(copyItem(newGuide(), g, uid(), 'smoker'), g, uid(), 'smoker');
    expect(normalizeGuide(twice).packYears).toBe(10);
    expect(packYears([...g.smoking, { id: uid(), daily: '', years: '5' }])).toBeNull();
    expect(packetSchema.shape.guide.safeParse({ ...g, smoking: [...g.smoking, g.smoking[0]] }).success).toBe(
      false,
    );
  });
  it('az azonosított daganat korábbi besugárzása új sorozatot nem hoz létre', () => {
    const old = ready();
    old.reason = REASON_VALUES[2];
    old.tumourId = uid();
    old.fields.site = 'Nyelv';
    old.fields.irradiation = 'Igen';
    old.fields.operation = 'Igen';
    old.rows.radiation = [{ id: uid(), dose: '60' }];
    const g = ready();
    g.reason = old.reason;
    g.tumourId = old.tumourId;
    g.fields.newRadiation = 'Nem';
    const r = reference(old);
    expect(issues(g, [r])).toEqual([]);
    expect(g.rows.radiation).toBeUndefined();
    g.tumourId = uid();
    expect(issues(g, [r])).toHaveLength(3);
    g.tumourId = old.tumourId;
    const fixed = reference({
      ...old,
      fields: { ...old.fields, irradiation: 'Nem' },
      supersedesReviewId: r.id,
    });
    expect(activeReviews([r, fixed])).toEqual([fixed]);
    expect(facts(g, [fixed, r]).irradiation).toBeUndefined();
  });
  it('a TNM bizonytalan része és a hiányzó tengely megmarad', () => {
    const src = 'ypT4a pN2b(sn) bizonytalan';
    const edited = editTNM({ original: src }, 'N', 'N1a', false);
    expect(edited.original).toBe(src);
    expect(effectiveTNMText(edited)).toBe('ypT4a pN1a bizonytalan');
    expect(parseTNM(edited.original).parts.map((x) => x.axis)).toEqual(['T', 'N']);
    expect(parseTNM(src).parts[1].suffix).toBe('b(sn)');
    expect(editTNMText(edited, src).N).toBeUndefined();
  });
  it('kontrollnál előzmény, kezelésnél beavatkozás kell', () => {
    const g = newGuide(),
      prev = reference(ready());
    g.kind = 'control';
    g.unchanged = true;
    expect(issues(g, [prev])).toHaveLength(1);
    g.baselineReviewId = prev.id;
    expect(issues(g, [prev])).toHaveLength(0);
    g.kind = 'treatment';
    g.appointmentId = uid();
    expect(issues(g, [prev])[0].key).toBe('interventions');
  });
  it('a klinikai adatfelvételhez sem terv, sem verzió nem kell, és terv nem emelhető át', () => {
    const g = ready();
    const previous = ready();
    previous.plan = 'Korábbi terv';
    previous.steps.push({ id: uid(), label: 'Lenyomat', wait: '5', prosthesisId: uid(), tooth: '' });
    expect(copyItem(g, previous, uid(), 'plan')).toBe(g);
    const parsed = packetSchema.shape.guide.parse({ ...g, plan: undefined, steps: undefined, planAccepted: undefined });
    expect(parsed).toMatchObject({ plan: '', steps: [], planAccepted: false });
    expect(issues(parsed, [])).toEqual([]);
  });

  it.each(['full', 'control', 'treatment'] as const)('a régi piszkozat tervadatai nem akadályozzák a vizsgálatot · %s', kind => {
    const g = ready();
    g.kind = kind;
    g.fields.changes = 'Javult';
    g.interventions = [{ id: uid(), procedure: 'Igazítás', result: '', note: '', prosthesisId: null }];
    g.steps = [{ id: uid(), label: '', wait: '?', prosthesisId: uid(), tooth: '' }];
    g.copies.plan = { source: uid(), decision: 'pending' };
    expect(issues(g, [])).toEqual([]);
    g.copies.allergy = { source: uid(), decision: 'pending' };
    expect(issues(g, []).map(issue => issue.key)).toEqual(['allergy']);
  });
});
