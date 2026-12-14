import '@testing-library/jest-dom/vitest';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { IntakeRecommendationBadge, IntakeWaitingList } from '@/components/widgets/IntakeRecommendationBadge';
import { projectIntake } from '@/lib/intake/queue';

const projection = projectIntake({
  today: '2026-03-01', userId: 'doctor', doctorIds: ['doctor'], personal: false, details: true,
  patients: ['Minta Pál', 'Teszt Anna', 'Példa Béla', 'Próba Éva'].map((patientName, index) => ({
    patientId: String(index), patientName, providerId: null, providerName: null,
    waitingSince: '2026-02-01', startedOn: null, bookedOn: null, lastBooking: null, blocked: false,
  })),
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('shows the time until a new treatment starts and requests no names on the patients page', async () => {
  const request = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ...projection, rows: undefined }) });
  vi.stubGlobal('fetch', request);
  render(<IntakeRecommendationBadge scope="all" refreshKey={0} />);
  const link = await screen.findByRole('link', { name: /10–14 hét múlva/ });
  expect(link).toHaveAttribute('href', '/treatment-plans');
  expect(link).toHaveTextContent('4 fő');
  expect(request.mock.calls[0][0]).toBe('/api/recommendations/intake?scope=all');
});

it('keeps the original order number and start when searching, then updates on refresh', async () => {
  const request = vi.fn().mockResolvedValueOnce({ ok: true, json: async () => projection })
    .mockResolvedValue({ ok: true, json: async () => ({ ...projection, estimate: null, rows: [] }) });
  vi.stubGlobal('fetch', request);
  render(<IntakeWaitingList />);
  expect(await screen.findByText(/10–14 hét múlva/)).toBeVisible();
  expect(screen.getAllByRole('link', { name: /Becsült kezdés/ })).toHaveLength(4);
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'béla' } });
  const result = screen.getByRole('link', { name: /Becsült kezdés/ });
  expect(screen.getByRole('link', { name: 'Tervező · Példa Béla' })).toHaveAttribute('href', '/patients/2/planner');
  expect(result).toHaveTextContent('3.');
  expect(result).toHaveTextContent('Akár most');
  expect(result).toHaveAttribute('href', '/patients/2/view');
  fireEvent.click(screen.getByRole('button', { name: 'Frissítés' }));
  expect(await screen.findByText('Nem becsülhető')).toBeVisible();
  expect(screen.queryByRole('link')).not.toBeInTheDocument();
});

it('allows retry and shows a summary without a list to restricted readers', async () => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(new Error())
    .mockResolvedValue({ ok: true, json: async () => ({ ...projection, rows: undefined, canUsePersonal: false }) }));
  render(<IntakeWaitingList />);
  fireEvent.click(await screen.findByRole('button', { name: 'Újrapróbálás' }));
  expect(await screen.findByText(/csak az összesítés/)).toBeVisible();
  expect(screen.queryByRole('searchbox')).toBeNull();
  expect(screen.queryByRole('link')).toBeNull();
});

it('offers a retry instead of displaying a stale recommendation during rollout', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce({ ok: true, json: async () => ({ recommendation: 'GO' }) })
    .mockResolvedValue({ ok: true, json: async () => projection }));
  render(<IntakeRecommendationBadge scope="all" refreshKey={0} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Újrapróbálás' }));
  expect(await screen.findByRole('link', { name: /10–14 hét múlva/ })).toBeVisible();
});
