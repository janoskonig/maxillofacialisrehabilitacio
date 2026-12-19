import '@testing-library/jest-dom/vitest';
import type { ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import CalendarPage from '@/app/calendar/page';

const mocks = vi.hoisted(() => ({ router: { push: vi.fn() }, user: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => mocks.router }));
vi.mock('@/lib/auth', () => ({ getCurrentUser: mocks.user }));
vi.mock('@/components/layout/AppShell', () => ({ AppShell: ({ children }: { children: ReactNode }) => <main>{children}</main> }));
vi.mock('@/contexts/ToastContext', () => ({ useToast: () => ({ showToast: vi.fn() }) }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  window.history.replaceState(null, '', '/');
});

function openCalendar(user: { role: string; restrictedView?: boolean }, id = 'visit') {
  mocks.user.mockResolvedValue(user);
  const appointment = {
    id: 'visit', startTime: '2027-01-15T10:00:00Z', previousStartTime: '2027-01-15T08:30:00Z',
    patientId: 'patient', patientTaj: '123456789', patientName: 'Minta Anna',
    episodeId: 'ep', workPhaseId: 'phase', phaseLabels: ['Lenyomat', 'Harapás'], durationMinutes: 45,
  };
  window.history.replaceState(null, '', '/calendar?date=2027-01-15&view=day&appointmentId=' + id);
  const read = vi.fn(async (url: string, _init: RequestInit) => Response.json(url.endsWith('/doctors')
    ? { doctors: [] } : { appointments: [appointment], appointmentsByDate: { '2027-01-15': [appointment] } }));
  vi.stubGlobal('fetch', read);
  render(<CalendarPage />);
  return read;
}

it('opens a saved calendar link on the correct visit, preserves chart context and masks the TAJ', async () => {
  const read = openCalendar({ role: 'admin' });
  const detail = within(await screen.findByRole('dialog', { name: 'Minta Anna' }));
  expect(detail.getByText('TAJ ••• ••• 789')).toBeVisible();
  expect(screen.queryByText(/123456789/)).toBeNull();
  expect(detail.getByText('Lenyomat, Harapás')).toBeVisible();
  expect(detail.getByText(/09:30/)).toBeVisible();
  expect(detail.getByText(/11:00 – 11:45 · 45 perc/)).toBeVisible();
  expect(detail.getByRole('link', { name: 'Betegkarton megnyitása' })).toHaveAttribute('href', '/patients/patient/view?appointmentId=visit&episodeId=ep');
  expect(detail.getByRole('link', { name: 'Kezelési terv' })).toHaveAttribute('href', '/patients/patient/planner?episodeId=ep&workPhaseId=phase');
  expect(screen.getByRole('button', { name: 'Új időpont' })).toBeInTheDocument();
  expect(detail.getByRole('link', { name: 'Időpont kezelése' })).toHaveAttribute('href', '/patients/patient/planner?episodeId=ep&appointments=1&statusAppointmentId=visit');
  expect(read.mock.calls.some(([url]) => url.includes('startDate=2027-01-15&endDate=2027-01-16'))).toBe(true);
  expect(read.mock.calls.every(([, options]) => (options.method ?? 'GET') === 'GET')).toBe(true);
  fireEvent.click(detail.getByRole('button', { name: 'Bezárás' }));
  expect(window.location.search).not.toContain('appointmentId');
  expect(window.location.search).toContain('date=2027-01-15');
});

it('does not silently open another appointment for an outdated link', async () => {
  openCalendar({ role: 'admin' }, 'gone');
  expect(await screen.findByText(/hivatkozott időpont ebben a nézetben nem található/)).toBeVisible();
  expect(screen.queryByRole('dialog')).toBeNull();
});

it.each([{ role: 'technikus' }, { role: 'fogpótlástanász', restrictedView: true }])(
  'hides activity requiring planning access for %o', async user => {
    openCalendar(user);
    await screen.findByRole('dialog');
    expect(screen.queryByRole('link', { name: 'Kezelési terv' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Időpont kezelése' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Új időpont' })).toBeNull();
    expect(screen.queryByRole('checkbox', { name: 'Foglalásra váró vizitek' })).toBeNull();
  });
