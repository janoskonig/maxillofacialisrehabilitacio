import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { TimeSlotsManager } from '@/components/TimeSlotsManager';
import { indexSlotAppointments, useTimeSlots, type TimeSlot } from '@/hooks/useTimeSlots';
import { APPOINTMENT_TYPE_OPTIONS } from '@/lib/appointment-constants';

vi.mock('@/lib/auth', () => ({ getCurrentUser: async () => ({ role: 'admin' }) }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const future = '2099-01-21T09:00:00Z';
const past = '2020-04-03T08:00:00Z';
function slot(id: string, startTime = future, status: TimeSlot['status'] = 'available'): TimeSlot {
  return { id, startTime, status, createdAt: past, updatedAt: past, userEmail: id + '@example.test' };
}
function visit(timeSlotId: string, appointmentStatus: string | null = null) {
  return { id: 'a-' + timeSlotId, timeSlotId, patientName: 'Patient ' + timeSlotId, patientTaj: null,
    appointmentStatus, createdBy: 'fixture@example.test' };
}
function mockRows(timeSlots: TimeSlot[], appointments: ReturnType<typeof visit>[]) {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () =>
    ({ timeSlots, appointments, pagination: { totalPages: 1 }, users: [] }) })));
}

describe('Slot management', () => {
  it('keeps cancelled or rejected patients off free and rebooked slots in either order', () => {
    const current = visit('booked');
    const old = { ...visit('booked', 'cancelled_by_doctor'), id: 'old' };
    const slots = [slot('free'), slot('booked', future, 'booked')];
    for (const visits of [[old, current], [current, old]]) {
      const bySlot = indexSlotAppointments(slots, [...visits, visit('free'), { ...visit('booked'), id: 'rejected', approvalStatus: 'rejected' }]);
      expect(bySlot.free).toBeUndefined();
      expect(bySlot.booked.id).toBe(current.id);
    }
  });

  it('pages history separately and keeps the complete future slice in place', async () => {
    mockRows([...Array.from({ length: 60 }, (_, i) => slot('p' + i, past)),
      ...Array.from({ length: 8 }, (_, i) => slot('f' + i))], []);
    const { result } = renderHook(useTimeSlots);
    await waitFor(() => expect(result.current.loading).toBe(false));
    act(() => result.current.setPastPage(2));
    expect(result.current.futureSlots).toHaveLength(8);
    expect(result.current.pastSlots).toHaveLength(10);
    expect(result.current.futurePage).toBe(1);
    act(() => result.current.setFilterDentistName('p1@example.test'));
    expect(result.current.pastPage).toBe(1);
    expect(result.current.pastSlots).toHaveLength(1);
  });

  it('distinguishes simultaneous replacements independently of the booked/type filter, excludes held and elapsed slots', async () => {
    const slots: TimeSlot[] = [
      slot('old', future, 'booked'),
      { ...slot('a'), dentistName: 'Doctor A', teremszam: '107', durationMinutes: 45 },
      { ...slot('b'), dentistName: 'Doctor B', teremszam: '110', durationMinutes: 60 },
      slot('elapsed', new Date(Date.now() - 3_600_000).toISOString()),
      { ...slot('held'), state: 'held' },
    ];
    const visits = [{ ...visit('old'), appointmentType: 'egyeb', durationMinutes: 45 }];
    mockRows(slots, visits);
    render(<TimeSlotsManager />);
    await screen.findByTitle('Időpont módosítása');
    const filter = screen.getByRole('option', { name: 'Összes típus' }).parentElement!;
    for (const { label } of APPOINTMENT_TYPE_OPTIONS) {
      expect(within(filter).getByRole('option', { name: label })).toBeVisible();
    }
    fireEvent.change(filter, { target: { value: 'egyeb' } });
    fireEvent.click(screen.getByTitle('Időpont módosítása'));
    const picker = screen.getByLabelText('Új időpont');
    const options = within(picker).getAllByRole('option');
    expect(options).toHaveLength(3);
    expect(options[1]).toHaveTextContent(/Doctor A.*107.*45 perc/);
    expect(options[2]).toHaveTextContent(/Doctor B.*110.*60 perc/);
    fireEvent.change(picker, { target: { value: 'b' } });
    expect(screen.getByText('A kezelőorvos is változik.')).toBeInTheDocument();
  });

  it('displays historical outcomes without cancellation or move controls', async () => {
    mockRows([slot('history', past, 'booked')], [visit('history', 'completed')]);
    render(<TimeSlotsManager />);
    await screen.findByText('Sikeresen teljesült');
    expect(screen.queryByTitle('Időpont lemondása')).toBeNull();
    expect(screen.queryByTitle('Időpont módosítása')).toBeNull();
  });
});
