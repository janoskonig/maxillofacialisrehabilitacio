import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const showToast = vi.fn();
vi.mock('@/contexts/ToastContext', () => ({ useToast: () => ({ showToast }) }));
const router = { push: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router }));
import { AppointmentOfferActions } from '@/components/patient-portal/AppointmentOfferActions';
import { PatientAppointmentsList } from '@/components/patient-portal/PatientAppointmentsList';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); });
const props = {
  appointmentId: 'appointment', offerId: 'first', startTime: '2099-12-17T09:30:00Z',
  channel: 'chat' as const, onRefresh: vi.fn(),
};

describe('Appointment offer actions', () => {
  it('confirms the exact date, resets on offer change and refreshes on conflicts', async () => {
    const send = vi.fn().mockResolvedValue({ status: 409, ok: false, json: async () => ({ error: 'Lejárt' }) });
    vi.stubGlobal('fetch', send);
    const { rerender } = render(<AppointmentOfferActions {...props} />);
    fireEvent.click(screen.getByText('Elfogadom'));
    expect(screen.getByText(/10:30/)).toBeTruthy();
    fireEvent.click(screen.getByText('Mégse'));
    fireEvent.click(screen.getByText('Elutasítom'));
    rerender(<AppointmentOfferActions {...props} offerId="second" />);
    expect(screen.queryByText('Igen, elutasítom')).toBeNull();
    expect(send).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Elfogadom'));
    fireEvent.click(screen.getByText('Igen, elfogadom'));
    await waitFor(() => expect(props.onRefresh).toHaveBeenCalledOnce());
    expect(send).toHaveBeenCalledWith('/api/patient-portal/appointments/appointment/approve',
      expect.objectContaining({ body: JSON.stringify({ offerId: 'second', channel: 'chat' }) }));
    expect(screen.queryByText('Elfogadom')).toBeNull();
  });

  it('offers only decisions for pending appointments, then syncs a remote decision when returning', async () => {
    const current = { ...props, id: props.appointmentId, approvalStatus: 'pending', appointmentStatus: null };
    let appointments = [current];
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ appointments }) })));
    render(<PatientAppointmentsList />);
    expect(await screen.findByText('Elutasítom')).toBeTruthy();
    expect(screen.queryByText('Lemondás')).toBeNull();
    appointments = [{ ...current, approvalStatus: 'approved' }];
    fireEvent.focus(window);
    expect(await screen.findByText('Elfogadva')).toBeTruthy();
    expect(screen.queryByText('Elutasítom')).toBeNull();
  });
});
