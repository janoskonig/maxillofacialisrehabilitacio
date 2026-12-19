import '@testing-library/jest-dom/vitest';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { CalendarView } from '@/components/CalendarView';
import { OpeningWorkspace } from '@/components/treatment-flow/OpeningWorkspace';
import { clinicToday } from '@/lib/calendar-view';
import { format } from 'date-fns';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const day = format(clinicToday(), 'yyyy-MM-dd');
const opening = { id: 'a', providerId: 'doctor', dentistName: 'Dr. Minta', slotPurpose: 'work',
  durationMinutes: 45, startTime: day + 'T09:00:00+01:00' };
const booked = { id: 'visit', startTime: day + 'T09:45:00+01:00', endTime: day + 'T10:15:00+01:00',
  providerId: 'doctor', patientName: 'Első beteg', patientId: 'patient1', dentistName: 'Dr. Minta' };
function serve() {
  const snapshot = {
    slotsByDate: { [day]: [opening] }, appointmentsByDate: { [day]: [booked] }, appointments: [booked],
  };
  const fetcher = vi.fn(async (url: string, _init?: RequestInit) =>
    Response.json(url.includes('/doctors') ? { doctors: [] } : snapshot));
  vi.stubGlobal('fetch', fetcher);
  return fetcher;
}

const admin = { id: 'manager', email: 'admin@example.test', role: 'admin' } as const;
const target = '2099-01-27';
const selected = { ...opening, durationMinutes: 20, startTime: target + 'T09:00:00+01:00' };
const alternate = { ...selected, id: 'b', startTime: target + 'T10:00:00+01:00', dentistName: 'Dr. Példa' };
const rankUrl = '/api/worklists/wip-next-appointments?slotId=';
function results(slot = selected, count = 1) {
  return {
    slot: { ...slot, startTime: new Date(slot.startTime).toISOString(), pool: 'work' },
    items: Array.from({ length: count }, (_, n) => ({
      patientName: 'Jelölt ' + n, patientId: 'patient' + n, episodeId: 'ep' + n, workPhaseId: 'phase' + n,
      stepLabel: 'Vázpróba', durationMinutes: 45, windowStartDate: '2099-01-05', windowEndDate: '2099-01-21',
      overdueDays: 6, waitingDays: 22,
      worklistUrl: '/patients/patient' + n + '/planner?episodeId=ep' + n + '&workPhaseId=phase' + n + '&slotId=' + slot.id,
    })),
  };
}

function openings(respond: (url: string) => Response | Promise<Response>) {
  const fetcher = vi.fn(async (url: string, _init?: RequestInit) => {
    if (url.startsWith('/api/appointments/calendar?')) return Response.json({
      slotsByDate: { [target]: [selected, alternate] },
      virtualAppointmentsByDate: { [target]: [{ ...results().items[0], patientName: 'Elavult jelölt' }] },
    });
    if (url.startsWith(rankUrl)) return respond(url);
    throw new Error('Unexpected request');
  });
  vi.stubGlobal('fetch', fetcher);
  return fetcher;
}

it('opens live clinic-wide recommendations immediately, with exact phase links and no duration cutoff', async () => {
  const data = results(selected, 12);
  const fetcher = openings(() => Response.json(data));
  render(<OpeningWorkspace day={target} slotId="a" user={admin} />);
  const candidate = await screen.findByRole('link', { name: /Jelölt 0/ });
  expect(screen.queryByRole('checkbox', { name: 'Lehetséges vizitek' })).toBeNull();
  expect(fetcher.mock.calls[0][0]).not.toContain('includeVirtual');
  expect(fetcher.mock.calls[1][0]).toBe(rankUrl + 'a');
  expect(fetcher.mock.calls[1][1]).toMatchObject({ credentials: 'include', cache: 'no-store' });
  expect(candidate).toHaveAttribute('href', data.items[0].worklistUrl);
  expect(candidate).toHaveTextContent('Első javaslat');
  expect(candidate).toHaveTextContent('Vázpróba · 45 perc');
  expect(candidate).toHaveTextContent('Határidőn túl · 6 nap');
  expect(candidate).toHaveTextContent('Várakozás az időpontig · 22 nap');
  expect(candidate).toHaveTextContent('25 perccel hosszabb');
  expect(screen.queryByText('Elavult jelölt')).toBeNull();
  expect(screen.getByText('12 találat')).toBeVisible();
  expect(screen.getAllByRole('link')).toHaveLength(10);
  fireEvent.click(screen.getByRole('button', { name: 'További vizitek (2)' }));
  expect(screen.getAllByRole('link')).toHaveLength(12);
  expect(fetcher.mock.calls.every(([, options]) => !options?.method || options.method === 'GET')).toBe(true);
});

it('does not infer a duration mismatch when the slot length is unknown', async () => {
  const opening = { ...selected, durationMinutes: null, slotPurpose: null };
  vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json(url.startsWith(rankUrl)
    ? { ...results(), slot: { ...opening, pool: 'flexible' } }
    : { slotsByDate: { [target]: [opening] } })));
  render(<OpeningWorkspace day={target} user={admin} />);
  expect(await screen.findByRole('link')).toHaveTextContent('Vázpróba · 45 perc');
  expect(screen.queryByText(/hosszabb az időablaknál/)).toBeNull();
});

