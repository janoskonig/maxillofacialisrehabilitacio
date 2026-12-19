import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import * as XLSX from 'xlsx';
import { EventHistory, Findings, Transfer } from '@/components/episode-overview/guide/ReviewData';
import {
  editTNM, editTNMText, effectiveTNM, effectiveTNMText, newGuide, issues, warnings, type Review,
} from '@/lib/episode-clinical/guide';
import { normalizeGuide, type Packet } from '@/lib/episode-clinical/guide-data';
import { patientWorkbook } from '@/lib/patient-chart/patient-export';
import { projectResearchChart } from '@/lib/research-registry/clinical-observations';

const privateNote = 'Személyes megjegyzés';
const original = 'ypT2 pN2b(sn) cM0';
function sample() {
  const g = newGuide();
  g.fields = {
    diagnosis: 'Foghiány',
    comorbidities: 'Hypertonia; Diabetes mellitus; Egyéb',
    comorbidityOther: privateNote,
    anticoagulant: 'Igen',
    alcohol: 'Hetente',
    site: 'Szájfenék',
    histology: 'Laphámrák',
    diagnosed: '2021-08',
    tumourSide: 'Bal',
    relapse: 'Igen',
    operation: 'Igen',
  };
  g.tumourId = crypto.randomUUID();
  const tnm = editTNM({ id: 'stage', original, source: privateNote }, 'N', 'N1a', false);
  g.rows = {
    tnm: [{ ...tnm, components: JSON.stringify(effectiveTNM(tnm)) }],
    surgeries: [
      { id: 's1', procedure: 'Parciális glossectomia', category: 'oncology', day: '2021',
        region: 'Nyelv · Szájfenék', side: 'Bal', institution: privateNote },
    ],
    relapses: [
      { id: 'r2', type: 'Regionális', site: 'Nyak', day: '2025-11' },
      { id: 'r1', type: 'Lokális', site: 'Szájfenék', day: '2023' },
    ],
    bloodThinners: [{ id: 'b1', name: 'Apixabán (Eliquis)', route: 'Per os' }],
    allergies: [
      { id: 'a1', name: 'Penicillin', status: 'Igazolt', reaction: privateNote },
      { id: 'a2', name: 'Nikkel', status: 'Gyanú', reaction: 'Kontakt dermatitis' },
    ],
    drinks: [{ id: 'd1', kind: 'beer', ml: '500', abv: '4,5', count: '2', period: 'week' }],
  };
  const guided = normalizeGuide(g);
  const content = { guided, reason: 'Egyéb', anamnesis: { diagnozis: g.fields.diagnosis } };
  const review = { id: 'r', content, version: 1, effectiveOn: '2026-03-01', episodeId: 'e' } as Review;
  const chart = {
    beteg: [{ id: 'subject' }],
    epizod: [{ id: review.episodeId }],
    vizsgalat: [{ id: review.id, episode_id: review.episodeId, effective_on: review.effectiveOn, content }],
  };
  return { guided, review, chart };
}

