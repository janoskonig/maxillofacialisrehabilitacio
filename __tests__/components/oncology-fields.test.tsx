import { useState } from 'react';
import { afterEach, describe, it, vi, expect } from 'vitest';
import { cleanup, fireEvent, render, screen, within, waitFor } from '@testing-library/react';
import { HistoryFields } from '@/components/episode-overview/guide/HistoryFields';
import { clinicalTemplate } from '@/lib/episode-clinical/model';
import { newGuide, guidedSchema, type Guide, type Review } from '@/lib/episode-clinical/guide';
import { REASON_VALUES } from '@/lib/types/episode';

const confirm = vi.fn(async (_prompt: string) => true);
vi.mock('@/contexts/ToastContext', () => ({ useToast: () => ({ confirm, showToast: vi.fn() }) }));
vi.mock('@/components/BNOAutocomplete', () => ({ BNOAutocomplete: () => null }));
afterEach(() => {
  cleanup();
  confirm.mockClear();
});
const uid = () => crypto.randomUUID();
const field = (name: string) => screen.getByLabelText(name);
const enter = (node: HTMLElement, value: string) => fireEvent.change(node, { target: { value } });
function choose(group: string, name: string) {
  fireEvent.click(within(screen.getByRole('group', { name: group })).getByRole('button', { name }));
}
function setup(seed: Partial<Guide> = {}, reviews: Review[] = []) {
  let current = { ...newGuide(), reason: REASON_VALUES[2], ...seed };
  function Editor() {
    const [g, set] = useState<Guide>(current);
    return <HistoryFields g={g} update={(next) => { current = guidedSchema.parse(next); set(current); }} focus="" reviews={reviews} />;
  }
  render(<Editor />);
  return () => current;
}

