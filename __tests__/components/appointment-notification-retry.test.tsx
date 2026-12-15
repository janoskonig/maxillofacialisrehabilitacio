import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { NotificationNotice } from '@/components/appointments/NotificationNotice';
import { AppointmentBooking } from '@/components/AppointmentBooking';
import { AppointmentBookingSection } from '@/components/AppointmentBookingSection';
import { ConditionalAppointmentOffers } from '@/components/ConditionalAppointmentOffers';
import { TimeSlotsManager } from '@/components/TimeSlotsManager';

vi.mock('@/lib/auth', () => ({ getCurrentUser: async () => ({ role: 'admin' }) }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const retryUrl = '/api/appointments/notifications/retry';
const patientLabel = 'E-mail újraküldése a páciensnek';
const dentistLabel = 'E-mail újraküldése az orvosnak';
const notifications = { patient: 'failed', dentist: 'submitted', retryIds: { patient: 'p-retry' } } as const;
const notice = { patientId: 'patient', result: 'Időpont módosítva.', notifications };
const submitted = () => Response.json({ status: 'submitted' });
const patientButton = () => screen.getByRole('button', { name: patientLabel });

describe('Retry one appointment email', () => {
  it('only retries the selected recipient once and cannot submit the surrounding form', async () => {
    let finish!: (response: Response) => void;
    const api = vi.fn().mockImplementationOnce(() => new Promise<Response>(resolve => { finish = resolve; }))
      .mockResolvedValueOnce(submitted());
    vi.stubGlobal('fetch', api);
    const submit = vi.fn();
    const both = { ...notice, notifications: { ...notifications, dentist: 'failed',
      retryIds: { patient: 'p-retry', dentist: 'd-retry' } } } as const;
    const renderNotice = () => (
      <form onSubmit={submit}><NotificationNotice notice={{ ...both }} dismiss={vi.fn()} /></form>
    );
    const view = render(renderNotice());
    fireEvent.click(patientButton());
    fireEvent.click(patientButton());
    const dentist = screen.getByRole('button', { name: dentistLabel });
    expect(patientButton()).toBeDisabled();
    expect(patientButton()).toHaveAttribute('aria-busy', 'true');
    expect(dentist).toBeDisabled();
    expect(screen.getByText('Bezárás')).toBeDisabled();
    expect(api).toHaveBeenCalledTimes(1);
    expect(api).toHaveBeenCalledWith(retryUrl, {
      method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ retryId: 'p-retry' }),
    });
    await act(async () => { finish(submitted()); });
    expect(screen.getByRole('alert')).toHaveTextContent(/Orvos: az e-mail küldése sikertelen/);
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.queryByText(patientLabel)).toBeNull();
    fireEvent.click(dentist);
    await screen.findByRole('status');
    view.rerender(renderNotice());
    const status = screen.getByRole('status');
    expect(status).toHaveTextContent(notice.result);
    expect(status).toHaveTextContent('Páciens: e-mail átadva a levelezőszervernek');
    expect(status).toHaveTextContent('Orvos: e-mail átadva a levelezőszervernek');
    expect(screen.queryByText(/E-mail újraküldése/)).toBeNull();
    expect(api).toHaveBeenCalledTimes(2);
    expect(api.mock.calls[1][1].body).toBe(JSON.stringify({ retryId: 'd-retry' }));
    expect(submit).not.toHaveBeenCalled();
  });

  it.each(['submitted', 'no_address', 'blocked', 'dry_run', 'failed'] as const)(
    'offers no retry for %s without an eligible failed notification', patient => {
      const retryIds = patient === 'failed' ? undefined : notifications.retryIds;
      render(<NotificationNotice notice={{ ...notice, notifications: { patient, retryIds } }} dismiss={vi.fn()} />);
      expect(screen.queryByText(/E-mail újraküldése/)).toBeNull();
      if (patient === 'failed' || patient === 'no_address') {
        expect(screen.getByRole('link')).toHaveAttribute('href', '/patients/patient/view');
      }
    },
  );

  it.each([200, 409])('keeps the contact fallback after a terminal retry failure (%i)', async code => {
    const response = Response.json(code === 200 ? { status: 'failed' } : { error: 'Lejárt' }, { status: code });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));
    render(<NotificationNotice notice={notice} dismiss={vi.fn()} />);
    fireEvent.click(patientButton());
    await screen.findByText(/Ellenőrizze az elérhetőséget/);
    expect(screen.queryByText(patientLabel)).toBeNull();
    expect(screen.getByRole('link')).toHaveAttribute('href', '/patients/patient/view');
    expect(screen.getByRole('alert')).toHaveTextContent(notice.result);
  });

  it('reuses the same retry ID after transport errors, only on explicit request', async () => {
    const api = vi.fn().mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(Response.json({ error: 'Átmeneti hiba.' }, { status: 503 }))
      .mockResolvedValueOnce(submitted());
    vi.stubGlobal('fetch', api);
    render(<NotificationNotice notice={notice} dismiss={vi.fn()} />);
    fireEvent.click(patientButton());
    await screen.findByText(/Hálózati hiba/);
    expect(api).toHaveBeenCalledTimes(1);
    fireEvent.click(patientButton());
    await screen.findByText(/Átmeneti hiba/);
    expect(api).toHaveBeenCalledTimes(2);
    fireEvent.click(patientButton());
    await screen.findByRole('status');
    expect(api.mock.calls.map(([url, init]) => [url, JSON.parse(init.body)])).toEqual(
      Array(3).fill([retryUrl, { retryId: 'p-retry' }]),
    );
  });

  it('ignores a late result after another operation replaces the notice for the same patient', async () => {
    let finish!: (response: Response) => void;
    vi.stubGlobal('fetch', () => new Promise<Response>(resolve => { finish = resolve; }));
    const view = render(<NotificationNotice notice={notice} dismiss={vi.fn()} />);
    fireEvent.click(patientButton());
    const fresh = { ...notice, notifications: { ...notifications, retryIds: { patient: 'fresh' } } };
    view.rerender(<NotificationNotice notice={fresh} dismiss={vi.fn()} />);
    await act(async () => { finish(submitted()); });
    expect(patientButton()).toBeEnabled();
    expect(screen.getByRole('alert')).toHaveTextContent('Páciens: az e-mail küldése sikertelen');
  });
});

