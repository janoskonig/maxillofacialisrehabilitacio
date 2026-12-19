import '@testing-library/jest-dom/vitest';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { CareSchedule } from '@/components/patient-chart/CareSchedule';
import type { WorklistItemBackend } from '@/lib/worklist-types';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const props = { patientId: 'patient', deceased: false, episodeTitles: { ep: 'Felső fogpótlás', lower: 'Alsó fogpótlás' } };
const phase = (data: Partial<WorklistItemBackend> = {}): WorklistItemBackend => ({
  patientId: 'patient', episodeId: 'ep', nextStep: 'Lenyomat', stepStatus: 'pending', currentStage: 'STAGE_2',
  windowStart: '2099-01-03T08:00:00Z', windowEnd: '2099-01-10T08:00:00Z',
  priorityScore: 0, noShowRisk: 0, pool: 'work', durationMinutes: 45, overdueByDays: 0, ...data,
});
const appointment = {
  patientId: 'patient', id: 'booked', episodeId: 'ep', startTime: '2099-01-08T07:00:00Z', durationMinutes: 20,
  appointmentType: 'munkafazis', dentistName: 'Dr. Példa', cim: 'Minta utca 5.', teremszam: '16',
};
const visits = () => within(screen.getByRole('region', { name: 'Időpontok és vizitek' }));
const plan = () => within(screen.getByRole('region', { name: 'Kezelési terv' }));

it('shows upcoming, last missed and last attended visits including full notes and location without expanding anything', async () => {
  const request = vi.fn(async (url: string, _init: RequestInit) => Response.json({
    appointments: url.includes('page=1') ? [
      { ...appointment, id: 'wrong', patientId: 'other', typeLabel: 'Másik beteg titka' },
      { ...appointment, id: 'missed', startTime: '2021-08-03T07:00:00Z', appointmentStatus: 'no_show' },
      { ...appointment, id: 'past', startTime: '2021-07-14T10:00:00Z', appointmentStatus: 'completed', occurredOn: '2021-07-14',
        timePrecision: 'day', completionNotes: 'A teljes feljegyzés\nmásodik sora is megjelenik.' },
    ] : [
      { ...appointment, id: 'rejected', typeLabel: 'Elutasított ajánlat', approvalStatus: 'rejected' },
      { ...appointment, id: 'other', episodeId: null, startTime: '2099-02-01T11:00:00Z', appointmentType: 'kontroll' },
      { ...appointment, approvalStatus: 'pending' },
    ],
    pagination: { totalPages: 2 },
  }));
  vi.stubGlobal('fetch', request);
  render(<CareSchedule {...props} items={[phase({ bookedAppointmentId: 'booked' })]} />);
  const next = (await visits().findByText('Következő időpont')).closest('article')!;
  expect(next).toHaveTextContent('08:00 · 20 perc');
  expect(next).toHaveTextContent('Válaszra vár');
  expect(next).toHaveTextContent('Lenyomat · Munkafázis');
  expect(next).toHaveTextContent('Dr. Példa');
  expect(next).toHaveTextContent('Minta utca 5. · 16. terem');
  expect(visits().getByRole('link', { name: 'Időpont kezelése' })).toHaveAttribute('href', '/patients/patient/planner?episodeId=ep&appointments=1&statusAppointmentId=booked');
  expect(visits().getByText('Kezeléstől független időpont')).toBeVisible();
  expect(visits().getByText('Nem jelent meg')).toBeVisible();
  expect(visits().getByText('2021-07-14 · pontos idő nem ismert')).toBeVisible();
  expect(visits().getByText('A teljes feljegyzés második sora is megjelenik.')).toBeVisible();
  expect(visits().queryByText(/Másik beteg titka|Elutasított ajánlat/)).toBeNull();
  expect(document.querySelector('summary')).toBeNull();
  expect(request).toHaveBeenCalledTimes(2);
  expect(request.mock.calls[0][0]).toMatch(/^\/api\/appointments\?patientId=patient&/);
  expect(request.mock.calls[0][1]).toMatchObject({ credentials: 'include', cache: 'no-store' });
});

