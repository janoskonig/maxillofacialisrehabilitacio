import '@testing-library/jest-dom/vitest';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { OpeningWorkspace } from '@/components/treatment-flow/OpeningWorkspace';
import type { AuthUser } from '@/lib/auth';

const admin = { id: 'manager', email: 'admin@example.test', role: 'admin' } as const;
vi.mock('@/contexts/StaffUserContext', () => ({ useStaffUser: () => admin }));
const day = '2099-01-27';
const original = { id: 'opening', providerId: 'doctor', dentistName: 'Dr. Példa', slotPurpose: 'work',
  durationMinutes: 45, startTime: day + 'T09:00:00+01:00', version: 'v 1+2' };
const button = (name: string) => screen.getByRole('button', { name });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function setup(user: AuthUser = admin, hasHistory = false, conflict = false) {
  let available = true;
  const calls: { method: string; url: string; body: Record<string, unknown> | null }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method && init.method !== 'GET') {
      calls.push({ method: init.method, url, body: init.body ? JSON.parse(String(init.body)) : null });
      if (conflict) return Response.json({ error: 'Az időablak időközben foglalt lett.' }, { status: 409 });
      if (init.method === 'DELETE' || url === '/api/appointments') {
        available = false;
        return Response.json({ success: true });
      }
      return Response.json({ timeSlot: original });
    }
    if (url.startsWith('/api/users/doctors')) return Response.json({ doctors: [{ id: 'doctor', name: 'Dr. Példa' }] });
    if (url.startsWith('/api/patients?')) return Response.json({ patients: [{ id: 'patient', nev: 'Minta Anna' }], total: 1 });
    if (url === '/api/patients/patient/episodes') return Response.json({ episodes: [
      { id: 'case', patientId: 'patient', status: 'open', caseTitle: 'Aktív epizód', assignedProviderId: 'doctor' },
      { id: 'closed', patientId: 'patient', status: 'closed', caseTitle: 'Lezárt epizód' },
      { id: 'wrong', patientId: 'other', status: 'open', caseTitle: 'Másik beteg epizódja' },
    ] });
    if (url === '/api/worklists/wip-next-appointments?slotId=opening') return Response.json({
      slot: { ...original, pool: original.slotPurpose }, items: [],
    });
    if (url.startsWith('/api/appointments/calendar?')) return Response.json({
      appointments: [], slotsByDate: { [day]: available ? [{ ...original, hasHistory }] : [] },
    });
    throw new Error('Unexpected request');
  }));
  render(<OpeningWorkspace day={day} user={user} />);
  return calls;
}

it('creates an opening for the selected clinician using the clinic time zone', async () => {
  const calls = setup();
  fireEvent.click(await screen.findByRole('button', { name: 'Új időablak' }));
  const editor = within(await screen.findByRole('dialog'));
  fireEvent.change(await editor.findByRole('combobox', { name: 'Rendelő orvos' }), { target: { value: 'doctor' } });
  fireEvent.change(editor.getByLabelText('Kezdés (Budapest)'), { target: { value: '10:15' } });
  fireEvent.change(editor.getByLabelText('Időtartam (perc)'), { target: { value: '35' } });
  expect(calls).toHaveLength(0);
  fireEvent.click(button('Időablak mentése'));
  await screen.findByText('Az időablak mentve.');
  expect(calls).toMatchObject([{ method: 'POST', url: '/api/time-slots', body: {
    userId: 'doctor', startTime: day + 'T09:15:00.000Z', durationMinutes: 35, slotPurpose: 'flexible',
  } }]);
});

it('binds changes to the displayed slot revision and requires confirmation before deleting', async () => {
  const calls = setup();
  fireEvent.click(await screen.findByRole('button', { name: 'Időablak módosítása' }));
  const editor = within(screen.getByRole('dialog'));
  fireEvent.change(editor.getByRole('combobox', { name: 'Cél' }), { target: { value: 'control' } });
  fireEvent.click(button('Időablak mentése'));
  await screen.findByText('Az időablak mentve.');
  expect(calls).toMatchObject([{ method: 'PUT', url: '/api/time-slots/opening', body: {
    durationMinutes: 45, slotPurpose: 'control', expectedVersion: original.version,
  } }]);
  fireEvent.click(await screen.findByRole('button', { name: 'Törlés' }));
  fireEvent.click(button('Mégse'));
  expect(calls).toHaveLength(1);
  fireEvent.click(button('Törlés'));
  fireEvent.click(button('Törlés megerősítése'));
  await screen.findByText('Az időablak törölve.');
  expect(calls[1]).toEqual({ method: 'DELETE', url: '/api/time-slots/opening?expectedVersion=v+1%2B2', body: null });
  await screen.findByText(/Nincs szabad idősáv/);
});

it('does not claim success or discard user edits on a contested slot', async () => {
  const calls = setup(admin, false, true);
  fireEvent.click(await screen.findByRole('button', { name: 'Időablak módosítása' }));
  fireEvent.change(within(screen.getByRole('dialog')).getByLabelText('Terem'), { target: { value: '123' } });
  fireEvent.click(button('Időablak mentése'));
  expect(await screen.findByRole('alert')).toHaveTextContent('időközben foglalt');
  expect(within(screen.getByRole('dialog')).getByLabelText('Terem')).toHaveValue('123');
  expect(screen.queryByText('Az időablak mentve.')).toBeNull();
  expect(calls).toHaveLength(1);
});

it('preserves appointment history but permits a new booking on a released opening', async () => {
  const calls = setup(admin, true);
  fireEvent.click(await screen.findByRole('button', { name: 'Időpont foglalása' }));
  expect(screen.queryByRole('button', { name: /Időablak módosítása|Törlés/ })).toBeNull();
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Minta' } });
  fireEvent.click(await screen.findByRole('button', { name: /Minta Anna/ }));
  fireEvent.click(await screen.findByRole('button', { name: /Aktív epizód/ }));
  expect(screen.queryByText(/Lezárt epizód|Másik beteg epizódja/)).toBeNull();
  fireEvent.click(button('Ellenőrzés'));
  expect(calls).toHaveLength(0);
  fireEvent.click(button('Lefoglalom'));
  await waitFor(() => expect(calls).toHaveLength(1));
  expect(calls).toMatchObject([{ method: 'POST', url: '/api/appointments', body: {
    timeSlotId: original.id, patientId: 'patient', episodeId: 'case', pool: 'work',
    expectedSlot: { startTime: original.startTime, providerId: original.providerId, durationMinutes: 45 },
  } }]);
  await screen.findByText(/Nincs szabad idősáv/);
});

it('does not offer write controls to restricted staff', async () => {
  const calls = setup({ ...admin, restrictedView: true });
  await screen.findByRole('button', { name: /Dr. Példa/ });
  expect(screen.queryByRole('button', { name: /Időablak módosítása|Törlés|Új időablak|Időpont foglalása/ })).toBeNull();
  expect(screen.queryByText('Lehetséges vizitek')).toBeNull();
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(calls).toHaveLength(0);
});
