import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { HistoricalAppointmentForm } from '@/components/HistoricalAppointmentForm';
import { CalendarEvent } from '@/components/CalendarEvent';

const clinician = '11111111-1111-4111-8111-111111111111';
const history = '/api/patients/patient/historical-appointments';
const phases = '/api/episodes/episode/work-phases';
const episode = { id: 'episode', label: 'Fogpótlás', status: 'open' };
const appointment = {
  id: 'past', day: '2026-09-10', startTime: '2026-09-10T08:30:00Z', timePrecision: 'exact', rowVersion: '21',
  episodeId: episode.id, visitId: 'visit', workPhaseId: 'phase', clinicianId: clinician, appointmentType: 'kontroll',
  status: null, documented: false,
};
const step = { id: 'phase', episodeId: episode.id, visitId: 'visit', status: 'scheduled', customLabel: 'Vázpróba',
  pool: 'work', appointmentId: appointment.id };
const plan = {
  visits: [{ id: 'visit', appointmentId: appointment.id, appointmentStart: appointment.startTime },
    { id: 'next' }, { id: 'finished' }],
  workPhases: [step,
    { ...step, id: 'merged', customLabel: 'Színválasztás', mergedIntoWorkPhaseId: step.id },
    { ...step, id: 'open', visitId: 'next', customLabel: 'Átadás', status: 'pending', appointmentId: null },
    { ...step, id: 'done', visitId: 'finished', customLabel: 'Elkészült', status: 'completed' }],
};
const button = (name: string) => screen.getByRole('button', { name });
const enter = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const save = 'Korábbi időpont mentése';

