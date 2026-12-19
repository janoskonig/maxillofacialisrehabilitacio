import '@testing-library/jest-dom/vitest';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { IntakeRecommendationBadge, IntakeWaitingList } from '@/components/widgets/IntakeRecommendationBadge';
import { projectIntake } from '@/lib/intake/queue';

const projection = projectIntake({
  today: '2026-03-01', userId: 'doctor', doctorIds: ['doctor'], personal: false, details: true,
  patients: ['Minta Pál', 'Teszt Anna', 'Példa Béla', 'Próba Éva'].map((patientName, index) => ({
    patientId: String(index), version: 'v' + index, markedAt: null, patientName, providerId: null, providerName: null,
    waitingSince: '2026-02-01', startedOn: null, bookedOn: null, lastBooking: null, blocked: false,
  })),
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('shows the time until a new treatment starts and requests no names on the patients page', async () => {
  const request = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ...projection, rows: undefined }) });
  vi.stubGlobal('fetch', request);
  render(<IntakeRecommendationBadge scope="all" refreshKey={0} />);
  const link = await screen.findByRole('link', { name: /10–14 hét múlva/ });
  expect(link).toHaveAttribute('href', '/treatment-plans?scope=all');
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

it('confirms the entire selection across searches, persists only patient IDs and versions, and restores a row', async () => {
  const { rows = [] } = projection;
  const completedRows = rows.slice(0, 2).map(({ patientName, patientId, waitingSince, providerName }) => ({
    patientId, patientName, waitingSince, providerName, version: 'done' + patientId, markedAt: '2026-03-01T10:00:00Z',
  }));
  const after = { ...projection, rows: rows.slice(2), completedRows, waitingCount: 2 };
  const request = vi.fn()
    .mockResolvedValueOnce({ ok: true, json: async () => projection })
    .mockResolvedValueOnce({ ok: true })
    .mockResolvedValueOnce({ ok: true, json: async () => after })
    .mockResolvedValueOnce({ ok: true })
    .mockResolvedValueOnce({ ok: true, json: async () => ({ ...after, completedRows: completedRows.slice(1) }) });
  vi.stubGlobal('fetch', request);
  render(<IntakeWaitingList />);
  fireEvent.click(await screen.findByRole('checkbox', { name: /Minta Pál/ }));
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Anna' } });
  fireEvent.click(screen.getByRole('checkbox', { name: /Teszt Anna/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Késznek jelölés' }));
  expect(screen.getByRole('dialog')).toHaveTextContent('Minta Pál');
  expect(screen.getByRole('dialog')).toHaveTextContent('Teszt Anna');
  expect(request).toHaveBeenCalledTimes(1);
  fireEvent.click(within(screen.getByRole('dialog')).getByText('Késznek jelölés'));
  await screen.findByRole('button', { name: 'Kész · 2' });
  expect(JSON.parse(request.mock.calls[1][1].body)).toEqual({
    action: 'complete', entries: [{ patientId: '0', version: 'v0' }, { patientId: '1', version: 'v1' }],
  });
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: '' } });
  fireEvent.click(screen.getByRole('button', { name: 'Kész · 2' }));
  fireEvent.click(screen.getByRole('button', { name: 'Visszaállítás · Minta Pál' }));
  fireEvent.click(within(screen.getByRole('dialog')).getByText('Visszaállítás'));
  await screen.findByRole('button', { name: 'Kész · 1' });
  expect(JSON.parse(request.mock.calls[3][1].body)).toEqual({
    action: 'restore', entries: [{ patientId: '0', version: 'done0' }],
  });
  expect(screen.queryByText('Minta Pál')).not.toBeInTheDocument();
});

it('cancels without writing and reloads a changed queue after a conflict', async () => {
  const request = vi.fn()
    .mockResolvedValueOnce({ ok: true, json: async () => projection })
    .mockResolvedValueOnce({ ok: false, status: 409 })
    .mockResolvedValueOnce({ ok: true, json: async () => ({ ...projection, rows: [] }) });
  vi.stubGlobal('fetch', request);
  render(<IntakeWaitingList />);
  const button = await screen.findByRole('button', { name: 'Késznek jelölés · Teszt Anna' });
  fireEvent.click(button);
  fireEvent.click(screen.getByText('Mégse'));
  expect(request).toHaveBeenCalledTimes(1);
  fireEvent.click(button);
  fireEvent.click(within(screen.getByRole('dialog')).getByText('Késznek jelölés'));
  expect(await screen.findByRole('alert')).toHaveTextContent('megváltozott');
  expect(await screen.findByText(/Jelenleg senki/)).toBeVisible();
  expect(request.mock.calls[1][1].method).toBe('POST');
  expect(request).toHaveBeenCalledTimes(3);
});

it('keeps waiting and completed patients visible in Treatment Flow without exposing edits', async () => {
  const request = vi.fn().mockResolvedValue({ ok: true, json: async () => projection });
  vi.stubGlobal('fetch', request);
  render(<IntakeWaitingList readOnly />);
  expect(await screen.findByText('Minta Pál')).toBeVisible();
  expect(screen.queryByRole('checkbox')).toBeNull();
  expect(screen.queryByRole('button', { name: /Késznek jelölés/ })).toBeNull();
  expect(screen.getByRole('link', { name: 'Tervező · Teszt Anna' })).toHaveAttribute('href', '/patients/1/planner');
  fireEvent.click(screen.getByRole('button', { name: 'Kész · 0' }));
  expect(screen.queryByRole('button', { name: /Visszaállítás/ })).toBeNull();
  expect(request.mock.calls.every(([, options]) => (options?.method ?? 'GET') === 'GET')).toBe(true);
});
