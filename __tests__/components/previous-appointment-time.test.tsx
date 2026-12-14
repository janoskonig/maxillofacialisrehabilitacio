import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { PreviousAppointmentTime } from '@/components/appointments/PreviousAppointmentTime';
import { CalendarEvent } from '@/components/CalendarEvent';
import { WeekView } from '@/components/WeekView';
import { PortalDashboard } from '@/components/patient-portal/PortalDashboard';
import { PatientAppointmentsList } from '@/components/patient-portal/PatientAppointmentsList';

const { push, showToast } = vi.hoisted(() => ({ push: vi.fn(), showToast: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));
vi.mock('@/contexts/ToastContext', () => ({ useToast: () => ({ showToast }) }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const appointment = {
  id: 'test',
  canCancel: true,
  startTime: '2099-07-14T07:30:00Z',
  previousStartTime: '2099-07-13T23:15:00Z',
  patientName: 'Teszt',
  patientTaj: null,
  dentistEmail: 'doctor@example.test',
};

describe('rescheduled appointment times', () => {
  it('omits missing, invalid and equivalent previous times', () => {
    const { container } = render(<>
      <PreviousAppointmentTime startTime={appointment.startTime} />
      <PreviousAppointmentTime startTime={appointment.startTime} previousStartTime={null} />
      <PreviousAppointmentTime startTime={appointment.startTime} previousStartTime="invalid" />
      <PreviousAppointmentTime startTime={new Date(NaN)} previousStartTime={appointment.previousStartTime} />
      <PreviousAppointmentTime startTime={appointment.startTime} previousStartTime="2099-07-14T09:30:00+02:00" />
    </>);
    expect(container).toBeEmptyDOMElement();
  });

  it('keeps the previous local date and year when compact times cross midnight on New Year’s Eve', () => {
    const { container } = render(<PreviousAppointmentTime compact
      previousStartTime={new Date('2026-12-31T22:45:00Z')} startTime={new Date('2026-12-31T23:10:00Z')} />);
    expect(container.querySelector('s')).toHaveTextContent('2026. 12.31. 23:45');
  });

  it('shows the old time above the current time on a compact calendar card and preserves its click action', () => {
    const onClick = vi.fn();
    render(<CalendarEvent appointment={appointment} compact onClick={onClick} />);
    const card = screen.getByRole('button', { name: /Korábban.*01:15.*új időpont.*09:30/ });
    expect(card.querySelector('s')?.textContent).toBe('01:15');
    expect(screen.getByText('09:30').closest('s')).toBeNull();
    fireEvent.click(card);
    expect(onClick).toHaveBeenCalledOnce();
  });

  it('never exposes technical times for a day-only calendar entry', () => {
    const { container } = render(<CalendarEvent appointment={{ ...appointment, timePrecision: 'day' }} />);
    expect(container.querySelector('s')).toBeNull();
    expect(screen.getByText('Pontos idő nem ismert')).toBeVisible();
  });

  it('groups a moved visit only under its current hour and keeps stacked weekly appointments clickable', () => {
    const moved = { ...appointment, previousStartTime: '2099-07-12T08:30:00Z' };
    const other = { ...appointment, id: 'later', patientName: 'Másik', startTime: '2099-07-14T07:45:00Z', previousStartTime: null };
    const visits = [moved, other];
    const onAppointmentClick = vi.fn();
    render(<WeekView currentDate={new Date(2099, 6, 14)} appointments={visits}
      appointmentsByDate={{ '2099-07-14': visits }} onAppointmentClick={onAppointmentClick} />);
    const card = screen.getByRole('button', { name: /07\.12\. 10:30.*09:30/ });
    const later = screen.getByRole('button', { name: /09:45/ });
    expect(screen.getAllByRole('button')).toHaveLength(2);
    expect(screen.getByText('09:00').parentElement).toContainElement(card);
    expect(card.parentElement).toContainElement(later);
    fireEvent.click(card);
    expect(onAppointmentClick).toHaveBeenCalledWith(moved);
  });

  it('shows both times in the summary and details of the next portal appointment', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/api/patient-portal/patient') return { ok: true, json: async () => ({ patient: { nev: 'Teszt' } }) };
      if (url === '/api/patient-portal/appointments') return { ok: true, json: async () => ({ appointments: [appointment] }) };
      return { ok: false };
    }));
    render(<PortalDashboard />);
    const displayed = await screen.findAllByText(/09:30/);
    expect(displayed).toHaveLength(2);
    for (const current of displayed) {
      expect(current.closest('s')).toBeNull();
      expect(current.previousElementSibling?.querySelector('s')).toHaveTextContent('01:15');
    }
  });

  it('uses Budapest time on the portal list and in the cancellation dialog, leaving free slots alone', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => ({
      ok: true, json: async () => url === '/api/patient-portal/appointments'
        ? { appointments: [appointment] }
        : { timeSlots: [{ ...appointment, id: 'free', startTime: '2099-07-14T08:30:00Z' }] },
    })));
    const { container } = render(<PatientAppointmentsList />);
    await screen.findByText(/09:30/);
    await screen.findByText(/10:30/);
    expect(container.querySelectorAll('s')).toHaveLength(1);
    expect(container.querySelector('s')).toHaveTextContent(/júl\. 14\. 01:15/);
    expect(screen.getByText(/09:30/).closest('s')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Lemondás/ }));
    const dialog = screen.getByRole('dialog');
    expect(dialog.querySelector('s')).toHaveTextContent(/01:15/);
    expect(dialog).toHaveTextContent(/09:30/);
  });
});