it('does not silently substitute another slot for a stale opening link', async () => {
  const fetcher = openings(() => Response.json(results()));
  render(<OpeningWorkspace day={target} slotId="gone" user={admin} />);
  expect(await screen.findByText(/már nem elérhető/)).toBeVisible();
  expect(fetcher).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: /Dr. Minta/ }));
  expect(await screen.findByRole('link', { name: /Jelölt 0/ })).toBeVisible();
});

it('cancels the previous search and only shows the new slot candidates', async () => {
  let finish: (r: Response) => void = () => {};
  const old = new Promise<Response>(resolve => { finish = resolve; });
  const fetcher = openings(url => url.endsWith('=a') ? old : Response.json(results(alternate)));
  render(<OpeningWorkspace day={target} user={admin} />);
  await screen.findByText(/Munkafázisok keresése/);
  fireEvent.click(screen.getByRole('button', { name: /Dr. Példa/ }));
  expect(fetcher.mock.calls[1][1]?.signal?.aborted).toBe(true);
  finish(Response.json(results(selected, 4)));
  expect(await screen.findByRole('link')).toHaveAttribute('href', results(alternate).items[0].worklistUrl);
  expect(screen.getAllByRole('link')).toHaveLength(1);
});

it.each([{ id: 'gone' }, { providerId: 'other' }, { pool: 'consult' },
  { startTime: selected.startTime }, { durationMinutes: 10 }, null])(
  'hides stale links and reloads the exact slot on a conflict or changed slot (%j)', async change => {
    const data = results(alternate);
    let stale = true;
    const fetcher = openings(() => stale ? change
      ? Response.json({ ...data, slot: { ...data.slot, ...change } }) : Response.json({}, { status: 409 })
      : Response.json(data));
    render(<OpeningWorkspace day={target} user={admin} slotId="b" />);
    expect(await screen.findByRole('alert')).toHaveTextContent('megváltozott');
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Időpont foglalása' })).toBeNull();
    stale = false;
    fireEvent.click(screen.getByRole('button', { name: 'Frissítés' }));
    expect(await screen.findByRole('link')).toHaveAttribute('href', data.items[0].worklistUrl);
    expect(fetcher.mock.calls.filter(([url]) => url.startsWith(rankUrl)).map(([url]) => url))
      .toEqual([rankUrl + 'b', rankUrl + 'b']);
  }
);

it('distinguishes an unsuccessful lookup from an empty list without blocking a manual booking', async () => {
  let fail = true;
  openings(() => fail ? Response.json({}, { status: 500 }) : Response.json(results(selected, 0)));
  render(<OpeningWorkspace day={target} user={admin} />);
  expect(await screen.findByRole('alert')).toHaveTextContent('nem sikerült betölteni');
  expect(screen.getByRole('button', { name: 'Időpont foglalása' })).toBeEnabled();
  fail = false;
  fireEvent.click(screen.getByRole('button', { name: 'Újrapróbálás' }));
  expect(await screen.findByText(/nincs foglalható munkafázis/)).toBeVisible();
  expect(screen.queryByRole('alert')).toBeNull();
});

it('links the calendar agenda to the matching opening and keeps view switches read-only', async () => {
  const fetcher = serve();
  const open = vi.fn();
  render(<CalendarView canManageSlots onAppointmentClick={open} />);
  const list = within(await screen.findByRole('complementary', { name: 'Időpontlista' }));
  expect(screen.queryByText(/csak olvasás/)).toBeNull();
  expect(screen.getByRole('checkbox', { name: 'Foglalásra váró vizitek' })).not.toBeChecked();
  const request = fetcher.mock.calls.find(([url]) => url.startsWith('/api/appointments/calendar?'));
  expect(request?.[0]).not.toContain('includeVirtual');
  expect(request?.[1]?.cache).toBe('no-store');
  fireEvent.click(list.getByRole('button', { name: /Első beteg/ }));
  expect(open).toHaveBeenCalledWith(booked);
  fireEvent.click(list.getByRole('button', { name: /Szabad · 1/ }));
  expect(list.getByRole('link', { name: /Szabad/ })).toHaveAttribute('href', '/time-slots?slotId=a&day=' + day);
  fireEvent.change(list.getByRole('searchbox'), { target: { value: 'not found' } });
  expect(list.queryByRole('link', { name: /Szabad/ })).toBeNull();
  expect(fetcher.mock.calls.every(([, options]) => !options?.method || options.method === 'GET')).toBe(true);
});

it('omits planning and availability controls for calendar-only staff', async () => {
  const fetcher = serve();
  render(<CalendarView canPlan={false} />);
  await screen.findByRole('complementary');
  expect(screen.queryByRole('checkbox', { name: 'Foglalásra váró vizitek' })).toBeNull();
  expect(screen.queryByRole('button', { name: /Szabad/ })).toBeNull();
  expect(fetcher.mock.calls.find(([url]) => url.startsWith('/api/appointments/calendar?'))?.[0]).toContain('includeAvailableSlots=false');
});
