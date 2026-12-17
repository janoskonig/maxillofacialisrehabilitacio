import { describe, expect, it, vi } from 'vitest';
import { projectResearchChart, researchCases } from '@/lib/research-registry/clinical-observations';
import type { ChartRecords } from '@/lib/patient-chart/export-source';

const person = {
  id: 'private-patient-id',
  nev: 'Titkos Áron',
  taj: '001234567',
  email: 'secret@example.test',
  nem: 'ferfi',
};
function fixture(): ChartRecords {
  const full = (id: string, date: string, bno: string) => ({
    id,
    episode_id: 'episode-id',
    effective_on: date,
    version: 1,
    content: {
      reason: 'MRONJ',
      basics: person,
      guided: {
        kind: 'full',
        examId: id + '-exam',
        fields: {
          complaint: 'Fájdalom',
          diagnosis: person.nev,
          drug: person.email,
          bno,
          smoker: 'Dohányzik',
          stage: '1',
          amount: '1–2',
          anticoagulant: 'Igen',
        },
        teeth: { 11: { status: 'filled' } },
        plan: 'Titkos Áron terve',
        packYears: 10,
        rows: {
          surgeries: [
            { id: 'm2', day: '2018-03-15', procedure: 'Titkos Áron' },
            { id: 'm1', day: '2017-01-01', procedure: 'Másik műtét' },
          ],
          radiation: [
            { id: 'r2', dose: '12,5', start: '2025' },
            { id: 'r1', dose: '60', start: '2020' },
          ],
          tnm: [{ id: 'tnm', original: 'pT4a pN2b Titkos Áron' }],
        },
      },
    },
  });
  return {
    epizod: [
      { id: 'episode-id', status: 'closed', opened_at: '2025-01-01' },
      { id: 'other', status: 'paused', opened_at: '2025-05-01' },
    ],
    vizsgalat: [
      {
        id: 'control',
        episode_id: 'episode-id',
        effective_on: '2026-03-01',
        version: 2,
        content: {
          guided: {
            kind: 'control',
            fields: { stage: '2', anticoagulant: 'Nem', bno: 'C02' },
            teeth: { 11: { status: 'caries' } },
          },
        },
      },
      { ...full('old', '2025-03-01', 'C01'), current_review_id: 'corrected' },
      {
        ...full('corrected', '2025-03-01', 'C00'),
        version: 3,
        current_review_id: 'corrected',
        supersedes_review_id: 'old',
      },
    ],
    p: [
      {
        id: 'device-id',
        episode_id: 'episode-id',
        delivery_date: '2025-07-12',
        role: 'definitive',
        jaw: 'felso',
      },
    ],
    j: [{ id: 'repair-id', episode_id: 'other', prosthesis_id: 'device-id', reason: 'Törésjavítás' }],
    terv: [
      { id: 't1', episode_id: 'episode-id', approved: true, occurred_on: '2025-03-01', version: 1 },
      { id: 't2', episode_id: 'episode-id', approved: false, occurred_on: '2026-03-01', version: 2 },
    ],
    ohip: [
      {
        id: 'o1',
        episode_id: 'episode-id',
        timepoint: 'T0',
        total_score: 12,
        completed_by_patient: true,
        completed_at: '2025-01-14',
      },
    ],
  };
}

describe('de-identified episode and event projections', () => {
  it('uses the clinical date, independent baseline and repeat dates, current revisions, and no cross products', () => {
    const rows = projectResearchChart(fixture(), person, 'wide');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      vizsgalat_db: 2,
      indok: 'MRONJ',
      panasz: 'Fájdalom',
      bno_elso: 'C00',
      bno_utolso: 'C02',
      bno_elso_datum: '2025-03-01',
      bno_utolso_datum: '2026-03-01',
      smoker_elso: 'Dohányzik',
      smoker_utolso: null,
      smoker_utolso_datum: null,
      stage_elso: '1',
      stage_utolso: '2',
      fog_11_elso: 'filled',
      fog_11_utolso: 'caries',
      csomagev_elso: 10,
      amount_elso: '1–2',
      terv_eredeti_verzio: 1,
      terv_utolso_datum: null,
      ohip_t0_total_score: 12,
      ohip_t5_total_score: null,
      mutet01_datum: '2017-01-01',
      mutet02_datum: '2018-03-15',
      sugar01_dose: 60,
      sugar02_dose: 12.5,
      tnm01_komponens01: 'pT4a',
      tnm01_komponens02: 'pN2b',
      p01_atadas: '2025-07-12',
    });
    expect(rows[1]).toMatchObject({
      vizsgalat_db: 0,
      indok: null,
      j01_potlas: rows[0].p01_azon,
      j01_tipus: 'Törésjavítás',
    });
  });
  it('retains the replaced version in Long only and strips free text, contact data and raw keys', () => {
    const rows = projectResearchChart(fixture(), person, 'long');
    expect(rows.filter((r) => r.esemeny === 'vizsgalat')).toHaveLength(3);
    expect(rows.some((r) => r.ervenyes === false && r.bno === 'C01')).toBe(true);
    for (const text of [person.nev, person.id, person.email, person.taj, 'episode-id', 'device-id']) {
      expect(JSON.stringify([...rows, ...projectResearchChart(fixture(), person, 'wide')])).not.toContain(
        text,
      );
    }
  });
  it('keeps checked TNM, repeat injuries and medication columns without exporting free text', () => {
    const chart: ChartRecords = {
      epizod: [{ id: 'e' }],
      vizsgalat: [
        {
          episode_id: 'e',
          content: {
            guided: {
              kind: 'full',
              rows: {
                tnm: [{ original: 'pT4a pN2b M1', T: 'T3', TPrefix: 'yc', N: person.nev, M: '' }],
                accidents: [{ day: '2022', cause: 'Sport' }],
                medication: [{ name: person.nev, type: 'Kemoterápia · Immunterápia', dose: '12,5 mg' }],
                mronjDrugs: [{ name: 'Denosumab', dose: '120 mg' }],
              },
            },
          },
        },
      ],
    };
    const [row] = projectResearchChart(chart, person, 'wide');
    expect(row).toMatchObject({
      tnm01_komponens01: 'ycT3',
      baleset01_cause: 'Sport',
      gyogyszer01_type01: 'Kemoterápia',
      gyogyszer01_type02: 'Immunterápia',
      gyogyszer01_dose: 12.5,
      gyogyszer01_dose_unit: 'mg',
      mronj01_keszitmeny: 'Denosumab',
    });
    expect(row.tnm01_komponens02).toBeUndefined();
    const events = projectResearchChart(chart, person, 'long');
    expect(JSON.stringify(events)).not.toContain(person.nev);
    expect(events.find((r) => r.esemeny === 'mronj')?.keszitmeny).toBe('Denosumab');
  });
  it('ignores a row for an ineligible subject even if returned by the query', async () => {
    const query = vi.fn().mockResolvedValue({
      rows: [
        { patient_id: person.id, section: 'epizod', data: { id: 'e1' } },
        { patient_id: 'other-patient', section: 'epizod', data: { id: 'e2' } },
      ],
    });
    const result = await researchCases({ query }, [person], 'wide');
    expect(result.patientIds).toEqual([person.id]);
    expect(result.rows).toHaveLength(1);
    expect(query.mock.calls[0][1]).toEqual([[person.id]]);
  });
});
