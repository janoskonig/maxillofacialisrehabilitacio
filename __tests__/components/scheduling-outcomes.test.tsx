import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { AppointmentOutcomeList } from '@/components/appointments/AppointmentOutcomeList';
import { AppointmentBookingSection } from '@/components/AppointmentBookingSection';
import { ConditionalAppointmentOffers } from '@/components/ConditionalAppointmentOffers';
import { NotificationNotice } from '@/components/appointments/NotificationNotice';

vi.mock('@/contexts/ToastContext', () => ({ useToast: () => ({ confirm: vi.fn(), showToast: vi.fn() }) }));
const state = vi.hoisted(() => ({ push: vi.fn(), visits: [] as Record<string, unknown>[], save: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: state.push }) }));
vi.mock('@/hooks/useAppointmentBooking', () => ({ useAppointmentBooking: () => ({
  appointments: state.visits, availableSlots: [], availableCims: [], DEFAULT_CIM: '',
  userRole: 'admin', roleLoaded: true, loading: false, updateAppointmentStatus: state.save,
}) }));

const visit = {
  id: 'a1', patientId: 'patient', patientName: 'Test case', patientTaj: null,
  startTime: '2021-06-03T08:00:00Z', cim: null, teremszam: '123', appointmentStatus: null,
  episodeId: 'episode-2', workPhaseId: 'phase-7', stepCode: 'delivery',
};
const success = (data: unknown) => ({ ok: true, json: async () => data });
const showDetails = () => fireEvent.click(screen.getByRole('button', { name: /Kimenetel és részletek/ }));
const edit = () => {
  showDetails();
  fireEvent.click(screen.getByRole('button', { name: /Státusz és típus|Típus és címke/ }));
};
afterEach(() => {
  cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); state.visits = [];
});

