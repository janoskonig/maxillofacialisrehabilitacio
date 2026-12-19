import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { ClinicalSnapshot } from '@/components/patient-chart/ClinicalSnapshot';
import { patientSchema } from '@/lib/types';
import type { PatientChart } from '@/lib/patient-chart/model';

const patient = patientSchema.parse({
  id: 'p', diagnozis: 'Régi kórkép', radioterapia: false, chemoterapia: false,
  meglevoFogak: { 18: {}, 17: {status: 'M'}, 16: {status: 'D'} },
  meglevoImplantatumok: { 17: 'A típus', 25: '' },
});
const latest = { id: 'latest', patientId: 'p', episodeId: 'current', effectiveOn: '2026-04-04', source: 'Kontroll' };
const earlier = { id: 'earlier', patientId: 'p', episodeId: 'old', effectiveOn: '2026-01-03', source: 'Első vizsgálat' };
const chart = { patientId: 'p', exams: [latest, earlier] } as unknown as PatientChart;
const recent = { ...latest, content: {
  guided: { fields: { allergy: 'Nem jelez', diagnosis: 'Foghiány', bno: 'K08', anticoagulant: 'Nem ismert' } },
  anamnesis: { chemoterapia: false },
} };
const first = { ...earlier, content: {
  baselineStateId: 'modern-inline',
  guided: {
    fields: { allergy: 'Igazolt', allergen: 'Korábbi allergén', anticoagulant: 'Igen' },
    rows: {
      bloodThinners: [{ name: 'Régi gyógyszer' }],
      radiation: [{ dose: '48', area: 'Maxilla' }],
      mronjDrugs: [{ name: 'Denosumab', dose: '60 mg', route: 'SC', active: 'Nem' }],
    },
    teeth: { 14: { status: 'blocked', reason: 'Trismus' }, 15: { status: 'missing' } },
  },
  dental: { meglevoFogak: { 11: { base: 'sound' }, 22: { base: 'filled', caries: true } } },
} };

