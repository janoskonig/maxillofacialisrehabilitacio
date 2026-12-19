import '@testing-library/jest-dom/vitest';
import type { ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import TodaysAppointmentsPage from '@/app/today/page';

const mocks = vi.hoisted(() => ({ router: { push: vi.fn() }, user: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => mocks.router }));
vi.mock('@/lib/auth', () => ({ getCurrentUser: mocks.user }));
vi.mock('@/components/layout/AppShell', () => ({ AppShell: ({ children }: { children: ReactNode }) => <main>{children}</main> }));
vi.mock('@/hooks/useStaffTaskSummary', () => ({ useStaffTaskSummary: () => ({ summary: { totalOpen: 0 } }) }));
vi.mock('@/hooks/useStaffInboxSummary', () => ({ useStaffInboxSummary: () => ({ summary: { patientUnread: 0, doctorUnread: 0 } }) }));

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

const first = {
  id: 'one', patientId: 'patient-a', episodeId: 'episode-a', workPhaseId: 'phase',
  patientName: 'Minta Anna', startTime: '2027-01-11T08:30:00Z', dentistEmail: 'a@example.test',
  dentistName: 'Dr. Első', stepLabel: 'Vázpróba', appointmentStatus: 'no_show', rebookNeeded: true, canRebook: true,
};
const second = {
  id: 'two', patientId: 'patient-b', episodeId: 'episode-b', patientName: 'Minta Bálint',
  startTime: '2027-01-11T12:00:00Z', dentistEmail: 'b@example.test', dentistName: 'Dr. Második',
  appointmentStatus: 'completed', timePrecision: 'day', completionNotes: 'Kontroll megtörtént.',
};
function setup(role: string) {
  mocks.user.mockResolvedValue({ role });
  const read = vi.fn(async (url: string, _init: RequestInit) => {
    if (url === '/api/dashboard?compact=1') return Response.json({
      nextAppointments: [first, second],
      pendingAppointments: [{ ...first, id: 'pending', patientName: 'Ajánlatra vár' }],
    });
    if (url === '/api/appointments/today') return Response.json({ appointments: [first, second] });
    throw new Error('Unexpected request');
  });
  vi.stubGlobal('fetch', read);
  render(<TodaysAppointmentsPage />);
  return read;
}

it('keeps the filtered stats, notes and episode links without mounting any editable outcomes', async () => {
  const read = setup('admin');
  const agenda = within(await screen.findByRole('region', { name: 'Mai időpontok' }));
  expect(await agenda.findByText('09:30')).toBeInTheDocument();
  expect(agenda.getByText('Pontos idő nélkül')).toBeInTheDocument();
  expect(agenda.getByText('Kontroll megtörtént.')).toBeInTheDocument();
  expect(agenda.getByText('2 időpont')).toBeVisible();
  expect(screen.getAllByText('Minta Anna')).toHaveLength(1);
  expect(await screen.findByRole('link', { name: /Ajánlatra vár/ })).toHaveAttribute('href', '/patients/patient-a/planner?episodeId=episode-a&appointments=1');
  fireEvent.change(screen.getByLabelText('Szűrés orvosra'), { target: { value: 'a@example.test' } });
  expect(agenda.getByText('1 időpont')).toBeVisible();
  expect(agenda.queryByText('Minta Bálint')).toBeNull();
  expect(agenda.getByRole('link', { name: 'Minta Anna' })).toHaveAttribute('href', '/patients/patient-a/view?appointmentId=one&episodeId=episode-a');
  expect(agenda.getByRole('link', { name: 'Időpont kezelése' })).toHaveAttribute('href', '/patients/patient-a/planner?episodeId=episode-a&appointments=1&statusAppointmentId=one');
  expect(agenda.getByRole('link', { name: 'Újratervezés' })).toHaveAttribute('href', '/patients/patient-a/planner?episodeId=episode-a&workPhaseId=phase');
  expect(agenda.queryByRole('button')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Mai időpontok frissítése' }));
  await waitFor(() => expect(read).toHaveBeenCalledTimes(3));
  expect(read.mock.calls.every(([, options]) => (options.method ?? 'GET') === 'GET')).toBe(true);
});

it('does not advertise clinical planning or appointment details to technicians', async () => {
  setup('technikus');
  expect(await screen.findByText('Vázpróba')).toBeInTheDocument();
  expect(screen.queryByRole('link', { name: /Újratervezés|Időpont kezelése/ })).toBeNull();
});
