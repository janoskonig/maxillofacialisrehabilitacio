import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/contexts/ToastContext';
import { FlowLoader, FlowWorkspace, type FlowData } from '@/components/visit-plan/planner/flow/FlowWorkspace';
import { providerCalendar } from '@/lib/treatment-flow/engine';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function fixture(): FlowData {
  const opening = (id: string, day: string, minutes: number, time = '09:00') => ({
    id, day, minutes, time, doctor: 'doc', locked: false, patient: null,
  });
  const first = {
    id: 'a', name: 'Első próba', patient: 'p', completed: false, minutes: 30, gap: 0, deps: [],
  };
  return {
    today: '2027-01-01', warnings: [],
    snapshot: {
      doctors: [{ id: 'doc', name: 'Dr. Minta' }],
      patients: [
        { id: 'p', doctor: 'doc', name: 'Minta Anna', priority: 1, type: 'Felső' },
        { id: 'q', doctor: 'doc', name: 'Minta Pál', priority: 2, type: 'Alsó' },
      ],
      steps: [first, { ...first, id: 'b', name: 'Második próba', minutes: 45, gap: 7, deps: ['a'] },
        { ...first, id: 'c', name: 'Átadás', minutes: 60, gap: 7, deps: ['b'] },
        { ...first, id: 'd', patient: 'q', name: 'Kontroll', minutes: 45 }],
      appointments: [opening('early', '2027-01-04', 45), opening('conflict', '2027-01-04', 45, '09:15'),
        opening('later', '2027-01-13', 30), opening('second', '2027-01-20', 45), opening('last', '2027-01-27', 60)],
      assignments: [],
    },
  };
}

const select = (label: string, value: string) =>
  fireEvent.change(screen.getByRole('combobox', { name: label }), { target: { value } });
const open = () => fireEvent.click(screen.getByRole('button', { name: /Szabad hely, .* 09:00, 45 perc/ }));
const show = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

it('opens on saved visits and lets staff inspect openings without running the scheduler', () => {
  vi.useFakeTimers();
  const postMessage = vi.fn();
  vi.stubGlobal('Worker', class { postMessage = postMessage; terminate() {} });
  const source = fixture();
  const { steps, appointments, assignments } = source.snapshot;
  steps[0] = { ...steps[0], completed: true, completedAt: '2026-12-29' };
  appointments[3] = { ...appointments[3], locked: true, patient: 'p' };
  assignments.push({ step: 'b', appointment: appointments[3].id });
  const { container } = render(<FlowWorkspace source={source} />, { wrapper: ToastProvider });
  const plan = within(screen.getByRole('region', { name: 'Kezelési terv' }));
  expect(screen.getByRole('button', { name: 'Mentett terv', pressed: true })).toBeVisible();
  expect(screen.getByText('Csak olvasható')).toBeVisible();
  expect(screen.getByRole('status')).toHaveTextContent('2 beteg1 teljesült1 foglalt2 időpont nélkül');
  expect(plan.getByRole('button', { name: /Első próba/ })).toHaveTextContent(/dec. 29.*Teljesült/);
  expect(plan.getByRole('button', { name: /Második próba/, pressed: true })).toHaveTextContent(/jan. 20.*09:00.*Foglalt/);
  expect(plan.getByRole('button', { name: /Átadás/ })).toHaveTextContent('Tervezett');
  expect(screen.queryByRole('button', { name: /Szerkesztés|Próbaidőpont|Tervváltozatok/ })).toBeNull();
  show('Szabad hely, jan. 13. 09:00, 30 perc');
  const week = within(screen.getByRole('region', { name: 'Heti naptár' }));
  expect(week.getByRole('button', { name: /09:00.*Szabad/, pressed: true })).toBeVisible();
  expect(screen.queryByRole('region', { name: 'Időpont hozzárendelése' })).toBeNull();
  expect(container.querySelector('[data-kind=draft]')).toBeNull();
  act(() => vi.advanceTimersByTime(500));
  expect(postMessage).not.toHaveBeenCalled();
  show('Javaslat');
  act(() => vi.advanceTimersByTime(500));
  expect(postMessage).toHaveBeenCalledOnce();
});

