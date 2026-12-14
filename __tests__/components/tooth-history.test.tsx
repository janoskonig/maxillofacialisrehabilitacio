import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Scope } from '@/components/visit-plan/planner/Scope';
import type { ToothEvent } from '@/lib/tooth-history/model';

const events: ToothEvent[] = [
  { id: 'a', day: '2026-03-01', teeth: [11, 12], kind: 'treatment', title: 'Tömés', note: 'Kontroll szükséges' },
  { id: 'b', day: '2026-02-01', teeth: [11], kind: 'status', title: 'Státuszváltozás', before: 'Ép', after: 'Szuvas', replaced: true },
  { id: 'c', day: '2026-01-01', teeth: [12], kind: 'visit', title: 'Vizit', detail: 'Első vizsgálat' },
];
const scope = (patientId: string) => <Scope patientName={patientId} status={{ patientId, meglevoFogak: { 11: { base: 'filled' } } }}
  visit={{ title: 'Kontroll', teeth: ['11'], jaws: [] }} />;
const open = () => fireEvent.click(screen.getByRole('button', { name: 'Fogazati státusz megnyitása' }));
const history = (fdi: number) => within(screen.getByRole('region', { name: fdi + '. fog előzményei' }));
const retry = () => fireEvent.click(screen.getByRole('button', { name: 'Újrapróbálás' }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Fogazati státusz és előzmények', () => {
  it('csak megnyitás után tölt, a kiválasztott foghoz tartozó eseményeket és megjegyzéseket szűri', async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ patientId: 'egy', events }));
    vi.stubGlobal('fetch', fetch);
    render(scope('egy'));
    expect(fetch).not.toHaveBeenCalled();
    open();
    expect(fetch).toHaveBeenCalledWith('/api/patients/egy/tooth-history', expect.objectContaining({ credentials: 'include' }));
    expect(history(11).getByRole('status')).toHaveTextContent('Előzmények betöltése');
    expect(await history(11).findByText('Kontroll szükséges')).toBeVisible();
    expect(history(11).getAllByRole('listitem')).toHaveLength(2);
    expect(history(11).queryByText('Első vizsgálat')).toBeNull();
    fireEvent.change(history(11).getByRole('combobox'), { target: { value: 'status' } });
    expect(history(11).getByRole('listitem')).toHaveTextContent(/Korábbi, javított bejegyzés.*Ép.*Szuvas/);
    expect(screen.queryByText('Kontroll szükséges')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /^12 · / }));
    expect(screen.getByRole('button', { name: /^12 · /, pressed: true })).toBeVisible();
    expect(history(12).getByText('Első vizsgálat')).toBeVisible();
    expect(history(12).getByText('Kontroll szükséges')).toBeVisible();
    expect(history(12).queryByText('Státuszváltozás')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^13 · / }));
    expect(history(13).getByText(/még nincs dátumozott esemény/)).toBeVisible();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('hiba és részleges találat után is újrapróbálható, a meglevő adatokat megtartja', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ patientId: 'egy', events, missing: ['Időpontok'] }))
      .mockResolvedValueOnce(Response.json({ patientId: 'egy', events })));
    render(scope('egy'));
    open();
    expect(await screen.findByRole('alert')).toHaveTextContent('nem tölthetők be');
    expect(screen.queryByText(/még nincs dátumozott esemény/)).toBeNull();
    retry();
    expect(await screen.findByRole('alert')).toHaveTextContent('Hiányzó adatok · Időpontok');
    expect(history(11).getByText('Tömés')).toBeVisible();
    retry();
    expect(await history(11).findByText('Tömés')).toBeVisible();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('üres aktuális kartonnál az előzmény első fogát nyitja meg', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ patientId: 'egy', events: [events[2]] })));
    render(<Scope patientName="Egy" status={{ patientId: 'egy', meglevoFogak: {} }} />);
    open();
    expect(await screen.findByText('Első vizsgálat')).toBeVisible();
    expect(screen.getByRole('button', { name: /^12 · /, pressed: true })).toBeVisible();
    expect(screen.getAllByRole('button', { name: /^\d{2} · / })).toHaveLength(32);
  });

  it('jelölés és előzmény nélkül üres állapotot mutat', () => {
    render(<Scope patientName="Egy" status={{ history: [] }} />);
    open();
    expect(screen.getByText('A betegkartonon nincs fogankénti jelölés.')).toBeVisible();
    expect(screen.queryByRole('region')).toBeNull();
  });

  it('betegváltáskor elrejti a korábbi előzményeket és elutasítja az idegen betegre érkező választ', async () => {
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>(resolve => { finish = resolve; });
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(Response.json({ patientId: 'egy', events }))
      .mockReturnValueOnce(pending)
      .mockResolvedValueOnce(Response.json({ patientId: 'kettő', events: [] })));
    const { rerender } = render(scope('egy'));
    open();
    expect(await screen.findByText('Kontroll szükséges')).toBeVisible();
    rerender(scope('kettő'));
    expect(screen.queryByText('Kontroll szükséges')).toBeNull();
    expect(history(11).getByRole('status')).toBeVisible();
    await act(async () => { finish(Response.json({ patientId: 'egy', events })); });
    expect(await screen.findByRole('alert')).toHaveTextContent('nem tölthetők be');
    expect(screen.queryByText('Kontroll szükséges')).toBeNull();
    retry();
    expect(await screen.findByText(/még nincs dátumozott esemény/)).toBeVisible();
  });
});
