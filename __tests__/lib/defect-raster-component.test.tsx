import { describe, it, expect } from 'vitest';
import { useState } from 'react';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { DefectRaster } from '@/components/patient-form/DefectRaster';
import type { DefectJaw } from '@/lib/defect-raster';

/**
 * A raszter-jelölő interakciója a DOM-ból: a jelölhető mezők checkbox-szerepű
 * SVG téglalapok (aria-label = szint · oszlop · zóna), a csonton kívüli mezők
 * nem interaktívak. A happy-dom nem számol layoutot — a geometriát nem tesztelj.
 */

function Harness({ initial = [] as string[], readOnly = false, jaw = 'maxilla' }: { initial?: string[]; readOnly?: boolean; jaw?: DefectJaw }) {
  const [cells, setCells] = useState<string[]>(initial);
  return (
    <>
      <DefectRaster jaw={jaw} value={cells} onChange={setCells} readOnly={readOnly} />
      <pre data-testid="state">{JSON.stringify(cells)}</pre>
    </>
  );
}

const state = (): string[] => JSON.parse(screen.getByTestId('state').textContent || '[]');
const cell = (name: string) => screen.getByRole('checkbox', { name });

const J3_MOLAR = 'nagyőrlők szintje · J3 · processus alveolaris';
const J2_MOLAR = 'nagyőrlők szintje · J2 · palatum durum';
const J1_MOLAR = 'nagyőrlők szintje · J1 · palatum durum';
const B1_MOLAR = 'nagyőrlők szintje · B1 · palatum durum';

describe('DefectRaster — jelölés', () => {
  it('kattintásra bejelöl, újra kattintva töröl', () => {
    render(<Harness />);
    const c = cell(J3_MOLAR);
    expect(c.getAttribute('aria-checked')).toBe('false');

    fireEvent.pointerDown(c);
    expect(state()).toEqual(['r3c1']);
    expect(cell(J3_MOLAR).getAttribute('aria-checked')).toBe('true');

    fireEvent.pointerUp(window);
    fireEvent.pointerDown(cell(J3_MOLAR));
    expect(state()).toEqual([]);
  });

  it('húzással több mezőt jelöl; felengedés után az áthaladás már nem jelöl', () => {
    render(<Harness />);
    fireEvent.pointerDown(cell(J3_MOLAR));
    fireEvent.pointerOver(cell(J2_MOLAR));
    fireEvent.pointerOver(cell(J1_MOLAR));
    expect(state()).toEqual(['r3c1', 'r3c2', 'r3c3']);

    fireEvent.pointerUp(window);
    fireEvent.pointerOver(cell(B1_MOLAR));
    expect(state()).toEqual(['r3c1', 'r3c2', 'r3c3']);
  });

  it('húzással törölni is lehet (a kiinduló mező állapota dönt)', () => {
    render(<Harness initial={['r3c1', 'r3c2']} />);
    fireEvent.pointerDown(cell(J3_MOLAR));
    fireEvent.pointerOver(cell(J2_MOLAR));
    expect(state()).toEqual([]);
  });

  it('billentyűzettel (szóköz / Enter) is kapcsolható', () => {
    render(<Harness />);
    fireEvent.keyDown(cell(J2_MOLAR), { key: ' ' });
    expect(state()).toEqual(['r3c2']);
    fireEvent.keyDown(cell(J2_MOLAR), { key: 'Enter' });
    expect(state()).toEqual([]);
  });

  it('a csonton kívüli mezőnek nincs checkbox szerepe', () => {
    render(<Harness />);
    expect(screen.queryByRole('checkbox', { name: /metszők szintje · J4/ })).toBeNull();
    expect(screen.queryByRole('checkbox', { name: /lágyszájpad · J4/ })).toBeNull();
  });

  it('csak olvasható módban nem változik és nincs törlés gomb', () => {
    render(<Harness initial={['r3c1']} readOnly />);
    fireEvent.pointerDown(cell(J3_MOLAR));
    fireEvent.keyDown(cell(J3_MOLAR), { key: ' ' });
    expect(state()).toEqual(['r3c1']);
    expect(screen.queryByText('Jelölés törlése')).toBeNull();
    expect(screen.getByTestId('defect-raster-summary-maxilla').textContent).toContain('Jobb oldali defektus');
  });

  it('összegzés frissül és a törlés gomb mindent töröl', () => {
    render(<Harness initial={['r3c1', 'r3c2']} />);
    expect(screen.getByTestId('defect-raster-summary-maxilla').textContent).toContain('2/');
    fireEvent.click(screen.getByText('Jelölés törlése'));
    expect(state()).toEqual([]);
    expect(screen.getByTestId('defect-raster-summary-maxilla').textContent).toBe('Nincs bejelölt mező.');
  });

  it('a tárolt érték érvénytelen kulcsait figyelmen kívül hagyja', () => {
    render(<Harness initial={['r0c0', 'r3c1', 'zzz']} />);
    expect(screen.getByTestId('defect-raster-summary-maxilla').textContent).toContain('1/');
  });
});

