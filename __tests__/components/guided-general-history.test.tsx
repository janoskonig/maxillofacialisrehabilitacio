import { useState } from 'react';
import { afterEach, describe, it, vi, expect } from 'vitest';
import { cleanup, fireEvent, render, screen, within, waitFor } from '@testing-library/react';
import { HistoryFields } from '@/components/episode-overview/guide/HistoryFields';
import { guidedSchema, newGuide, type Guide } from '@/lib/episode-clinical/guide';
import type { HabitSubmission } from '@/lib/portal-habits';

const confirm = vi.hoisted(() => vi.fn(async (_text: string) => true));
vi.mock('@/contexts/ToastContext', () => ({ useToast: () => ({ confirm }) }));
vi.mock('@/components/BNOAutocomplete', () => ({ BNOAutocomplete: () => null }));

function setup(start = newGuide(), portalHabits?: HabitSubmission[]) {
  let latest = start;
  function Editor() {
    const [g, set] = useState(start);
    return (
      <HistoryFields
        g={g}
        update={(next: Guide) => {
          latest = guidedSchema.parse(next);
          set(latest);
        }}
        reviews={[]}
        focus=""
        portalHabits={portalHabits}
      />
    );
  }
  render(<Editor />);
  return () => latest;
}
const change = (label: string, value: string, index = 0) =>
  fireEvent.change(screen.getAllByLabelText(label)[index], { target: { value } });
const choose = (group: string, name: string) =>
  fireEvent.click(within(screen.getByRole('group', { name: group })).getByText(name));

afterEach(() => {
  cleanup();
  confirm.mockClear();
});

