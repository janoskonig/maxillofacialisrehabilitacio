import { useState } from 'react';
import { afterEach, describe, it, vi, expect } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { HistoryFields } from '@/components/episode-overview/guide/HistoryFields';
import { clinicalTemplate } from '@/lib/episode-clinical/model';
import { newGuide, type Guide } from '@/lib/episode-clinical/guide';
import { asContent, packetSchema, type Packet } from '@/lib/episode-clinical/guide-data';
import { REASON_VALUES } from '@/lib/types/episode';

vi.mock('@/contexts/ToastContext', () => ({ useToast: () => ({ confirm: async () => true }) }));
vi.mock('@/components/BNOAutocomplete', () => ({ BNOAutocomplete: () => null }));
afterEach(cleanup);

function setup(seed: Partial<Guide>, notes: Partial<Packet['ancillary']> = {}) {
  const template = clinicalTemplate({}, REASON_VALUES[0]);
  let latest = packetSchema.parse({
    guide: { ...newGuide(), ...seed },
    basics: template.basics, dental: template.dental, ancillary: { ...template.anamnesis, ...notes },
    step: 1, source: 'Vizsgálat', note: '', day: '2025-01-01', expectedVersion: 1, planVersion: 0,
  });
  function Editor() {
    const [packet, set] = useState(latest);
    const update = (patch: Partial<Packet>) => {
      latest = packetSchema.parse({ ...packet, ...patch });
      set(latest);
    };
    return <HistoryFields chartEdit g={packet.guide} update={guide => update({guide})}
      ancillary={packet.ancillary} onAncillary={ancillary => update({ancillary})}
      reviews={[]} focus="" />;
  }
  render(<Editor />);
  return () => asContent(latest, [], latest.guide.reason || REASON_VALUES[0]);
}

const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe('Anamnézis szerkesztése a betegkartonon', () => {
  it('közvetlenül szerkeszti a korábbi leírást, a TNM-et, a gyógyszereket és a műtéteket', () => {
    const id = crypto.randomUUID();
    const saved = setup({
      reason: REASON_VALUES[2],
      fields: { chemo: 'Igen', operation: 'Igen', alcohol: 'Hetente', anticoagulant: 'Igen' },
      rows: {
        surgeries: [{ id, category: 'oncology', procedure: 'Korábbi leírás', source: 'Zárójelentés' }],
        bloodThinners: [{ id: crypto.randomUUID(), name: 'Készítmény' }],
      },
    }, { primerMutetLeirasa: 'Korábbi összefoglaló' });
    expect(document.querySelector('details')).toBeNull();
    expect(screen.queryByLabelText('Forrás')).toBeNull();
    expect(screen.getByDisplayValue('Korábbi összefoglaló')).toBeTruthy();
    change('Műtét megnevezése / leírása', 'Javított leírás');
    change('Indikáció', 'Javított indikáció');
    change('Vérhígító neve', 'Pontosított készítmény');
    change('Kemoterápia leírása', 'Leírás');
    change('Eredeti TNM-jelölés', 'pT2 N0');
    change('Kiadás', '8');
    expect(saved().surgeries).toMatchObject([{ id, procedure: 'Javított leírás', indication: 'Javított indikáció', source: 'Zárójelentés' }]);
    expect(saved().guided?.rows.bloodThinners[0].name).toBe('Pontosított készítmény');
    expect(saved().anamnesis).toMatchObject({ tnmStaging: 'pT2 N0', chemoterapiaLeiras: 'Leírás', primerMutetLeirasa: 'Korábbi összefoglaló' });
    expect(saved().guided?.rows.tnm[0].edition).toBe('8');
  });

  it('a szabadszavas előzményeket és a szakvéleményt együtt tartja meg az egyéb vizsgálati mezőkkel', () => {
    const saved = setup({ reason: REASON_VALUES[0], fields: { cause: 'Szabad szöveg' } }, { maxilladefektusVan: true });
    expect(screen.getByDisplayValue('Szabad szöveg')).toBeTruthy();
    change('Baleset etiológiája', 'Egyedi ok');
    change('Sérülés leírása', 'Sérülés');
    change('Kórtörténeti összefoglaló', 'Első sor\nMásodik sor');
    change('Szakorvosi vélemény', 'Vélemény');
    expect(saved().anamnesis).toMatchObject({
      balesetEtiologiaja: 'Egyedi ok', balesetEgyeb: 'Sérülés', kortortenetiOsszefoglalo: 'Első sor\nMásodik sor',
      szakorvosiVelemény: 'Vélemény', maxilladefektusVan: true,
    });
  });
});