describe('Mandibula – régiójelölés', () => {
  const diagram = () => within(screen.getByRole('group', { name: 'Mandibula defektusrégiók' }));
  const list = () => within(screen.getByRole('group', { name: 'Mandibula régiólista' }));

  it('12 régiót mutat az ábrán és a listában, egyetlen sublingualis régióval', () => {
    render(<Harness jaw="mandibula" />);
    expect(diagram().getAllByRole('checkbox')).toHaveLength(12);
    expect(list().getAllByRole('checkbox')).toHaveLength(12);
    expect(diagram().getAllByRole('checkbox', { name: /Sublingualis/ })).toHaveLength(1);
    expect(screen.queryByLabelText('Mandibula defektus-raszter')).toBeNull();
  });

  it('az ábra és a lista ugyanazt az egyetlen sublingualis jelölést kapcsolja', () => {
    render(<Harness jaw="mandibula" />);
    fireEvent.click(diagram().getByRole('checkbox', { name: '6. Sublingualis regio (ábra)' }));
    expect(state()).toEqual(['mand-sublingual']);
    const checkbox = list().getByRole('checkbox', { name: '6. Sublingualis regio' }) as HTMLInputElement;
    expect(checkbox.checked).toBe(true);
    expect(screen.getByTestId('defect-raster-summary-mandibula').textContent).toContain('1/12 régió');
    fireEvent.click(checkbox);
    expect(state()).toEqual([]);
    expect(diagram().getByRole('checkbox', { name: /Sublingualis/ }).getAttribute('aria-checked')).toBe('false');
  });

  it('a páros régiók egymástól függetlenül, billentyűzettel is jelölhetők', () => {
    render(<Harness jaw="mandibula" />);
    fireEvent.keyDown(diagram().getByRole('checkbox', { name: '9. Paralingualis regio – jobb (ábra)' }), { key: ' ' });
    expect(state()).toEqual(['mand-paralingual-right']);
    fireEvent.keyDown(diagram().getByRole('checkbox', { name: '10. Paralingualis regio – bal (ábra)' }), { key: 'Enter' });
    expect(state()).toEqual(['mand-paralingual-right', 'mand-paralingual-left']);
    fireEvent.click(list().getByRole('checkbox', { name: '9. Paralingualis regio – jobb' }));
    expect(state()).toEqual(['mand-paralingual-left']);
  });

  it('a régiók szerkesztése és törlése megőrzi a külön megjelenített régi rasztert', () => {
    render(<Harness jaw="mandibula" initial={['r5c7']} />);
    expect(screen.getByText('Korábbi raszterjelölés (1 mező)')).toBeTruthy();
    expect(screen.getByTestId('defect-raster-mandibula-legacy')).toBeTruthy();
    fireEvent.click(list().getByRole('checkbox', { name: '1. Frontális gerinc/fogak' }));
    expect(state()).toEqual(['mand-frontal-ridge', 'r5c7']);
    fireEvent.click(screen.getByRole('button', { name: 'Régiójelölések törlése' }));
    expect(state()).toEqual(['r5c7']);
    expect(screen.getByTestId('defect-raster-summary-mandibula').textContent).toBe('Nincs bejelölt régió.');
  });

  it('csak olvasható módban az ábra és a lista sem változtatja a jelölést', () => {
    render(<Harness jaw="mandibula" initial={['mand-sublingual']} readOnly />);
    const region = diagram().getByRole('checkbox', { name: /Sublingualis/ });
    fireEvent.click(region);
    fireEvent.keyDown(region, { key: ' ' });
    expect(state()).toEqual(['mand-sublingual']);
    expect(region.getAttribute('aria-disabled')).toBe('true');
    expect((list().getByRole('checkbox', { name: /Sublingualis/ }) as HTMLInputElement).disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Régiójelölések törlése' })).toBeNull();
  });

  it('mentett régiókulcsokból visszaállítja az ábra és lista jelöléseit', () => {
    render(<Harness jaw="mandibula" initial={['mand-tuberculum-left', 'mand-labial-fold-right']} />);
    expect(diagram().getByRole('checkbox', { name: '12. Tuberculum alveolare mandibulae – bal (ábra)' }).getAttribute('aria-checked')).toBe('true');
    expect((list().getByRole('checkbox', { name: '4. Labiális áthajlás – jobb' }) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByTestId('defect-raster-summary-mandibula').textContent).toContain('2/12 régió');
  });
});
