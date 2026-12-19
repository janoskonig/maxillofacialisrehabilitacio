import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { DentalCard, DentalNotes, useDentalBoard } from '@/components/patient-chart/board/DentalBoard';
import { patientSchema } from '@/lib/types';
import type { EpisodeClinicalReview } from '@/lib/episode-clinical/model';

const patient = patientSchema.parse({
  id: 'p', meglevoFogak: { 18: {}, 17: {status: 'M'}, 16: {status: 'D'} },
  meglevoImplantatumok: { 17: 'A típus', 25: '' },
  maxilladefektusVan: true, brownFuggolegesOsztaly: '2', brownVizszintesKomponens: 'b',
  maxillaDefektusRaszter: ['r0c2', 'r1c1'],
  mandibulaDefektusRaszter: ['mand-lateral-ridge-right'],
});

function Board({ reviews = [] }: { reviews?: unknown[] }) {
  const data = useDentalBoard(patient, reviews as EpisodeClinicalReview[]);
  return <>
    <DentalCard data={data} href="/patients/p/chart#odontogram" />
    <DentalNotes data={data} />
  </>;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('DentalBoard', () => {
  it('distinguishes unrecorded positions and counts an implant at a missing tooth once', () => {
    const { container } = render(<Board />);
    expect(screen.getByText('Saját fog 2')).toBeTruthy();
    expect(screen.getByText('Hiányzó 0')).toBeTruthy();
    expect(screen.getByText('Implantátum 2')).toBeTruthy();
    expect(screen.getByText('Nincs adat 28')).toBeTruthy();
    expect(screen.getByRole('img', {name:'18 · Meglévő fog'})).toBeTruthy();
    expect(screen.getByRole('img', {name:'11 · Nincs adat'})).toBeTruthy();
    expect(screen.getByText('Brown IIb')).toBeTruthy();
    expect(container.querySelectorAll('pattern').length).toBe(2);
    expect(screen.getByRole('link').getAttribute('href')).toBe('/patients/p/chart#odontogram');
  });

  it('does not infer a defect area from a class or missing teeth, or fill in a partial review', () => {
    const { container } = render(<Board reviews={[{
      patientId:'p', effectiveOn:'2026-03-16', content:{
        anamnesis:{maxilladefektusVan:true, brownFuggolegesOsztaly:'3'},
        guided:{teeth:{14:{status:'blocked',reason:'Trismus'},15:{status:'missing'}}},
        dental:{meglevoFogak:{11:{base:'sound'},22:{base:'bridge_pontic'}}},
      },
    }]} />);
    expect(screen.getByText('2026. 03. 16.')).toBeTruthy();
    expect(screen.getByText('Brown III')).toBeTruthy();
    expect(screen.getByText('Saját fog 1')).toBeTruthy();
    expect(screen.getByText('Hiányzó 2')).toBeTruthy();
    expect(screen.getByText('Nem vizsgálható 1')).toBeTruthy();
    expect(screen.getByText('Nincs adat 28')).toBeTruthy();
    expect(screen.getByText(/Trismus/)).toBeTruthy();
    expect(screen.queryByText(/A típus/)).toBeNull();
    expect(container.querySelector('pattern')).toBeNull();
  });

  it('replays the referenced date once, including when dental notes are shown', async () => {
    const fetch = vi.fn(async () => Response.json({
      states:[{ id:'base', occurred_on:'2026-01-03', mode:'assessment', patient_id:'p',
        layers:{ teeth:{12:{base:'missing'}}, implants:{}, prostheses:{} } }],
    }));
    vi.stubGlobal('fetch', fetch);
    render(<Board reviews={[{ patientId:'p', effectiveOn:'2026-02-01', content:{ baselineStateId:'base' } }]} />);
    expect(await screen.findByText('2026. 01. 03.')).toBeTruthy();
    expect(screen.getByText('Hiányzó 1')).toBeTruthy();
    expect(fetch).toHaveBeenCalledOnce();
  });
});
