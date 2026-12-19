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
const next = { virtualKey: 'key1', patientName: 'Második beteg', assignedProviderId: 'doctor', durationMinutes: 45,
  patientId: 'patient2', pool: 'work', stepLabel: 'Vázpróba', virtualStatus: 'READY', windowStartDate: day,
  windowEndDate: day, worklistUrl: '/patients/patient2/planner?episodeId=ep' };

function serve() {
  const snapshot = {
    slotsByDate: { [day]: [opening] }, appointmentsByDate: { [day]: [booked] },
    appointments: [
      booked,
      { ...booked, id: 'other', providerId: 'otherDoctor', startTime: opening.startTime },
      { ...booked, id: 'declined', approvalStatus: 'rejected', startTime: opening.startTime },
      { ...booked, id: 'cancelled', appointmentStatus: 'cancelled_by_doctor', startTime: opening.startTime },
    ],
    virtualAppointmentsByDate: { [day]: [next,
      { ...next, virtualKey: 'key2', patientName: 'Más orvos', assignedProviderId: 'otherDoctor' },
      { ...next, virtualKey: 'key3', patientName: 'Másik cél', pool: 'consult' },
      { ...next, virtualKey: 'key4', patientName: 'Ütköző beteg', patientId: 'patient1' },
    ] },
  };
  const fetcher = vi.fn(async (url: string, _init?: RequestInit) =>
    Response.json(url.includes('/doctors') ? { doctors: [] } : {
      ...snapshot, virtualAppointmentsByDate: url.includes('includeVirtual=true') ? snapshot.virtualAppointmentsByDate : undefined,
    }));
  vi.stubGlobal('fetch', fetcher);
  return fetcher;
}

it('opens saved slots without suggestions and only requests candidates for a local preview', async () => {
  const fetcher = serve();
  render(<OpeningWorkspace day={day} slotId="a" />);
  await screen.findByRole('button', { name: /Dr. Minta/ });
  expect(screen.getByText('Rögzített adatok · csak olvasás')).toBeVisible();
  expect(screen.queryByRole('link')).toBeNull();
  expect(screen.queryByRole('combobox', { name: 'Időtartam' })).toBeNull();
  expect(fetcher.mock.calls[0][0]).not.toContain('includeVirtual');
  const preview = screen.getByRole('checkbox', { name: 'Lehetséges vizitek' });
  fireEvent.click(preview);
  expect(await screen.findByRole('link', { name: /Második beteg/ })).toHaveAttribute('href', next.worklistUrl);
  expect(fetcher.mock.calls[1][0]).toContain('includeVirtual=true');
  expect(screen.getByText(/Előnézet · a változtatásokat nem mentjük/)).toBeVisible();
  expect(screen.queryByText('Más orvos')).toBeNull();
  expect(screen.queryByText('Másik cél')).toBeNull();
  expect(screen.queryByText('Ütköző beteg')).toBeNull();
  const duration = screen.getByRole('combobox', { name: 'Időtartam' });
  fireEvent.change(duration, { target: { value: '30' } });
  const candidate = screen.getByRole('link');
  expect(candidate).toHaveAttribute('href', next.worklistUrl);
  expect(candidate).toHaveTextContent('Vázpróba · 45 perc');
  expect(candidate).toHaveTextContent('A tervezett vizit 15 perccel hosszabb az időablaknál.');
  fireEvent.change(duration, { target: { value: '60' } });
  expect(screen.getByRole('alert')).toHaveTextContent('már van foglalása');
  expect(screen.queryByRole('link')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Visszaállítás' }));
  expect(screen.getByRole('link', { name: /Második beteg/ })).toBeVisible();
  expect(screen.queryByText(/hosszabb az időablaknál/)).toBeNull();
  expect(fetcher).toHaveBeenCalledTimes(2);
  fireEvent.click(preview);
  await screen.findByRole('button', { name: /Dr. Minta/ });
  expect(screen.queryByRole('link')).toBeNull();
  expect(fetcher.mock.calls[2][0]).not.toContain('includeVirtual');
  expect(fetcher.mock.calls.every(([, options]) => !options?.method || options.method === 'GET')).toBe(true);
});

it('does not silently substitute another slot for a stale opening link', async () => {
  serve();
  render(<OpeningWorkspace day={day} slotId="gone" />);
  expect(await screen.findByText(/már nem elérhető/)).toBeVisible();
  expect(screen.queryByRole('link')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /Dr. Minta/ }));
  fireEvent.click(screen.getByRole('checkbox', { name: 'Lehetséges vizitek' }));
  expect(await screen.findByRole('link', { name: /Második beteg/ })).toBeVisible();
});

it('links the calendar agenda to the matching opening and keeps view switches read-only', async () => {
  const fetcher = serve();
  const open = vi.fn();
  render(<CalendarView canManageSlots onAppointmentClick={open} />);
  const list = within(await screen.findByRole('complementary', { name: 'Időpontlista' }));
  expect(screen.getByText('Rögzített adatok · csak olvasás')).toBeVisible();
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
