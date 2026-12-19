import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { DentalStep } from '@/components/episode-overview/guide/DentalStep';
import { asContent, initialPacket, packetSchema, type Packet, type Workspace } from '@/lib/episode-clinical/guide-data';
import { clinicalTemplate } from '@/lib/episode-clinical/model';

vi.mock('@/contexts/ToastContext', () => ({ useToast: () => ({ confirm: async () => true }) }));
vi.mock('@/components/visit-plan/planner/ToothHistory', () => ({ useToothHistory: () => ({}), ToothHistory: () => null }));

function setup(configure?: (packet: Packet) => void) {
  const template = clinicalTemplate({}, 'traumás sérülés');
  const w = { episode: {}, latestVersion: 1, guidedContext: { patientBasics: template.basics, plan: '', planVersion: 1 } } as Workspace;
  const initial = initialPacket(w);
  initial.guide.fields.diagnosis = 'Rögzített diagnózis';
  initial.guide.teeth = {
    '12': { status: 'blocked', reason: 'Akadály' },
    '14': { status: 'absent', reason: '' },
    '16': { status: 'filled', reason: '' },
  };
  initial.dental.meglevoFogak = { '16': { base: 'filled', mobility: 1, description: 'Korábbi adat' } };
  configure?.(initial);
  let result = initial;
  function Wrapper() {
    const [p, update] = useState(initial);
    return <DentalStep chartEdit p={p} reviews={[]} patientId="test" onChange={(next: Packet) => {
      result = packetSchema.parse(next);
      update(result);
    }} />;
  }
  render(<Wrapper />);
  return {
    result: () => result,
    content: () => asContent(result, [], 'traumás sérülés'),
  };
}

afterEach(cleanup);

describe('Szerkesztés a betegkarton grafikus fogábráján', () => {
  it('csak a kifejezetten megvizsgált fogat jelöli épnek, javítás és törlés után is', async () => {
    const { result, content } = setup();
    expect(screen.getByText('3 / 32 foghely')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('11. foghely · Nincs adat'));
    fireEvent.click(screen.getByRole('button', { name: 'Ép' }));
    expect(result().guide.teeth['11']?.status).toBe('sound');
    expect(content().dental?.meglevoFogak?.['11']).toMatchObject({ base: 'sound' });
    fireEvent.click(screen.getByRole('button', { name: 'Tömött' }));
    expect(result().guide.teeth['11']?.status).toBe('filled');
    fireEvent.click(screen.getByRole('button', { name: 'Foghely leletének törlése' }));
    await waitFor(() => expect(result().guide.teeth['11']).toBeUndefined());
    expect(content().dental?.meglevoFogak?.['11']).toBeUndefined();
    expect(result().guide.teeth['12']).toEqual({ status: 'blocked', reason: 'Akadály' });
    expect(result().guide.teeth['14'].status).toBe('absent');
    expect(content().dental?.meglevoFogak?.['16']).toMatchObject({ mobility: 1, description: 'Korábbi adat' });
    expect(content().anamnesis.diagnozis).toBe('Rögzített diagnózis');
  });

  it('a csoportos jelölés meghagyja a nem vizsgálható helyet és a fogcsírahiányt', async () => {
    const { result, content } = setup();
    fireEvent.click(screen.getByLabelText('12. foghely · Nem vizsgálható'));
    fireEvent.change(screen.getByLabelText('Vizsgálati akadály indoka'), { target: { value: 'Részletek' } });
    fireEvent.click(screen.getByRole('button', { name: 'Felső teljes fogatlanság' }));
    expect(result().guide.teeth['12']).toEqual({ status: 'blocked', reason: 'Részletek' });
    expect(content().dental?.meglevoFogak?.['12']).toBeUndefined();
    expect(result().guide.teeth['14'].status).toBe('absent');
    await waitFor(() => expect(result().guide.teeth['11']?.status).toBe('missing'));
    expect(result().guide.teeth['31']).toBeUndefined();
  });

  it('a részletes leletet és az átemelt helyeket megőrzi, üres foghelyről nem következtet', async () => {
    const { result, content } = setup(p => {
      p.guide.copies.tooth16 = { source: 'dffc331d-90b8-4396-9fcc-7fd717d63228', decision: 'pending' };
      p.dental.meglevoFogak!['11'] = { description: 'Leírás állapot nélkül' };
      p.dental.meglevoImplantatumok = { '36': 'Részletek' };
    });
    fireEvent.click(screen.getByRole('button', { name: 'Jelöletlen foghelyek épként rögzítése (27)' }));
    await waitFor(() => expect(result().guide.teeth['13']?.status).toBe('sound'));
    expect(result().guide.teeth['11']).toBeUndefined();
    expect(result().guide.teeth['36']).toBeUndefined();
    expect(content().dental?.meglevoFogak?.['11']).toEqual({ description: 'Leírás állapot nélkül' });
    expect(result().guide.copies.tooth16.decision).toBe('pending');
    fireEvent.click(screen.getByLabelText('16. foghely · Tömött'));
    fireEvent.change(screen.getByPlaceholderText('Opcionális megjegyzés a foghoz'), { target: { value: 'Részletes leírás' } });
    fireEvent.change(screen.getByLabelText('MB (mm)'), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Gyökértömött' }));
    expect(result().guide.copies.tooth16.decision).toBe('changed');
    expect(content().dental?.meglevoFogak?.['16']).toMatchObject({ base: 'root_canal', mobility: 1, description: 'Részletes leírás' });
    expect(content().guided?.fields.perio16MB).toBe('2');
  });

  it('a két állcsont és a funkció mezői, pótlások és implantátumok az epizódot módosítják', async () => {
    const { content } = setup();
    fireEvent.click(screen.getByLabelText('Implantátum: 36. pozíció'));
    fireEvent.change(screen.getByLabelText('36. pozíció'), { target: { value: 'Típus' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Van' })[0]);
    const type = screen.getAllByRole('button', { name: /^Felső állcsont:/ })[0];
    fireEvent.click(type);
    const maxilla = screen.getByText('Maxilladefektus').parentElement!;
    fireEvent.click(within(maxilla).getByRole('button', { name: 'Igen' }));
    fireEvent.click(within(screen.getByText('Gombócos beszéd').parentElement!).getByRole('button', { name: 'Nem' }));
    await waitFor(() => expect(content().anamnesis.maxilladefektusVan).toBe(true));
    expect(content().anamnesis.gombocosBeszed).toBe(false);
    expect(content().dental?.meglevoImplantatumok?.['36']).toBe('Típus');
    expect(content().dental?.felsoFogpotlasTipusok).toEqual([content().dental?.felsoFogpotlasTipus]);
    fireEvent.click(screen.getByLabelText('Implantátum: 36. pozíció'));
    expect(content().dental?.meglevoImplantatumok?.['36']).toBeUndefined();
    fireEvent.click(screen.getAllByRole('button', { name: 'Nincs' })[0]);
    await waitFor(() => expect(content().dental?.felsoFogpotlasVan).toBe(false));
    expect(content().dental?.felsoFogpotlasTipusok).toEqual([]);
    expect(content().dental?.felsoFogpotlasTipus).toBeNull();
  });
});
