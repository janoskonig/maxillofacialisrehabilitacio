import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { PatientOverviewTab } from '@/components/PatientOverviewTab';
import { composePatientChart } from '@/lib/patient-chart/compose';
import { patientSchema } from '@/lib/types';

vi.mock('@/components/EpisodeStageCard', () => ({ EpisodeStageCard: () => null }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const patient = patientSchema.parse({ id: crypto.randomUUID(), nev: 'Teszt Elek', primerMutetLeirasa: 'Első műtét' });
const id = patient.id!;
const five = Array.from({ length: 5 }, (_, i) => i + 1);
const base = composePatientChart(patient, [], [], [], true);

it('kattintás nélkül láthatók a teljes előzmények, a feladatok és az iratok', async () => {
  const surgeries = five.map(i => ({
    ...base.surgeries[0],
    surgery: { ...base.surgeries[0].surgery, id: crypto.randomUUID(), procedure: 'Beavatkozás ' + i },
  }));
  const chart = { ...base, surgeries, summary: 'Részletes előzmény', referrals: five.map(i => ({
    doctor: 'Beutaló ' + i, indication: 'Indok ' + i, day: '2024-02-11', source: { label: 'Karton' },
  })) };
  const doc = { patientId: id, id: 'one', filename: 'lelet.pdf', description: 'Lelet összefoglaló',
    tags: ['OP'], uploadedByName: 'Dr. Példa', uploadedAt: '2025-03-16T08:30:00Z' };
  const logs = five.map(i => ({ id: i, subject: 'Cím ' + i, content: 'Teljes üzenet '.repeat(15) + i,
    communicationType: 'message', createdAt: '2025-03-15T10:00:00Z' }));
  const tasks = five.map(i => ({ id: i, title: 'Teendő ' + i, description: 'Részletek ' + i }));
  vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json(
    url.endsWith('/chart') ? chart : url.endsWith('/documents')
      ? { documents: [doc, { ...doc, patientId: 'other', filename: 'Téves.pdf' }] }
      : { tasks, logs, items: [], appointments: [] },
  )));
  const { container } = render(<PatientOverviewTab patient={patient} onGoToTab={vi.fn()} />);
  await screen.findByText('Részletes előzmény');
  expect(screen.getByText('Beavatkozás 5')).toBeTruthy();
  expect(screen.getByText(/Indok 5/)).toBeTruthy();
  expect(screen.getByText('Részletek 5')).toBeTruthy();
  expect(screen.getByText(logs[4].content)).toBeTruthy();
  expect(screen.getByText('Lelet összefoglaló')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'lelet.pdf' }).getAttribute('href'))
    .toBe('/api/patients/' + id + '/documents/one?inline=true');
  expect(screen.queryByText('Téves.pdf')).toBeNull();
  expect(container.querySelector('details:not([open]), .truncate, [class*="line-clamp-"]')).toBeNull();
});

it('korlátozott nézetben nem kér le klinikai adatot, feladatot és dokumentumot', () => {
  const fetcher = vi.fn();
  vi.stubGlobal('fetch', fetcher);
  render(<PatientOverviewTab patient={patient} canSeeClinical={false} canSeeTasks onGoToTab={vi.fn()} />);
  expect(screen.queryByText('Első műtét')).toBeNull();
  expect(fetcher).not.toHaveBeenCalled();
});