function mockAppointments() {
  const future = '2099-01-21T09:00:00Z';
  const slot = { id: 'slot', startTime: future, status: 'booked', userEmail: 'fixture@example.test' };
  const timeSlots = [slot, { ...slot, id: 'free', startTime: '2099-01-22T09:00:00Z', status: 'available' }];
  const patients = [{ id: 'patient', nev: 'Patient', email: 'patient@example.test' }];
  const appointments = [{
    id: 'a', patientId: 'patient', patientName: 'Patient', patientEmail: patients[0].email,
    timeSlotId: 'slot', startTime: future, appointmentStatus: null, patientTaj: null,
    createdBy: 'fixture@example.test', dentistEmail: 'doctor@example.test',
  }];
  const mutations: string[] = [];
  vi.stubGlobal('confirm', vi.fn(() => true));
  vi.stubGlobal('alert', vi.fn());
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (init?.method && init.method !== 'GET') {
      mutations.push(init.method + ' ' + url);
      if (url === retryUrl) return submitted();
      return Response.json({ success: true, notifications });
    }
    return Response.json({ appointments, timeSlots, patients, pagination: { totalPages: 1 }, users: [] });
  });
  return async (expected: string) => {
    const button = await screen.findByRole('button', { name: patientLabel });
    expect(screen.getAllByRole('link', { name: /Páciens elérhetőségeinek/ })).toHaveLength(1);
    fireEvent.click(button);
    await waitFor(() => expect(screen.queryByText(patientLabel)).toBeNull());
    expect(screen.getByText(/Páciens: e-mail átadva/)).toBeVisible();
    expect(mutations).toEqual([expected, 'POST ' + retryUrl]);
    expect(alert).not.toHaveBeenCalled();
  };
}

describe('Notification propagation after committed appointment actions', () => {
  it.each([false, true])('shows one retry after desktop cancellation or mobile move (mobile=%s)', async mobile => {
    vi.spyOn(window, 'matchMedia').mockImplementation(query => ({
      matches: mobile && query === '(max-width: 767px)', media: query,
      addEventListener: vi.fn(), removeEventListener: vi.fn(),
    } as unknown as MediaQueryList));
    const verify = mockAppointments();
    const { container } = render(<TimeSlotsManager />);
    await screen.findByText('Lemondás');
    expect(!!container.querySelector('.mobile-card')).toBe(mobile);
    if (mobile) {
      fireEvent.click(screen.getByText('Időpont módosítása'));
      fireEvent.change(screen.getByLabelText('Új időpont'), { target: { value: 'free' } });
      fireEvent.click(screen.getByText('Módosítás mentése'));
    } else {
      fireEvent.click(screen.getByText('Lemondás'));
    }
    await verify((mobile ? 'PUT' : 'DELETE') + ' /api/appointments/a');
  });

  it.each([false, true])('propagates a conditional offer failure (patient scope=%s)', async scoped => {
    const verify = mockAppointments();
    render(<ConditionalAppointmentOffers patientId={scoped ? 'patient' : undefined} patientEmail="patient@example.test" />);
    if (scoped) {
      fireEvent.click(await screen.findByText('Új ajánlat küldése'));
    } else {
      const patient = await screen.findByRole('option', { name: 'Válasszon beteget...' });
      fireEvent.change(patient.parentElement!, { target: { value: 'patient' } });
    }
    const option = screen.getByRole('option', { name: 'Válasszon időpontot...' });
    fireEvent.change(option.parentElement!, { target: { value: 'free' } });
    fireEvent.click(screen.getByText(scoped ? 'Ajánlat küldése' : 'Feltételes időpont létrehozása'));
    await verify('POST /api/appointments/pending');
  });

  it.each([false, true])('propagates a cancellation dialog failure (replacement offer=%s)', async offer => {
    const verify = mockAppointments();
    render(<AppointmentBookingSection patientId="patient" standalone />);
    fireEvent.click(await screen.findByText('Lemondás'));
    const dialog = within(screen.getByRole('dialog'));
    if (offer) {
      fireEvent.click(dialog.getByText('Lemondás és új időpont ajánlása'));
      const slot = dialog.getByRole('option', { name: 'Válasszon időpontot…' });
      fireEvent.change(slot.parentElement!, { target: { value: 'free' } });
    }
    fireEvent.click(dialog.getByRole('button', { name: offer ? 'Lemondás és ajánlat küldése' : 'Lemondás' }));
    await verify(offer ? 'POST /api/appointments/a/cancel-and-offer' : 'DELETE /api/appointments/a');
  });

  it('uses the same retry on the legacy booking screen', async () => {
    const verify = mockAppointments();
    render(<AppointmentBooking />);
    fireEvent.click(await screen.findByText('Lemondás'));
    await verify('DELETE /api/appointments/a');
  });
});