describe('Vezetett anamnézis összesítése és exportja', () => {
  it('külön marad a zárójelentés, a kézi pontosítás és a nem értelmezett szöveg', () => {
    const raw = '  pT2pN2b, pN3a; bizonytalan  ';
    const first = editTNM({ original: raw, components: 'régi' }, 'N', 'N1c', false);
    const edited = editTNM(editTNM(first, 'N', 'yc', true), 'M', 'M0', false);
    expect(edited.original).toBe(raw);
    expect(edited.components).toBeUndefined();
    expect(effectiveTNM(edited).parts.map((p) => p.raw)).toEqual(['pT2', 'ycN1c', 'pN3a', 'M0']);
    expect(effectiveTNM(edited).unparsed).toBe('bizonytalan');
    expect(effectiveTNMText(editTNM({}, 'M', 'M0', false))).toBe('M0');
    expect(effectiveTNMText(editTNM({ original }, 'T', '', false))).toBe('pN2b(sn) cM0');
    expect(editTNMText(edited, 'egyedi')).toEqual({ original: 'egyedi' });
  });
  it('az opcionális részletek hiánya csak figyelmeztetés, a műtétek hibái a saját blokkjukra mutatnak', () => {
    const { guided: g } = sample();
    g.kind = 'control';
    g.fields.changes = 'Kontroll';
    g.rows.bloodThinners[0].route = '';
    g.rows.allergies[1].status = '';
    g.rows.drinks[0].abv = '110';
    expect(issues(g, [])).toEqual([]);
    expect(warnings(g)).toHaveLength(3);
    g.rows.surgeries[0].procedure = '';
    g.rows.surgeries.push({ id: 's2' });
    expect(issues(g, []).map((i) => i.key)).toEqual(['operationSurgeries', 'surgeries']);
  });
  it('a leleten és a kórelőzményben látszik az eredeti és a pontosított TNM és minden recidíva', () => {
    const { guided, review } = sample();
    const view = render(<Findings g={guided} />);
    const text = () => view.container.textContent;
    for (const value of ['Tiszta szesz (liter/év)', 'Sör', 'Per os', 'Gyanú', 'Igazolt', 'Kontakt dermatitis'])
      expect(text()).toContain(value);
    expect(text()).not.toContain('NPrefix');
    expect(text()).not.toContain('oncology');
    view.rerender(<EventHistory reviews={[review]} />);
    for (const value of [original, 'ypT2 pN1a cM0', 'Regionális', 'Lokális', 'Parciális glossectomia'])
      expect(text()).toContain(value);
    view.rerender(<Transfer p={{ step: 1, guide: newGuide() } as Packet} reviews={[review]} onChange={() => {}} />);
    expect(text()).toContain('Penicillin (Igazolt');
    expect(text()).toContain('Nikkel (Gyanú · Kontakt dermatitis)');
    expect(text()).toContain('2.34 liter tiszta szesz/év');
  });
  it('a régi terv a mentett leletben megmarad, de nem ajánlja fel átemelésre', () => {
    const { review } = sample();
    const archived = newGuide();
    archived.plan = 'Az akkori terv';
    archived.steps = [{ id: crypto.randomUUID(), label: 'Fogpróba', tooth: '', wait: '', prosthesisId: null }];
    const view = render(<Findings historical g={archived} />);
    expect(view.container.textContent).toContain(archived.plan);
    expect(view.container.textContent).toContain('Fogpróba');
    const prior = { ...review, content: { ...review.content, guided: archived } };
    const guide = newGuide();
    guide.copies.plan = { source: review.id, decision: 'pending' };
    for (const step of [1, 2, 3]) {
      view.rerender(<Transfer p={{ step, guide } as Packet} reviews={[prior]} onChange={() => {}} />);
      expect(view.container.textContent).toBe('');
    }
    view.rerender(<Transfer p={{ step: 1, guide } as Packet} reviews={[prior, { ...review, id: 'r2' }]} onChange={() => {}} />);
    expect(view.container.textContent).toContain('Penicillin');
    expect(view.container.textContent).not.toContain(archived.plan);
  });
  it('az egysoros Excelbe számként kerül az éves mennyiség, minden esemény és az eredeti TNM megmarad', () => {
    const { chart } = sample();
    const book = XLSX.read(patientWorkbook(chart, 'https://test.local'), { type: 'buffer' });
    const records = XLSX.utils.sheet_to_json(book.Sheets.Betegkarton);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      e01_vizsgalat01_content_guided_fields_alcohol_litres: 2.34,
      e01_vizsgalat01_content_guided_rows_drinks01_abv: 4.5,
      e01_vizsgalat01_content_guided_rows_relapses01_day: '2023',
      e01_vizsgalat01_content_guided_rows_relapses02_day: '2025-11',
      e01_vizsgalat01_content_guided_rows_tnm01_original: original,
      e01_vizsgalat01_content_guided_rows_tnm01_components_parts02_raw: 'pN1a',
      e01_vizsgalat01_content_guided_rows_allergies01_reaction: privateNote,
    });
  });
  it('a kutatási táblákban a pontosított komponensek és az engedélyezett kategóriák szerepelnek', () => {
    const { chart } = sample();
    const [wide] = projectResearchChart(chart, chart.beteg[0], 'wide');
    const events = projectResearchChart(chart, chart.beteg[0], 'long');
    expect(wide).toMatchObject({
      alcoholLitres_elso: 2.34, comorbidities01_elso: 'Hypertonia',
      daganat01_oldalisag: 'Bal', daganat01_szovettan: 'Laphámrák',
      recidiva01_type: 'Lokális', recidiva02_datum: '2025-11',
      mutet01_onkologiai: true, mutet01_region02: 'Szájfenék',
      allergia01_status: 'Igazolt', allergia02_status: 'Gyanú',
      verhigito01_route: 'Per os', ital01_abv: 4.5, tnm01_komponens02: 'pN1a',
    });
    expect(events.filter((e) => e.esemeny === 'recidiva')).toHaveLength(2);
    for (const value of [privateNote, original, 'Kontakt dermatitis'])
      expect(JSON.stringify([wide, events])).not.toContain(value);
  });
});