describe('Vezetett anamnézis', () => {
  it('megőrzi a korábbi szabad szöveget és kezeli a kizáró választ', async () => {
    const start = newGuide();
    start.fields.comorbidities = 'Korábbi szabad szöveg';
    const current = setup(start);
    expect(screen.queryByText(/Hiány oka/)).toBeNull();
    expect(screen.getByDisplayValue('Korábbi szabad szöveg')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Hypertonia'));
    fireEvent.click(screen.getByLabelText('Diabetes mellitus'));
    expect(current().fields).toMatchObject({
      comorbidities: 'Egyéb; Hypertonia; Diabetes mellitus',
      comorbidityOther: 'Korábbi szabad szöveg',
    });
    fireEvent.click(screen.getByLabelText('Nincs ismert társbetegség'));
    await waitFor(() => expect(current().fields.comorbidities).toBe('Nincs ismert társbetegség'));
    expect(current().fields.comorbidityOther).toBeUndefined();
    fireEvent.click(screen.getByLabelText('Májbetegség'));
    expect(current().fields.comorbidities).toBe('Májbetegség');
  });
  it('a vérhígítók neve és a beadási mód készítményenként külön marad', async () => {
    const current = setup();
    choose('Szed vérhígítót?', 'Igen');
    expect(current().rows.bloodThinners).toBeUndefined();
    change('Vérhígító neve', 'Apixabán (Eliquis)');
    change('Beadás módja', 'Per os');
    fireEvent.click(screen.getByText(/Vérhígító hozzáadása/));
    change('Vérhígító neve', 'Másik szer', 1);
    change('Beadás módja', 'Subcutan', 1);
    expect(current().rows.bloodThinners).toMatchObject([
      { name: 'Apixabán (Eliquis)', route: 'Per os' },
      { name: 'Másik szer', route: 'Subcutan' },
    ]);
    confirm.mockResolvedValueOnce(false);
    choose('Szed vérhígítót?', 'Nem');
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(current().rows.bloodThinners).toHaveLength(2);
    choose('Szed vérhígítót?', 'Nem');
    await waitFor(() => expect(current().fields.anticoagulant).toBe('Nem'));
    expect(current().fields.drug).toBeUndefined();
    expect(current().rows.bloodThinners).toBeUndefined();
  });
  it('a korábbi gyógyszernév szerkeszthető, az utolsó sor után nem marad benne az összesítésben', async () => {
    const start = newGuide();
    start.fields = { anticoagulant: 'Igen', drug: 'Korábbi gyógyszer' };
    const current = setup(start);
    expect(screen.getByDisplayValue('Korábbi gyógyszer')).toBeTruthy();
    change('Beadás módja', 'Nem ismert');
    expect(current().rows.bloodThinners[0].name).toBe('Korábbi gyógyszer');
    fireEvent.click(screen.getByText('Vérhígító eltávolítása'));
    await waitFor(() => expect(current().fields.drug).toBeUndefined());
    expect(current().fields.anticoagulant).toBe('Igen');
  });
  it('az allergénekhez egyenként tartozik státusz és reakció, a korábbi adat megmarad', async () => {
    const start = newGuide();
    start.fields = { allergy: 'Igazolt', allergen: 'Penicillin' };
    const current = setup(start);
    expect(screen.getByDisplayValue('Penicillin')).toBeTruthy();
    change('Reakció (opcionális)', 'Urticaria');
    fireEvent.click(screen.getByText(/Allergén hozzáadása/));
    change('Allergén', 'Nikkel', 1);
    fireEvent.click(screen.getAllByText('Gyanú')[1]);
    expect(current().rows.allergies).toMatchObject([
      { name: 'Penicillin', status: 'Igazolt', reaction: 'Urticaria' },
      { name: 'Nikkel', status: 'Gyanú' },
    ]);
    expect(current().fields.allergy).toBe('Igazolt');
    fireEvent.click(screen.getAllByText('Allergén eltávolítása')[0]);
    await waitFor(() => expect(current().fields.allergy).toBe('Gyanú'));
    expect(current().fields.allergen).not.toContain('Penicillin');
    fireEvent.click(screen.getByText('Allergén eltávolítása'));
    await waitFor(() => expect(current().fields.allergen).toBeUndefined());
    expect(current().fields.allergy).toBeUndefined();
    choose('Allergia vagy gyanú', 'Nem jelez allergiát');
    expect(current().fields.allergy).toBe('Nem jelez');
  });
  it('a portálközlés olvasható, de nincs automatikus átemelés, a megtagadás külön menthető', async () => {
    const current = setup(newGuide(), [
      {
        id: crypto.randomUUID(),
        version: 1,
        submittedAt: '2026-12-17',
        answers: {
          dohanyzasSzam: 'Minta dohányzás',
          alkoholfogyasztas: 'Minta fogyasztás',
          felsoFogpotlasElegedett: null,
          felsoFogpotlasProblema: null,
          alsoFogpotlasElegedett: null,
          alsoFogpotlasProblema: null,
        },
      },
    ]);
    expect(screen.getByText('Minta dohányzás')).toBeTruthy();
    expect(screen.getByText('Minta fogyasztás')).toBeTruthy();
    expect(current().fields).toEqual({});
    choose('Dohányzás', 'Nem kíván válaszolni');
    choose('Alkoholfogyasztás', 'Nem kíván válaszolni');
    expect(current().missing).toEqual({ smoker: 'refused', alcohol: 'refused' });
    expect(current().fields).toEqual({});
    choose('Dohányzás', 'Leszokott');
    expect(current().missing.smoker).toBeUndefined();
    fireEvent.click(screen.getByText(/＋ Időszak/));
    change('1. szál / nap', '10');
    change('1. dohányzott év', '20');
    expect(screen.getByText('10 csomagév')).toBeTruthy();
  });
  it('a számológép önkéntes, a hiányos italnál nem közöl részösszeget', async () => {
    const current = setup();
    choose('Alkoholfogyasztás', 'Hetente');
    fireEvent.click(screen.getByText('Tiszta szesz évente'));
    expect(current().rows.drinks).toBeUndefined();
    fireEvent.click(screen.getByText(/Ital hozzáadása/));
    change('Ital', 'beer');
    change('Adagok', '2');
    expect(current().rows.drinks[0]).toMatchObject({
      kind: 'beer',
      ml: '500',
      abv: '5',
      period: 'week',
      count: '2',
    });
    expect(current().fields.alcoholLitres).toBe('2.6');
    expect(screen.getByText('2,60 l/év')).toBeTruthy();
    fireEvent.click(screen.getByText(/Másik ital/));
    expect(current().fields.alcoholLitres).toBeUndefined();
    change('Ital', 'wine', 1);
    change('Adag (ml)', '200', 1);
    change('Alkohol (%)', '12,5', 1);
    change('Időszak', 'month', 1);
    change('Adagok', '1', 1);
    expect(current().fields.alcoholLitres).toBe('2.9');
    choose('Alkoholfogyasztás', 'Soha');
    await waitFor(() => expect(current().rows.drinks).toBeUndefined());
    expect(current().fields.alcoholLitres).toBeUndefined();
  });
});