it('keeps the full phase order, merged sites, progress, real spacing and waiting windows in view', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ appointments: [appointment] })));
  const items = [
    phase({ stepSeq: 2, nextStep: 'Átadás', overdueByDays: 8 }),
    phase({ stepSeq: -1, stepStatus: 'completed', nextStep: 'Előkészítés' }),
    phase({ stepSeq: 1, bookedAppointmentId: 'booked', bookedAppointmentStartTime: appointment.startTime, overdueByDays: 99 }),
    phase({ stepSeq: -2, stepStatus: 'skipped', nextStep: 'Konzultáció' }),
    phase({ stepSeq: 0, bookedAppointmentId: 'prior', bookedAppointmentStartTime: '2099-01-01T07:30:00Z',
      mergedWorkPhase: true, mergedWorkPhaseParts: [{ label: 'Tömés', toothNumber: 14 }, { label: 'Próba', jaw: 'felso' }] }),
    phase({ episodeId: 'lower', status: 'blocked', nextStep: '-', blockedReason: 'Laborra vár' }),
    phase({ patientId: 'other', nextStep: 'Nem ide tartozó feladat' }),
  ];
  render(<CareSchedule {...props} items={items} episodeId="ep" />);
  await visits().findByText('Következő időpont');
  expect(plan().getByText('1 / 4 munkafázis kész')).toBeVisible();
  expect(plan().getByText('2 foglalt · 1 időpont nélkül')).toBeVisible();
  expect(plan().getByText('A foglalt idősáv rövidebb · 20 perc')).toBeVisible();
  expect(plan().getByText('Kihagyva')).toBeVisible();
  expect(plan().getByText('Tömés · 14. fog + Próba · felső állcsont')).toBeVisible();
  expect(plan().getByText(/7 nappal az előző után/)).toBeVisible();
  expect(plan().getByText(/Tervezett időszak/)).toBeVisible();
  expect(plan().getByText('8 napja lejárt')).toBeVisible();
  expect(plan().queryByText('99 napja lejárt')).toBeNull();
  expect(plan().getByText('Alsó fogpótlás')).toBeVisible();
  expect(plan().getByText('Laborra vár')).toBeVisible();
  expect(plan().queryByText('Nem ide tartozó feladat')).toBeNull();
  expect(plan().getByRole('link')).toHaveAttribute('href', '/patients/patient/planner?episodeId=ep');
});

it('distinguishes loading, failed, empty and suggested plans while retaining standalone appointments', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce({ ok: false })
    .mockResolvedValueOnce(Response.json({ appointments: [{ ...appointment, episodeId: null }] })));
  const { rerender } = render(<CareSchedule {...props} items={[]} planStatus="loading" />);
  expect(plan().getByRole('status')).toBeVisible();
  fireEvent.click(await visits().findByRole('button', { name: 'Időpontok újratöltése' }));
  expect(await visits().findByText('Kezeléstől független időpont')).toBeVisible();
  rerender(<CareSchedule {...props} items={[]} planStatus="error" />);
  expect(plan().getByRole('alert')).toBeVisible();
  rerender(<CareSchedule {...props} items={[]} />);
  expect(plan().getByText('Nincs ütemezhető kezelési terv.')).toBeVisible();
  rerender(<CareSchedule {...props} items={[phase({ stepCode: 'consult_1', stepStatus: undefined, nextStep: 'Első konzultáció' })]} />);
  expect(plan().getByText(/Nincs rögzített munkafázis/)).toBeVisible();
  expect(plan().queryByText(/munkafázis kész/)).toBeNull();
});

it('discards the previous patient immediately and shows historical care without management actions after death', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({ appointments: [appointment] }))
    .mockResolvedValueOnce(Response.json({ appointments: [
      { ...appointment, patientId: 'different', id: 'past', startTime: '2020-03-19T13:00:00Z', appointmentStatus: 'completed', completionNotes: 'Vizit leírása' },
      { ...appointment, patientId: 'different', id: 'future', typeLabel: 'Későbbi vizit' },
    ] })));
  const { rerender } = render(<CareSchedule {...props} items={[]} />);
  await visits().findByText('Következő időpont');
  rerender(<CareSchedule patientId="different" deceased items={[]} />);
  expect(visits().queryByText('Következő időpont')).toBeNull();
  expect(await visits().findByText('Vizit leírása')).toBeVisible();
  expect(visits().queryByText(/Későbbi vizit/)).toBeNull();
  expect(screen.queryByRole('link')).toBeNull();
});
