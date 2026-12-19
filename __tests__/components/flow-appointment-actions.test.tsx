import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { AuthUser } from '@/lib/auth';
import type { PatientEpisode } from '@/lib/types';
import { FlowAppointments } from '@/components/treatment-flow/FlowAppointments';
import { FlowAppointmentDialog, type FlowAppointment } from '@/components/treatment-flow/FlowAppointmentDialog';

let user: AuthUser;
vi.mock('@/contexts/StaffUserContext', () => ({ useStaffUser: () => user }));
const ep: PatientEpisode = { id: 'episode', patientId: 'patient', reason: null, chiefComplaint: null, status: 'open',
  caseTitle: 'Felső kezelés', openedAt: '2026-02-01', assignedProviderId: 'doctor' };
const props = { patientId: ep.patientId, episodeId: ep.id, patientName: 'Teszt', episodes: [ep], canPlan: true };
const future: FlowAppointment = { patientId: ep.patientId, episodeId: ep.id, id: 'next', timeSlotId: 'original',
  rowVersion: '91', dentistEmail: 'provider@example.test', startTime: '2027-01-21T09:00:00Z', stepLabel: 'Vázpróba', pool: 'work', status: 'booked' };
const slot = { id: 'new', startTime: '2027-01-25T10:00:00Z', dentistUserId: 'doctor', dentistName: 'Dr. Példa', durationMinutes: 15 };
const expectedSlot = { startTime: slot.startTime, providerId: slot.dentistUserId, durationMinutes: slot.durationMinutes };
const changes: { path: string; method: string; body: unknown; version: string | null }[] = [];
const changed = vi.fn();