function setup(active = false, appointments: object[] = [], workPlan = plan) {
  const post = vi.fn(), link = vi.fn(), onSaved = vi.fn(), onLinked = vi.fn(), patientSubmit = vi.fn();
  const request = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === phases) return Response.json(workPlan);
    if (url === history + '/link' && init?.method === 'POST') {
      link(JSON.parse(String(init.body)));
      return Response.json({ appointmentId: 'free' });
    }
    if (url !== history) throw new Error('Váratlan kérés ' + url);
    if (init?.method !== 'POST') return Response.json({
      clinicians: [{ id: clinician, name: 'Dr. Teszt' }], episodes: active ? [episode] : [], appointments,
    });
    post(JSON.parse(String(init.body)));
    return Response.json({ appointmentId: 'past-appointment' }, { status: 201 });
  });
  vi.stubGlobal('fetch', request);
  render(<form onSubmit={patientSubmit}><HistoricalAppointmentForm patientId="patient" onSaved={onSaved} onLinked={onLinked} onCancel={vi.fn()} /></form>);
  return { request, post, link, onSaved, onLinked, patientSubmit };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-14T11:00:00Z'));
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('retrospective appointment entry', () => {
  it('only saves a day-only visit after explicit success and never submits the parent patient form', async () => {
    const { post, onSaved, patientSubmit } = setup();
    expect(await screen.findByRole('button', { name: save })).toBeDisabled();
    enter('Mikor történt?', appointment.day);
    fireEvent.submit(screen.getByRole('form', { name: 'Önálló vizit' }));
    expect(post).not.toHaveBeenCalled();
    fireEvent.click(button('Sikeres'));
    fireEvent.click(button(save));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('past-appointment', 'completed'));
    expect(patientSubmit).not.toHaveBeenCalled();
    expect(post).toHaveBeenCalledWith(expect.objectContaining({ occurredOn: appointment.day, occurredAt: null, precision: 'day',
      appointmentStatus: 'completed', clinicianId: clinician, source: 'Korabeli karton', episodeId: null }));
  });

  it('requires a substantive failure reason and rejects ambiguous and future Budapest times', async () => {
    const { post, onSaved } = setup();
    fireEvent.click(await screen.findByRole('button', { name: 'Sikertelen' }));
    enter('Miért nem sikerült?', ' négy ');
    expect(button(save)).toBeDisabled();
    enter('Miért nem sikerült?', '  Laborhiba  ');
    fireEvent.click(screen.getByRole('checkbox'));
    enter('Mikor történt?', '2026-10-25');
    enter('Tényleges kezdés', '02:30');
    expect(screen.getByRole('alert')).toHaveTextContent('óraátállítás');
    expect(button(save)).toBeDisabled();
    enter('Mikor történt?', '2026-12-14');
    enter('Tényleges kezdés', '12:01');
    expect(button(save)).toBeDisabled();
    expect(post).not.toHaveBeenCalled();
    enter('Mikor történt?', '2026-07-14');
    enter('Tényleges kezdés', '00:15');
    fireEvent.click(button(save));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('past-appointment', 'unsuccessful'));
    expect(post).toHaveBeenCalledWith(expect.objectContaining({ appointmentStatus: 'unsuccessful', reason: 'Laborhiba',
      occurredAt: '2026-07-13T22:15:00.000Z', occurredOn: '2026-07-14', precision: 'exact' }));
  });

  it('reads the active plan without reconciliation, then documents a booked primary and its merged work', async () => {
    const { request, onSaved, post, patientSubmit } = setup(true, [appointment]);
    await screen.findByRole('option', { name: /Vázpróba.*Színválasztás/ });
    expect(request).toHaveBeenCalledWith(phases, expect.objectContaining({ headers: { 'X-Plan-Read-Only': '1' } }));
    expect(screen.queryByRole('option', { name: /Elkészült/ })).toBeNull();
    enter('Kezelési lépés', step.id);
    expect(screen.getByRole('dialog')).toHaveTextContent('10:30');
    fireEvent.click(button('Sikeres'));
    expect(button('Eredmény mentése')).toBeDisabled();
    enter('Mi történt az alkalmon?', 'Próba rendben.');
    fireEvent.click(button('Eredmény mentése'));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('past-appointment', 'completed'));
    expect(patientSubmit).not.toHaveBeenCalled();
    expect(post).toHaveBeenCalledWith(expect.objectContaining({ visitId: 'visit', workPhaseId: 'phase', episodeId: episode.id,
      existingAppointmentId: 'past', expectedVersion: '21', appointmentStatus: 'completed', notes: 'Próba rendben.' }));
  });

  it('records a failed trial against an open phase without borrowing a different appointment', async () => {
    const { onSaved, post } = setup(true, [appointment]);
    await screen.findByRole('option', { name: /Átadás/ });
    enter('Kezelési lépés', 'open');
    expect(screen.queryByLabelText('Időpont')).toBeNull();
    enter('Ellátás napja', '2026-09-12');
    fireEvent.click(button('Sikertelen'));
    expect(button('Eredmény mentése')).toBeDisabled();
    enter('Miért nem sikerült?', 'Anyaghiba');
    fireEvent.click(button('Eredmény mentése'));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('past-appointment', 'unsuccessful'));
    expect(post).toHaveBeenCalledWith(expect.objectContaining({ visitId: 'next', workPhaseId: 'open', episodeId: episode.id,
      existingAppointmentId: null, appointmentStatus: 'unsuccessful', reason: 'Anyaghiba' }));
  });

  it('excludes linked and documented appointments from independent visits and preserves the actual time and version', async () => {
    const free = { ...appointment, visitId: null, workPhaseId: null, id: 'free' };
    const { post, onSaved } = setup(true, [appointment, free, { ...free, id: 'other', episodeId: 'other' },
      { ...free, id: 'phase', workPhaseId: 'phase' }, { ...free, id: 'visit', visitId: 'visit' },
      { ...free, id: 'closed', status: 'completed' }, { ...free, id: 'documented', documented: true }]);
    await screen.findByRole('option', { name: /Átadás/ });
    enter('Kezelési lépés', 'general');
    enter('Mikor történt?', appointment.day);
    const picker = screen.getByLabelText('Már meglévő időponthoz kapcsolás');
    expect(within(picker).getAllByRole('option')).toHaveLength(2);
    fireEvent.change(picker, { target: { value: free.id } });
    expect(screen.getByLabelText('Ellátó orvos')).toBeDisabled();
    fireEvent.click(button('Sikeres'));
    fireEvent.click(button(save));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(post.mock.calls[0][0]).toMatchObject({ existingAppointmentId: free.id, expectedVersion: free.rowVersion,
      episodeId: episode.id, occurredAt: free.startTime, precision: 'exact', appointmentType: 'kontroll' });
    expect(post.mock.calls[0][0]).not.toHaveProperty('workPhaseId');
  });

  it.each(['completed', 'unsuccessful', null])('links a past appointment with outcome %s without writing another result', async status => {
    const free = { ...appointment, id: 'free', visitId: null, workPhaseId: null, unassigned: true, linkVersion: '21:32', status, documented: status !== null };
    const { request, link, post, onLinked, onSaved, patientSubmit } = setup(true, [
      free, appointment, { ...free, id: 'other', episodeId: 'other' }, { ...free, id: 'legacy', unassigned: false },
    ]);
    fireEvent.click(await screen.findByRole('button', { name: 'Meglévő időpont hozzárendelése (1)' }));
    expect(button('Hozzárendelés')).toBeDisabled();
    expect(screen.getByRole('option', { name: /2\. Átadás/ })).toHaveValue('next');
    expect(screen.queryByRole('option', { name: /Vázpróba|Elkészült/ })).toBeNull();
    enter('Kezelési lépés', 'next');
    fireEvent.click(button('Hozzárendelés'));
    await waitFor(() => expect(onLinked).toHaveBeenCalledWith(free.id, status ?? undefined));
    expect(request).toHaveBeenCalledWith(history + '/link', expect.objectContaining({ method: 'POST', credentials: 'include' }));
    expect(link).toHaveBeenCalledExactlyOnceWith({ episodeId: episode.id, visitId: 'next', workPhaseId: 'open',
      existingAppointmentId: free.id, expectedVersion: free.linkVersion });
    expect(post).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
    expect(patientSubmit).not.toHaveBeenCalled();
  });

  it('offers only a failed attempt when the only remaining step is already booked for the future', async () => {
    const free = { ...appointment, visitId: null, workPhaseId: null, unassigned: true, linkVersion: '21:32' };
    const future = { ...plan, visits: [{ id: 'visit', appointmentId: appointment.id, appointmentStart: '2027-01-03T10:00:00Z' }] };
    setup(true, [free, { ...free, id: 'success', status: 'completed' }, { ...free, id: 'failure', status: 'unsuccessful' }], future);
    fireEvent.click(await screen.findByRole('button', { name: 'Meglévő időpont hozzárendelése (1)' }));
    const list = screen.getByRole('group', { name: 'Kezelési lépés nélküli időpontok' });
    expect(within(list).getByRole('button')).toHaveTextContent('Sikertelen');
    enter('Kezelési lépés', 'visit');
    expect(screen.getByText(/későbbi foglalás változatlan/)).toBeVisible();
  });

  it('shows unknown time explicitly on the calendar instead of displaying the technical storage time', () => {
    render(<CalendarEvent appointment={{ id: 'a', startTime: '2026-09-09T22:00:00Z', timePrecision: 'day', patientName: 'Teszt Elek',
      patientTaj: null, dentistEmail: 'doctor@example.test', appointmentStatus: 'completed' }} />);
    expect(screen.getByText('Pontos idő nem ismert')).toBeInTheDocument();
    expect(screen.queryByText('00:00')).not.toBeInTheDocument();
  });
});