it('refreshes the saved plan from the data source and clears the previous draft', async () => {
  const first = fixture();
  const refreshed = fixture();
  refreshed.snapshot.steps[0].name = 'Újonnan rögzített alkalom';
  const load = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(refreshed);
  render(<FlowLoader load={load} />, { wrapper: ToastProvider });
  expect(await screen.findByText(/Betöltve/)).toBeVisible();
  show('Kézi terv');
  show('Szerkesztés');
  fireEvent.change(screen.getByDisplayValue('Első próba'), { target: { value: 'Csak itt' } });
  show('Terv kipróbálása');
  expect(screen.getByText('Csak itt')).toBeVisible();
  show('Újratöltés');
  expect(await screen.findByText('Újonnan rögzített alkalom')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Mentett terv', pressed: true })).toBeVisible();
  show('Kézi terv');
  expect(screen.queryByText('Csak itt')).toBeNull();
  expect(load).toHaveBeenCalledTimes(2);
});

it('keeps undersized slots in the visit filter and reports shortfalls on automatic and manual proposals', async () => {
  vi.stubGlobal('Worker', undefined);
  const fetcher = vi.fn();
  vi.stubGlobal('fetch', fetcher);
  const source = fixture();
  source.snapshot.steps = [{ ...source.snapshot.steps[0], minutes: 90 }];
  source.snapshot.appointments = [source.snapshot.appointments[2]];
  render(<FlowWorkspace source={source} />, { wrapper: ToastProvider });
  show('Javaslat');
  await screen.findByText('1 / 1');
  expect(screen.getByText('Csak 30 perces hely')).toBeVisible();
  expect(screen.getByText('1 alkalom hosszabb a kijelölt idősávnál')).toBeVisible();
  fireEvent.click(screen.getByRole('checkbox', { name: /Csak a kijelölt/ }));
  fireEvent.click(screen.getByRole('button', { name: /Szabad hely, .*30 perc/ }));
  fireEvent.click(await screen.findByRole('button', { name: /60 perccel hosszabb/ }));
  expect(screen.getByText('Kézi')).toBeVisible();
  expect(screen.getByText('Csak 30 perces hely')).toBeVisible();
  expect(fetcher).not.toHaveBeenCalled();
});

it('ranks only in-scope patients, protects pinned time and discards all local choices on reset', async () => {
  const fetcher = vi.fn();
  vi.stubGlobal('fetch', fetcher);
  vi.stubGlobal('Worker', undefined);
  const source = fixture();
  render(<FlowWorkspace source={source} />, { wrapper: ToastProvider });
  show('Javaslat');
  await screen.findByText('2 / 2');
  select('Szimuláció hatóköre', 'one');
  await screen.findByText('1 / 1');
  fireEvent.click(screen.getAllByRole('button', { name: /Szabad hely, .* 09:00, 45 perc/ })[0]);
  const rank = within(screen.getByRole('region', { name: 'Időpont hozzárendelése' }));
  const pin = await rank.findByRole('button', { name: /Minta Anna/ });
  expect(rank.queryByText(/Minta Pál/)).toBeNull();
  fireEvent.click(pin);
  expect(screen.getByText('Kézi')).toBeVisible();
  expect(screen.queryByRole('button', { name: /Szabad hely, .* 09:15/ })).toBeNull();
  show('Mentett terv');
  expect(screen.getByRole('button', { name: /Szabad hely, .* 09:15/ })).toBeVisible();
  expect(screen.queryByText('Kézi')).toBeNull();
  show('Javaslat');
  expect(screen.getByText('Kézi')).toBeVisible();
  select('Beteg kiválasztása', 'q');
  open();
  expect(await screen.findByRole('button', { name: /Minta Pál.*Kontroll/ })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Alaphelyzet' }));
  expect(screen.getByRole('button', { name: 'Mentett terv', pressed: true })).toBeVisible();
  show('Javaslat');
  await screen.findByText('2 / 2');
  expect(screen.getByRole('button', { name: /Szabad hely, .* 09:15/ })).toBeVisible();
  expect(screen.queryByText('Kézi')).toBeNull();
  expect(source.snapshot.assignments).toEqual([]);
  expect(fetcher).not.toHaveBeenCalled();
});

it('can favor a shorter plan or an earlier first appointment and keeps the manual view separate', async () => {
  vi.stubGlobal('Worker', undefined);
  const source = fixture();
  // Keep the second visit on Jan 20 so starting later shortens the plan, independent of slot length.
  source.snapshot.steps[1].eligibleSlots = ['second'];
  render(<FlowWorkspace source={source} />, { wrapper: ToastProvider });
  show('Javaslat');
  select('Szimuláció hatóköre', 'one');
  const first = () => within(screen.getByRole('region', { name: 'Kezelési terv' }))
    .getByRole('button', { name: /Első próba/ });
  select('Optimalizálási cél', 'compact');
  await waitFor(() => expect(first()).toHaveTextContent('jan. 13.'));
  select('Optimalizálási cél', 'access');
  await waitFor(() => expect(first()).toHaveTextContent('jan. 4.'));
  fireEvent.click(screen.getByRole('button', { name: 'Kézi terv' }));
  expect(first()).not.toHaveTextContent('jan. 4.');
  fireEvent.click(screen.getByRole('button', { name: 'Szerkesztés' }));
  fireEvent.change(screen.getByDisplayValue('Első próba'), { target: { value: 'Próba a vázlatban' } });
  fireEvent.click(screen.getByRole('button', { name: 'Terv kipróbálása' }));
  expect(screen.getByRole('button', { name: 'Kézi terv', pressed: true })).toBeVisible();
  expect(screen.getByText('Próba a vázlatban')).toBeVisible();
  show('Mentett terv');
  expect(first()).toBeVisible();
  expect(screen.queryByText('Próba a vázlatban')).toBeNull();
  show('Kézi terv');
  expect(screen.getByText('Próba a vázlatban')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Alaphelyzet' }));
  expect(first()).toBeVisible();
  expect(screen.queryByText('Próba a vázlatban')).toBeNull();
});

it('keeps adjacent and other-provider trials available when a fixed interval crosses midnight', () => {
  const { snapshot } = fixture();
  snapshot.appointments.push({
    id: 'held', doctor: 'doc', day: '2027-01-02', time: '23:30', minutes: 60, patient: 'q', locked: true,
  });
  const start = { day: '2027-01-03', time: '00:15', minutes: 30 };
  expect(providerCalendar(snapshot, 'doc').available(start)).toBe(false);
  expect(providerCalendar(snapshot, 'doc').available({ ...start, time: '00:30' })).toBe(true);
  expect(providerCalendar(snapshot, 'other').available(start)).toBe(true);
});