beforeEach(() => {
  user = { role: 'admin', email: 'admin@example.test' };
  vi.setSystemTime(new Date('2027-01-15T12:00:00Z'));
  window.addEventListener('treatment-flow:changed', changed);
});
afterEach(() => {
  window.removeEventListener('treatment-flow:changed', changed);
  changes.length = 0;
  changed.mockClear();
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function api(rows: FlowAppointment[] = [future], write?: () => Response | Promise<Response>) {
  const request = vi.fn(async (path: string, init?: RequestInit) => {
    if (init?.method && init.method !== 'GET') {
      changes.push({ path, method: init.method, version: new Headers(init.headers).get('if-match'),
        body: init.body ? JSON.parse(String(init.body)) : undefined });
      return write ? write() : Response.json({ success: true });
    }
    if (path.startsWith('/api/appointments?')) return Response.json({ appointments: rows });
    if (path.startsWith('/api/worklists/slots-for-booking?')) return Response.json({ slots: [slot] });
    throw new Error('Unexpected request');
  });
  vi.stubGlobal('fetch', request);
  return request;
}
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
async function choose() {
  await screen.findByRole('option', { name: /Dr. Példa/ });
  fireEvent.change(screen.getByRole('combobox', { name: 'Szabad időpont' }), { target: { value: slot.id } });
  click('Ellenőrzés');
  expect(screen.getByRole('dialog')).toHaveTextContent('15 perc');
  expect(changes).toHaveLength(0);
}

describe('Flow appointment management', () => {
  it('uses the exact episode, clinician and live slot, submits once after confirmation and refreshes the history', async () => {
    const req = api([]);
    const submit = vi.fn();
    render(<form onSubmit={submit}><FlowAppointments {...props} /></form>);
    fireEvent.click(await screen.findByRole('button', { name: 'Időpont foglalása' }));
    await choose();
    expect(req.mock.calls[1][0]).toContain('providerId=doctor');
    expect(screen.getByRole('dialog')).toHaveTextContent('Felső kezelés');
    click('Lefoglalom');
    await screen.findByText('Időpont lefoglalva.');
    expect(changes).toEqual([{ method: 'POST', path: '/api/appointments', version: null,
      body: { expectedSlot, timeSlotId: slot.id, createdVia: 'worklist', patientId: 'patient',
        episodeId: ep.id, pool: 'work', appointmentType: 'munkafazis' } }]);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(changed.mock.calls[0][0].detail).toEqual({ patientId: 'patient', episodeId: 'episode' });
    expect(req.mock.calls.filter(([url]) => url.startsWith('/api/appointments?'))).toHaveLength(2);
    expect(submit).not.toHaveBeenCalled();
  });

  it('books a recall on control capacity for the selected episode and task only', async () => {
    const req = api([]);
    const saved = vi.fn();
    const dialog = (episode?: PatientEpisode) => <FlowAppointmentDialog {...props} episode={episode}
      action={{ kind: 'book' }} recallTaskId="recall-1" onSaved={saved} onClose={vi.fn()} />;
    const view = render(dialog());
    expect(screen.queryByRole('button', { name: 'Ellenőrzés' })).toBeNull();
    view.rerender(dialog(ep));
    expect(screen.queryByLabelText('Idősávtípus')).toBeNull();
    expect(screen.getByLabelText('Időpont típusa')).toHaveValue('recall');
    expect(screen.getByLabelText('Időpont típusa')).toBeDisabled();
    await choose();
    expect(req.mock.calls.at(-1)?.[0]).toContain('pool=control');
    click('Lefoglalom');
    await waitFor(() => expect(saved).toHaveBeenCalledOnce());
    expect(changes).toEqual([{ method: 'POST', path: '/api/appointments', version: null,
      body: { expectedSlot, timeSlotId: slot.id, createdVia: 'worklist', patientId: 'patient',
        episodeId: ep.id, pool: 'control', appointmentType: 'recall', recallTaskId: 'recall-1' } }]);
  });

  it('accepts flexible capacity but never a fixed work-only slot for a recall', async () => {
    api([]);
    const dialog = (purpose:string) => <FlowAppointmentDialog {...props} episode={ep}
      action={{ kind:'book' }} recallTaskId="recall-1" initialSlot={{...slot,id:purpose,slotPurpose:purpose}}
      onSaved={vi.fn()} onClose={vi.fn()} />;
    const view=render(dialog('work'));
    expect(screen.getByText('Visszarendeléshez kontrollidőpontot válasszon.')).toBeTruthy();
    expect(screen.getByRole('button',{name:'Ellenőrzés'})).toBeDisabled();
    view.rerender(dialog('flexible'));
    click('Ellenőrzés');
    click('Lefoglalom');
    await waitFor(()=>expect(changes).toHaveLength(1));
    expect(changes[0].body).toMatchObject({timeSlotId:'flexible', pool:'control',appointmentType:'recall',recallTaskId:'recall-1'});
  });

  it('books a consultation for a patient with no episode', async () => {
    api([]);
    render(<FlowAppointments {...props} episodes={[]} episodeId={null} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Időpont foglalása' }));
    expect(screen.getByRole('combobox', { name: 'Idősávtípus' })).toHaveValue('consult');
    await choose();
    click('Lefoglalom');
    await screen.findByText('Időpont lefoglalva.');
    expect(changes[0].body).toMatchObject({ pool: 'consult', episodeId: null, appointmentType: 'elso_konzultacio' });
  });

  it('preselects the calendar slot without looking up other slots and guards the active record', async () => {
    const req = api([]);
    const saved = vi.fn();
    const dialog = (episode: PatientEpisode) => <FlowAppointmentDialog {...props} episode={episode} initialSlot={slot}
      action={{ kind: 'book' }} onSaved={saved} onClose={vi.fn()} />;
    const view = render(dialog({ ...ep, patientId: 'wrong' }));
    expect(screen.queryByRole('button', { name: 'Ellenőrzés' })).toBeNull();
    view.rerender(dialog(ep));
    click('Ellenőrzés');
    click('Lefoglalom');
    await waitFor(() => expect(saved).toHaveBeenCalledOnce());
    expect(req).toHaveBeenCalledOnce();
    expect(changes[0].body).toMatchObject({ timeSlotId: slot.id, expectedSlot });
  });

  it('moves a booking with its row version, preserving any notification warning', async () => {
    api([future], () => Response.json({ notifications: { patient: 'failed' } }));
    render(<FlowAppointments {...props} statusAppointmentId={future.id} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Időpont módosítása' }));
    await choose();
    click('Áthelyezés megerősítése');
    expect(await screen.findByRole('alert')).toHaveTextContent('az e-mail küldése sikertelen');
    expect(changes).toEqual([{ path: '/api/appointments/next', method: 'PUT', version: '"91"', body: { timeSlotId: slot.id, expectedSlot } }]);
  });

  it('can change only the appointment type without releasing the slot or replaying a status', async () => {
    api([future]);
    render(<FlowAppointments {...props} statusAppointmentId={future.id} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Időpont módosítása' }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Időpont típusa' }), { target: { value: 'kontroll' } });
    click('Ellenőrzés');
    expect(screen.getByRole('dialog')).toHaveTextContent('Az időpont változatlan marad.');
    expect(changes).toHaveLength(0);
    click('Típus módosítása');
    await screen.findByText('Az időpont típusa módosítva.');
    expect(changes).toEqual([{ path: '/api/appointments/next/status', method: 'PATCH', version: null,
      body: { appointmentType: 'kontroll', expectedVersion: '91' } }]);
  });

  it('does not resubmit a booking after losing the server response', async () => {
    api([], () => { throw new Error('offline'); });
    render(<FlowAppointments {...props} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Időpont foglalása' }));
    await choose();
    click('Lefoglalom');
    expect(await screen.findByRole('alert')).toHaveTextContent('A mentés eredménye nem ismert.');
    expect(screen.getByRole('button', { name: 'Lefoglalom' })).toBeDisabled();
    expect(changes).toHaveLength(1);
    expect(changed).not.toHaveBeenCalled();
  });

  it.each([false, true])('uses the dedicated attempt endpoint for unsuccessful visits (undo %s)', async undo => {
    api([{ ...future, startTime: '2027-01-11T09:00:00Z', workPhaseId: 'phase',
      appointmentStatus: undo ? 'unsuccessful' : 'completed' }]);
    render(<FlowAppointments {...props} statusAppointmentId={future.id} />);
    fireEvent.click(await screen.findByRole('button', { name: undo ? 'Sikertelen jelölés visszavonása' : 'Sikertelen próba' }));
    expect(screen.getByRole('button', { name: 'Mentés' })).toBeDisabled();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: ' Teszt indok ' } });
    click('Mentés');
    await waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
    expect(changes).toEqual([{ path: '/api/appointments/next/attempt-outcome', method: 'PATCH', version: null,
      body: { action: undo ? 'revert' : 'mark_unsuccessful', reason: 'Teszt indok', expectedVersion: '91' } }]);
  });

  it('deletes only the confirmed booking, through the official cancellation lifecycle', async () => {
    api();
    render(<FlowAppointments {...props} />);
    fireEvent.click(await screen.findByRole('button', { name: /Vázpróba/ }));
    click('Időpont törlése');
    click('Mégse');
    expect(changes).toHaveLength(0);
    click('Időpont törlése');
    click('Foglalás törlése');
    await screen.findByText(/Időpont törölve/);
    expect(changes).toEqual([{ path: '/api/appointments/next', method: 'DELETE', version: '"91"', body: undefined }]);
  });

  it('shows a stale-row error and keeps the current appointment when the API rejects deletion', async () => {
    api([future], () => Response.json({ error: 'A foglalás megváltozott.' }, { status: 409 }));
    render(<FlowAppointments {...props} statusAppointmentId={future.id} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Időpont törlése' }));
    click('Foglalás törlése');
    expect(await screen.findByRole('alert')).toHaveTextContent('A foglalás megváltozott.');
    expect(changed).not.toHaveBeenCalled();
    click('Mégse');
    expect(screen.getByRole('button', { name: /Vázpróba/ })).toBeVisible();
  });

  it('saves a visit outcome with a required note and a versioned PATCH', async () => {
    api([{ ...future, startTime: '2027-01-11T09:00:00Z' }]);
    render(<FlowAppointments {...props} statusAppointmentId={future.id} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Státusz és megjegyzés' }));
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.change(dialog.getByRole('combobox', { name: 'Státusz' }), { target: { value: 'completed' } });
    expect(dialog.getByRole('button', { name: 'Mentés' })).toBeDisabled();
    fireEvent.change(dialog.getByRole('textbox'), { target: { value: 'Elkészült.' } });
    click('Mentés');
    await screen.findByText('A vizit adatai mentve.');
    expect(changes).toEqual([{ path: '/api/appointments/next/status', method: 'PATCH', version: null,
      body: { appointmentStatus: 'completed', completionNotes: 'Elkészült.', expectedVersion: '91' } }]);
  });

  it.each(['pending', 'restricted', 'technikus', 'other doctor', 'closed', 'deceased', 'recorded'])('protects %s bookings', async scenario => {
    if (scenario === 'restricted') user.restrictedView = true;
    if (scenario === 'technikus') user.role = 'technikus';
    if (scenario === 'other doctor') user.role = 'fogpótlástanász';
    api([{ ...future, patientDeceased: scenario === 'deceased', recordedAt: scenario === 'recorded' ? '2027-01-10' : null,
      approvalStatus: scenario === 'pending' ? 'pending' : null }]);
    render(<FlowAppointments {...props} episodes={scenario === 'closed' ? [{ ...ep, status: 'closed' }] : [ep]} />);
    fireEvent.click(await screen.findByRole('button', { name: /Vázpróba/ }));
    expect(screen.queryByRole('button', { name: 'Időpont módosítása' })).toBeNull();
    expect(!!screen.queryByRole('button', { name: 'Időpont törlése' })).toBe(scenario === 'pending');
    expect(changes).toHaveLength(0);
  });
});