describe('Today outcome editor', () => {
  it.each(['no_show', 'cancelled_by_doctor', 'cancelled_by_patient'])('saves a %s note and keeps the draft on status change', async status => {
    const fetch = vi.fn(async (_url: string, init: RequestInit) =>
      success({ appointment: { ...visit, ...JSON.parse(String(init.body)) } }));
    vi.stubGlobal('fetch', fetch);
    render(<AppointmentOutcomeList appointments={[visit]} />);
    edit();
    const select = screen.getByLabelText('Státusz');
    fireEvent.change(select, { target: { value: status } });
    fireEvent.change(screen.getByLabelText('Megjegyzés'), { target: { value: 'Rögzített indok' } });
    fireEvent.change(select, { target: { value: '' } });
    fireEvent.change(select, { target: { value: status } });
    expect(screen.getByLabelText('Megjegyzés')).toHaveValue('Rögzített indok');
    fireEvent.click(screen.getByText('Mentés'));
    await screen.findByText('Rögzített indok');
    expect(JSON.parse(String(fetch.mock.calls[0][1].body))).toEqual({
      appointmentStatus: status, completionNotes: 'Rögzített indok',
    });
  });

  it('uses the clinic clock and suppresses a stale rebook flag on a closed course', () => {
    render(<AppointmentOutcomeList appointments={[{
      ...visit, appointmentStatus: 'no_show', rebookNeeded: true, canRebook: false,
    }]} />);
    expect(screen.getByText('10:00')).toBeInTheDocument();
    expect(screen.queryByTitle('Új időpont foglalása ehhez a lépéshez')).not.toBeInTheDocument();
  });

  it('edits type without erasing the unsuccessful outcome or losing the rebook link', async () => {
    const unsuccessful = { ...visit, appointmentStatus: 'unsuccessful', rebookNeeded: true };
    const fetch = vi.fn(async (_url: string, _init: RequestInit) =>
      success({ appointment: { ...unsuccessful, appointmentType: 'egyeb' } }));
    vi.stubGlobal('fetch', fetch);
    render(<AppointmentOutcomeList appointments={[unsuccessful]} />);
    edit();
    expect(screen.getByLabelText('Státusz')).toBeDisabled();
    expect(screen.getByLabelText('Státusz')).toHaveValue('unsuccessful');
    fireEvent.change(screen.getByLabelText('Típus'), { target: { value: 'egyeb' } });
    fireEvent.click(screen.getByText('Mentés'));
    fireEvent.click(await screen.findByTitle('Új időpont foglalása ehhez a lépéshez'));
    expect(JSON.parse(String(fetch.mock.calls[0][1].body))).toEqual({ appointmentType: 'egyeb' });
    expect(state.push).toHaveBeenCalledWith('/patients/patient/episodes?episodeId=episode-2&rebookPhase=phase-7#kezelesi-alkalmak');
  });

  it('keeps the stage warning and directs staff to the episode after incoming data refreshes', async () => {
    const saved = { ...visit, appointmentStatus: 'completed', completionNotes: 'Átadás' };
    vi.stubGlobal('fetch', async () => success({
      appointment: saved,
      stageTransition: { skipped: true, message: 'A stádium nem változott.' },
    }));
    const { rerender } = render(<AppointmentOutcomeList appointments={[visit]} />);
    showDetails();
    fireEvent.click(screen.getByRole('button', { name: 'Teljesült' }));
    fireEvent.change(screen.getByLabelText('Megjegyzés'), { target: { value: 'Átadás' } });
    fireEvent.click(screen.getByText('Mentés'));
    await screen.findByRole('alert');
    rerender(<AppointmentOutcomeList appointments={[saved]} />);
    expect(screen.getByRole('alert')).toHaveTextContent('A stádium nem változott.');
    expect(screen.getByText('Epizód megnyitása')).toHaveAttribute('href', '/patients/patient/view?appointmentId=a1&episodeId=episode-2');
  });

  it('only offers correction, never ordinary cancellation or download, for completed visits', async () => {
    state.visits = [{ ...visit, appointmentStatus: 'completed', completionNotes: 'Teszt' }];
    state.save.mockResolvedValue({ success: true });
    vi.stubGlobal('alert', vi.fn());
    render(<AppointmentBookingSection patientId="patient" standalone />);
    fireEvent.click(screen.getByText(/Korábbi és lezárt időpontok/));
    expect(screen.queryByTitle('Időpont módosítása')).toBeNull();
    expect(screen.queryByText('Lemondás')).toBeNull();
    expect(screen.queryByText('.ics')).toBeNull();
    fireEvent.click(screen.getByTitle('Státusz szerkesztése'));
    fireEvent.change(screen.getByLabelText('Státusz'), { target: { value: 'no_show' } });
    fireEvent.click(screen.getByText('Mentés'));
    expect(state.save).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText(/Helyesbítés indoka/), { target: { value: 'Téves státuszválasztás' } });
    fireEvent.click(screen.getByText('Mentés'));
    await waitFor(() => expect(state.save).toHaveBeenCalledWith('a1', {
      appointmentStatus: 'no_show', correctionReason: 'Téves státuszválasztás',
    }));
  });

  it('preloads the room for an active appointment and hides ordinary moves on pending offers', () => {
    state.visits = [{ ...visit, startTime: '2099-01-03T08:00:00Z' },
      { ...visit, id: 'a2', startTime: '2099-01-04T08:00:00Z', approvalStatus: 'pending' }];
    render(<AppointmentBookingSection patientId="patient" standalone />);
    expect(screen.getAllByTitle('Időpont módosítása')).toHaveLength(1);
    expect(screen.getAllByText('.ics')).toHaveLength(1);
    fireEvent.click(screen.getByTitle('Időpont módosítása'));
    expect(screen.getByDisplayValue('123')).toBeInTheDocument();
  });

  it('shows the saved result and failed patient notice with a contact link', () => {
    render(<NotificationNotice notice={{
      patientId: 'patient', result: 'Időpont módosítva.', notifications: { patient: 'failed', dentist: 'submitted' },
    }} dismiss={vi.fn()} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Időpont módosítva.');
    expect(screen.getByRole('alert')).toHaveTextContent('az e-mail küldése sikertelen');
    expect(screen.getByRole('link')).toHaveAttribute('href', '/patients/patient/view');
  });

  it('requests patient-scoped offers before paging and can load a second page', async () => {
    const fetch = vi.fn(async (url: string) => {
      if (url.startsWith('/api/time-slots')) return success({ timeSlots: [] });
      const page = new URL(url, 'http://localhost').searchParams.get('page');
      return success({ appointments: [{ ...visit, id: page, createdAt: visit.startTime, approvalStatus: 'pending' }],
        pagination: { totalPages: 2 } });
    });
    vi.stubGlobal('fetch', fetch);
    render(<ConditionalAppointmentOffers patientId="patient" patientEmail="fixture@example.test" />);
    const button = await screen.findByText('Korábbi ajánlatok betöltése');
    fireEvent.click(button);
    await waitFor(() => expect(screen.queryByText('Korábbi ajánlatok betöltése')).toBeNull());
    const urls = fetch.mock.calls.filter(([url]) => url.includes('appointments')).map(([url]) => new URL(url, 'http://localhost').searchParams);
    expect(urls.map(params => params.get('page'))).toEqual(['1', '2']);
    expect(urls.every(params => params.get('patientId') === 'patient' && params.get('offersOnly') === 'true')).toBe(true);
  });
});
