import '@testing-library/jest-dom/vitest';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { SchedulingQueue } from '@/components/aftercare/SchedulingQueue';
import { appointmentDate } from '@/components/aftercare/Fields';
import type { CareAppointment, SchedulingRequest } from '@/lib/aftercare/model';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const request: SchedulingRequest = {
  id: 'one', patientId: 'patient', patientName: 'Példa', episodeId: 'treatment',
  requestedOn: '2026-03-10', dueOn: '2026-06-10', intervalDays: null, nextAction: 'routine_review',
  source: 'delivery_review', prosthesisIds: ['upper'], prosthesisLabels: 'Felső',
  appointmentId: null, appointmentStart: null, appointmentStatus: null,
  slotSecured: false, delayReason: 'none', version: 1, completed: false,
};
const visit: CareAppointment = {
  id: 'eligible', episodeId: 'treatment', appointmentStatus: null, clinician: 'Dr. Minta',
  occurredOn: '2026-06-10', startTime: '2026-06-10T09:00:00Z',
};

function setup(requests = [request]) {
  const appointments = [visit,
    { ...visit, id: 'cancelled', appointmentStatus: 'cancelled_by_doctor' },
    { ...visit, id: 'early', occurredOn: '2026-06-09', startTime: '2026-06-09T09:00:00Z' },
  ];
  const fetcher = vi.fn(async (url: string, _init?: RequestInit) => {
    if (url === '/api/aftercare/queue') return Response.json({ requests });
    if (url === '/api/patients/patient/aftercare') return Response.json({ appointments });
    if (url === '/api/aftercare/queue/one' && _init?.method === 'PATCH') return Response.json({ ok: true });
    throw new Error('Unexpected request: ' + url);
  });
  vi.stubGlobal('fetch', fetcher);
  render(<SchedulingQueue />);
  return fetcher;
}

it('keeps drafts for grouped follow-ups through filtering and links each treatment without booking', async () => {
  const fetcher = setup([request, { ...request, id: 'two', episodeId: 'other', prosthesisIds: ['lower'], prosthesisLabels: 'Alsó' }]);
  const view = await screen.findByRole('button', { name: 'Időpont' });
  expect(screen.getByText('Visszarendelések kezelése')).toBeVisible();
  expect(screen.queryByLabelText('Időpont a beteghez')).toBeNull();
  fireEvent.click(view);
  expect(screen.getByText(/A kapcsolat megszüntetésekor/)).toBeVisible();
  expect(screen.getByRole('link', { name: 'Példa' })).toHaveAttribute('href', '/patients/patient/stages?episodeId=treatment&view=aftercare#gondozas');
  expect(screen.getByRole('link', { name: 'Naptár' })).toHaveAttribute('href', '/calendar');
  expect(screen.getAllByRole('link', { name: /Treatment Flow/ }).map(link => link.getAttribute('href'))).toEqual([
    '/patients/patient/planner?episodeId=treatment&appointments=1', '/patients/patient/planner?episodeId=other&appointments=1',
  ]);
  await screen.findByRole('option', { name: /Dr. Minta/ });
  const select = screen.getByLabelText('Időpont a beteghez') as HTMLSelectElement;
  expect(Array.from(select.options, o => o.value)).toEqual(['', 'eligible']);
  fireEvent.change(select, { target: { value: 'eligible' } });
  fireEvent.change(screen.getByLabelText('Késés oka'), { target: { value: 'laboratory' } });
  const preview = screen.getByRole('status');
  expect(preview).toHaveTextContent(appointmentDate(visit.startTime));
  expect(preview).toHaveTextContent('Laboratórium');
  expect(screen.getByText(/1 időpontra vár/)).toBeVisible();
  expect(screen.getByRole('button', { name: 'Mentés' })).toBeEnabled();
  fireEvent.change(screen.getByLabelText('Mutasd'), { target: { value: 'secured' } });
  expect(screen.getByText('Nincs ilyen visszarendelés.')).toBeVisible();
  fireEvent.change(screen.getByLabelText('Mutasd'), { target: { value: 'all' } });
  await screen.findByRole('option', { name: /Dr. Minta/ });
  expect(screen.getByLabelText('Időpont a beteghez')).toHaveValue('eligible');
  expect(screen.getByLabelText('Késés oka')).toHaveValue('laboratory');
  fireEvent.click(screen.getByRole('button', { name: 'Visszaállítás' }));
  expect(screen.getByLabelText('Időpont a beteghez')).toHaveValue('');
  expect(screen.getByLabelText('Késés oka')).toHaveValue('none');
  expect(screen.queryByRole('status')).toBeNull();
  expect(fetcher.mock.calls.every(([, init]) => (init?.method ?? 'GET') === 'GET')).toBe(true);
});

it('previews unlinking locally and restores the recorded booking when the queue refreshes', async () => {
  const fetcher = setup([{ ...request, slotSecured: true, appointmentId: visit.id, appointmentStart: visit.startTime }]);
  fireEvent.change(screen.getByLabelText('Mutasd'), { target: { value: 'secured' } });
  fireEvent.click(await screen.findByRole('button', { name: 'Időpont' }));
  await screen.findByRole('option', { name: /Dr. Minta/ });
  fireEvent.change(screen.getByLabelText('Időpont a beteghez'), { target: { value: '' } });
  expect(screen.getByRole('status')).toHaveTextContent('Nincs kapcsolt időpont');
  expect(screen.getByText(appointmentDate(visit.startTime))).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Frissítés' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Időpont' }));
  await screen.findByRole('option', { name: /Dr. Minta/ });
  expect(screen.queryByRole('status')).toBeNull();
  expect(screen.getByLabelText('Időpont a beteghez')).toHaveValue('eligible');
  expect(fetcher.mock.calls.every(([, init]) => (init?.method ?? 'GET') === 'GET')).toBe(true);
});

it('saves a follow-up against the selected appointment and request version', async () => {
  const fetcher = setup();
  fireEvent.click(await screen.findByRole('button', { name: 'Időpont' }));
  await screen.findByRole('option', { name: /Dr. Minta/ });
  fireEvent.change(screen.getByLabelText('Időpont a beteghez'), { target: { value: 'eligible' } });
  fireEvent.click(screen.getByRole('button', { name: 'Mentés' }));
  await screen.findByRole('button', { name: 'Időpont' });
  const updates = fetcher.mock.calls.filter(([, init]) => init?.method === 'PATCH');
  expect(updates).toHaveLength(1);
  expect(JSON.parse(String(updates[0][1]?.body))).toEqual({ appointmentId: 'eligible', delayReason: 'none', expectedVersion: 1 });
});