describe('Onkológiai anamnézis', () => {
  it('csoportosan és ékezet nélkül keres, a szabad szöveg és részleges dátum is megmarad', () => {
    const now = setup();
    const site = field('Primer lokalizáció');
    fireEvent.focus(site);
    expect(screen.getByRole('group', { name: 'Állcsontok' })).toBeTruthy();
    enter(site, 'szajfen');
    fireEvent.keyDown(site, { key: 'ArrowDown' });
    fireEvent.keyDown(site, { key: 'Enter' });
    expect(now().fields.site).toBe('Szájfenék');
    enter(site, 'Egyedi lelet szerinti hely');
    enter(field('Szövettan'), 'lapham');
    fireEvent.click(screen.getByRole('option', { name: 'Laphámrák' }));
    enter(field('Diagnózis időpontja'), '2025-06');
    choose('A daganat oldalisága', 'Középvonali');
    expect(now().fields).toMatchObject({
      site: 'Egyedi lelet szerinti hely', histology: 'Laphámrák', diagnosed: '2025-06', tumourSide: 'Középvonali',
    });
  });
  it('tömör TNM-nézetből pontosítható a besorolás az eredeti szöveg megőrzésével', () => {
    const now = setup();
    fireEvent.click(screen.getByText(/TNM-besorolás hozzáadása/));
    const original = 'ypT2 pN2b(sn) cM0 megjegyzés';
    enter(field('Eredeti TNM-jelölés'), original);
    expect(screen.getByText(/Felismert jelölés/)).toBeTruthy();
    expect(screen.getByText(/Ellenőrizendő rész/)).toBeTruthy();
    const summary = screen.getByText(/Részletes szerkesztés/);
    expect(summary.closest('details')?.open).toBe(false);
    fireEvent.click(summary);
    enter(field('N kategória és alkategória'), 'N1a');
    enter(field('N előtag'), 'yc');
    expect(now().rows.tnm[0]).toMatchObject({ original, N: 'N1a', NPrefix: 'yc' });
    expect(screen.getByText(/Kézzel pontosított jelölés/).textContent).toContain('ycN1a');
  });
  it('a korábbi egyszeri recidíva mellé újabb esemény rögzíthető, törléshez megerősítés kell', async () => {
    const now = setup({ fields: { relapse: 'Igen', relapseDay: '2022', relapseSite: 'Nyelv' } });
    expect(screen.getByDisplayValue('Nyelv')).toBeTruthy();
    expect(now().rows.relapses).toBeUndefined();
    choose('Recidíva típusa', 'Lokális');
    fireEvent.click(screen.getByText(/További recidíva hozzáadása/));
    enter(screen.getAllByLabelText('Recidíva időpontja')[1], '2024-01-02');
    expect(now().rows.relapses).toMatchObject([{ day: '2022', site: 'Nyelv', type: 'Lokális' }, { day: '2024-01-02' }]);
    expect(now().fields.relapseDay).toBeUndefined();
    confirm.mockResolvedValueOnce(false);
    choose('Recidíva', 'Nem');
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(now().rows.relapses).toHaveLength(2);
    choose('Recidíva', 'Nem');
    await waitFor(() => expect(now().rows.relapses).toBeUndefined());
  });
  it('a daganatsebészeti műtét a közös műtéti listába kerül, nem duplázza vagy írja felül az egyéb műtétet', async () => {
    const previous = { id: uid(), procedure: 'Korábbi műtét', day: '2022' };
    const now = setup({ rows: { surgeries: [previous] } });
    choose('Daganatsebészeti műtét', 'Igen');
    expect(now().rows.surgeries).toEqual([previous]);
    const operation = within(screen.getByRole('group', { name: '1. Daganatsebészeti műtét' }));
    enter(operation.getByRole('combobox', { name: /Műtét megnevezése/ }), 'Glossectomia');
    fireEvent.click(operation.getByRole('option', { name: 'Parciális glossectomia' }));
    const region = operation.getByRole('group', { name: 'Érintett anatómiai régió' });
    fireEvent.click(within(region).getByText('Nyelv'));
    fireEvent.click(within(region).getByText('Szájfenék'));
    expect(operation.queryByLabelText('Lebeny neve')).toBeNull();
    fireEvent.click(operation.getByText('Lokális lebeny'));
    enter(operation.getByLabelText('Lebeny neve'), 'Minta');
    expect(now().rows.surgeries).toMatchObject([
      previous, { category: 'oncology', procedure: 'Parciális glossectomia', region: 'Nyelv · Szájfenék', flap: 'Minta' },
    ]);
    expect(screen.getAllByDisplayValue('Parciális glossectomia')).toHaveLength(1);
    fireEvent.click(screen.getByText(/További műtét hozzáadása/));
    expect(now().rows.surgeries).toHaveLength(3);
    choose('Daganatsebészeti műtét', 'Nem');
    await waitFor(() => expect(now().rows.surgeries).toEqual([previous]));
  });
  it('daganatváltáskor megerősítést kér és megőrzi a független műtétet és a gyógyszer átemelésének nyomát', async () => {
    const old = newGuide();
    old.tumourId = uid();
    old.fields = { site: 'Szájfenék', operation: 'Igen', irradiation: 'Igen' };
    const review = { id: uid(), episodeId: uid(), effectiveOn: '2025-01-02',
      content: { ...clinicalTemplate({}, REASON_VALUES[2]), guided: old } } as Review;
    const unmarked = { id: uid(), procedure: 'Korábbi műtét' };
    const drug = { id: uid(), name: 'Minta' };
    const copied = 'medication_' + drug.id;
    const now = setup({
      fields: { site: 'Nyelv', tumourSide: 'Bal', operation: 'Igen', relapse: 'Igen', chemo: 'Igen', irradiation: 'Igen' },
      rows: { tnm: [{ id: uid(), original: 'pT2' }], surgeries: [unmarked, { id: uid(), category: 'oncology', procedure: 'Minta' }],
        medication: [drug], radiation: [{ id: uid(), dose: '30' }], relapses: [{ id: uid(), day: '2024' }] },
      copies: { [copied]: { decision: 'pending', source: review.id } },
    }, [review]);
    const selector = screen.getByLabelText(/Melyik daganathoz/);
    confirm.mockResolvedValueOnce(false);
    enter(selector, old.tumourId!);
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(now().rows.surgeries).toHaveLength(2);
    expect(now().tumourId).toBeNull();
    enter(selector, old.tumourId!);
    await waitFor(() => expect(now().tumourId).toBe(old.tumourId));
    expect(now().fields).toEqual({});
    expect(now().rows).toEqual({ surgeries: [unmarked] });
    expect(now().copies[copied].decision).toBe('skipped');
    expect(screen.getByText(/Történt azóta újabb daganatsebészeti műtét/)).toBeTruthy();
    expect(screen.getByText(/Kapott azóta újabb sugárkezelést/)).toBeTruthy();
  });
});
