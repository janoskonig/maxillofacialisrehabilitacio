import { describe, expect, it } from 'vitest';
import { emptyLayers, type ClinicalLayers, type StateEvidence } from '@/lib/prosthesis-lifecycle/model';
import { stateEvents } from '@/lib/tooth-history/states';

const layers = (teeth: ClinicalLayers['teeth']): ClinicalLayers => ({ ...emptyLayers(), teeth });
function state(id: string, day: string, data: ClinicalLayers, previous?: ClinicalLayers): StateEvidence {
  return {
    id, event_id: 'event-' + id, occurred_on: day, occurred_at: null, recorded_at: '2026-03-08T10:00:00Z',
    mode: previous ? 'change' : 'assessment', layers: data, expected_before: previous ?? null,
  };
}

describe('Fogankénti státusztörténet', () => {
  it('a klinikai sorrendből építi az előtte és utána értékeket, külön kezeli a rögzítés napját', () => {
    const initial = layers({ 11: { base: 'sound' } });
    const updated = layers({ 11: { base: 'filled', surfaces: { distal: 'filling' } } });
    const rows = stateEvents([
      { ...state('b', '2026-02-02', updated, initial), occurred_at: '2026-02-02T10:20:00Z', note: 'Kontroll' },
      state('a', '2026-01-01', initial),
    ], []);
    expect(rows.map(e => e.id)).toEqual(['a-11', 'b-11']);
    expect(rows[0]).toMatchObject({ day: '2026-01-01', after: 'Ép' });
    expect(rows[0].at).toBeUndefined();
    expect(rows[1]).toMatchObject({ before: 'Ép', after: expect.stringMatching(/Tömött.*disztális/),
      at: '2026-02-02T10:20:00Z', recordedAt: '2026-03-08T10:00:00Z', note: 'Kontroll' });
  });

  it('az ismételt vizsgálatot jelzi, a másik fog változását nem könyveli újabb vizsgálatnak', () => {
    const baseline = layers({ 21: { status: 'F' } });
    const rows = stateEvents([
      state('a', '2026-01-01', baseline),
      state('b', '2026-01-02', baseline),
      state('c', '2026-01-03', layers({ 22: { status: 'D' } }), emptyLayers()),
      state('d', '2026-01-04', baseline, baseline),
    ], []);
    const tooth = rows.filter(e => e.teeth.includes(21));
    expect(tooth.map(e => e.day)).toEqual(['2026-01-01', '2026-01-02', '2026-01-04']);
    expect(tooth[1]).toMatchObject({ title: 'Változatlan státusz', after: 'Tömött' });
    expect(rows.find(e => e.id === 'c-22')?.after).toBe('Szuvas');
  });

  it('az implantátum és a pótlás külön réteg, az eltávolítás is az adott fog helyén látszik', () => {
    const device = { crown: { tooth: 36, role: 'implant_single_crown_screwed' } };
    const initial = { ...layers({ 36: { base: 'missing' } }),
      implants: { 36: { present: true, description: 'Régi implantátum' } }, prostheses: device };
    const rows = stateEvents([
      state('a', '2026-01-01', initial),
      state('b', '2026-02-01', { ...emptyLayers(), prostheses: { crown: null } }, { ...emptyLayers(), prostheses: device }),
    ], []);
    expect(rows).toHaveLength(2);
    expect(rows[0].after).toMatch(/Hiányzó.*Implantátum.*Régi implantátum.*Szólókorona csavarozott/);
    expect(rows[1]).toMatchObject({ teeth: [36], before: rows[0].after, after: expect.stringContaining('Régi implantátum') });
    expect(rows[1].after).not.toContain('Szólókorona');
  });

  it('az importált státuszt egyszer mutatja, az üres jelölést nem értelmezi ép fognak', () => {
    const fogak = { 11: { status: 'M' }, 12: {} };
    const imported = { ...state('a', '2026-01-01', layers(fogak)), legacy_snapshot_id: 'old' };
    const rows = stateEvents([imported], [
      { id: 'old', day: '2026-01-01', kind: 'baseline', fogak },
      { id: 'new', day: '2026-01-02', kind: 'status', fogak: { 12: {} }, sourceTooth: 11, note: 'Régi lelet' },
    ]);
    expect(rows).toHaveLength(3);
    expect(rows.find(e => e.id === 'a-12')?.after).not.toContain('Ép');
    expect(rows.find(e => e.id === 'new-11')).toMatchObject({ before: 'Hiányzó', after: 'Nincs dokumentált jelölés', note: 'Régi lelet' });
    expect(stateEvents([], [])).toEqual([]);
  });
});