function respond(episodeId: string, reviews: unknown[]) {
  const request = vi.fn(async () => Response.json({
    episode: { id: episodeId },
    guidedContext: { reviews, draft: { payload: { fields: { allergy: 'Piszkozat' } } } },
  }));
  vi.stubGlobal('fetch', request);
  return request;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('ClinicalSnapshot', () => {
  it('resolves a legacy reference through the exact recorded change, with its source and no later work', async () => {
    const referenced = { ...latest, content: { baselineStateId: 'change' } };
    const empty = { teeth: {}, implants: {}, prostheses: {} };
    const states = [
      { id:'base', occurred_on:'2026-01-03', mode:'assessment', patient_id:'p',
        layers:{ ...empty, teeth:{ 12:{base:'missing'} } } },
      { id:'change', occurred_on:'2026-01-09', mode:'change', patient_id:'p', source:'Ellenőrzés',
        layers:{ ...empty, implants:{ 13:{present:true,description:'Egyedi implantátum'} } } },
      { id:'after', occurred_on:'2026-01-11', mode:'assessment', patient_id:'p',
        layers:{ ...empty, teeth:{ 11:{base:'sound'} } } },
    ];
    const fetch = respond('current', [referenced, first]);
    fetch.mockResolvedValueOnce(Response.json({ episode:{id:'current'}, current:referenced }))
      .mockResolvedValueOnce(Response.json({states}));
    render(<ClinicalSnapshot patient={patient} chart={chart}/>);
    await screen.findByText('2026-01-09 · Ellenőrzés');
    expect(fetch.mock.calls[1]).toContain('/api/patients/p/prosthesis-lifecycle');
    expect(screen.getByRole('img',{name:'12 · Hiányzó'})).toBeTruthy();
    expect(screen.getByRole('img',{name:'13 · Implantátum · Egyedi implantátum'})).toBeTruthy();
    expect(screen.getByRole('img',{name:'11 · Nincs adat'})).toBeTruthy();
  });

  it('keeps an unavailable reference visible instead of falling back to other observations', async () => {
    const referenced = { ...latest, content: { baselineStateId: 'absent' } };
    respond('current', [referenced, first]);
    render(<ClinicalSnapshot patient={patient} chart={chart}/>);
    await screen.findByText('A vizsgálathoz kapcsolt fogstátusz nem érhető el.');
    expect(screen.queryByText(/Trismus|A típus/)).toBeNull();
  });

  it('shows dated finalized facts, explicit negatives and an older complete dental observation without clicks', async () => {
    const fetch = respond('current', [first, recent, { ...first, id: 'superseded' }]);
    render(<ClinicalSnapshot patient={patient} chart={chart} />);
    await screen.findByText('Nem jelez');
    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch.mock.calls[0]).toContain('/api/patients/p/episodes/current/clinical');
    expect(screen.getByText('Nem ismert')).toBeTruthy();
    expect(screen.getByText('Nem')).toBeTruthy();
    expect(screen.getByText('Foghiány · K08')).toBeTruthy();
    expect(screen.getByText('Denosumab · SC · 60 mg · Folyamatban – Nem').parentElement?.textContent).toContain('2026-01-03');
    expect(screen.getByText(/Maxilla · 48 Gy/)).toBeTruthy();
    const dental = within(screen.getByRole('region', {name:'Fogászati státusz'}));
    expect(dental.getByText('2026-01-03 · Első vizsgálat')).toBeTruthy();
    expect(dental.getByRole('img', {name:'14 · Nem vizsgálható · Trismus'})).toBeTruthy();
    expect(dental.getByText('Tömött · Szuvas')).toBeTruthy();
    expect(screen.queryByText(/Korábbi allergén|Régi gyógyszer|Piszkozat|Régi kórkép/)).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('scopes facts to the explicit episode and never fills a partial diagram from older teeth', async () => {
    respond('current', [first, { ...recent, content: {
      guided: { fields: { anticoagulant: 'Igen' }, rows: {
        allergies: [{ name: 'Latex', status: 'Gyanú', reaction: 'Kiütés' }],
        bloodThinners: [{ name: 'Példaszer', route: 'Szájon át' }],
      } },
      dental: { meglevoFogak: { 47: {base:'missing'} } },
    }}]);
    render(<ClinicalSnapshot patient={patient} chart={chart} episodeId="current"/>);
    await screen.findByText('Latex (Gyanú · Kiütés)');
    expect(screen.getByText('Igen · Példaszer · Szájon át')).toBeTruthy();
    expect(screen.getByRole('img', {name:'47 · Hiányzó'})).toBeTruthy();
    expect(screen.getByRole('img', {name:'11 · Nincs adat'})).toBeTruthy();
    expect(screen.queryByText(/Trismus|Denosumab|Régi kórkép/)).toBeNull();
  });

  it('labels legacy tooth markers and implants without diagnosing unlabeled teeth or default negatives', () => {
    const fetch = respond('current', []);
    render(<ClinicalSnapshot patient={patient} chart={{...chart, exams:[]}}/>);
    expect(fetch).not.toHaveBeenCalled();
    expect(screen.getByRole('img', {name:'18 · Meglévő fog'})).toBeTruthy();
    expect(screen.getByRole('img', {name:'17 · Hiányzó · Implantátum · A típus'})).toBeTruthy();
    expect(screen.getByRole('img', {name:'16 · Szuvas'})).toBeTruthy();
    expect(screen.getByRole('img', {name:'25 · Implantátum'})).toBeTruthy();
    expect(screen.queryByText('Ép')).toBeNull();
    expect(screen.queryByText('Nem')).toBeNull();
    expect(screen.getByText('Régi kórkép')).toBeTruthy();
  });

  it('rejects mismatched review identities and does not display stale patient data', async () => {
    respond('current', [{ ...recent, patientId: 'other' }, first]);
    render(<ClinicalSnapshot patient={patient} chart={chart}/>);
    await screen.findByText(/nem érhetők el/);
    expect(screen.queryByText(/Nem jelez|Denosumab|Régi kórkép/)).toBeNull();
  });
});
