import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { ClinicalTimeline } from '@/components/patient-chart/board/ClinicalTimeline';
import type { PatientChart } from '@/lib/patient-chart/model';
import type { EpisodeClinicalReview } from '@/lib/episode-clinical/model';
import type { Appointment } from '@/hooks/useAppointmentBooking';
import type { WorklistItemBackend } from '@/lib/worklist-types';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const base: PatientChart = {
  patientId: 'patient', expected: '', editable: false, reason: null, summary: null, diagnosis: null, bno: null,
  episodes: [], exams: [], surgeries: [], changes: [], referrals: [],
};
const active = {
  id: 'ep', openedOn: '2024-01-01', title: 'Új obturátor', reason: '', status: 'open', autoCreated: false,
};
const visit: Appointment = {
  id: 'v', startTime: '2098-12-31T23:30:00Z', dentistEmail: null, timeSlotId: 'slot', patientId: 'patient',
  episodeId: 'ep', stepLabel: 'Fogpróba', approvalStatus: 'approved', workPhaseId: 'a',
};
const phase: WorklistItemBackend = {
  patientId: 'patient', episodeId: 'ep', currentStage: '', nextStep: '', stepLabel: 'Átadás',
  workPhaseId: 'b', windowStart: '2099-01-02', windowEnd: '2099-01-02', stepStatus: 'pending',
  priorityScore: 0, noShowRisk: 0, durationMinutes: 30, pool: '', overdueByDays: 0,
};

it('orders clinical events by local date, keeping bookings distinct from suggested dates and unscheduled windows', () => {
  const chart = { ...base, episodes: [active, { ...active, id: 'older', title: 'Első pótlás', status: 'closed', openedOn: '2022-01-01' }] };
  const visits = [visit, { ...visit, id: 'other', patientId: 'other', stepLabel: 'Idegen beteg' }];
  const items = [phase, { ...phase, workPhaseId: 'a', bookedAppointmentId: 'v', bookedAppointmentStartTime: visit.startTime },
    { ...phase, workPhaseId: 'c', stepLabel: 'Kontroll', windowStart: '2099-03-01', windowEnd: '2099-03-15' }];
  const { container } = render(<ClinicalTimeline chart={chart} visits={visits} items={items} reviews={[]} />);
  expect(screen.getByText('01 Első pótlás', { selector: '.mrtl-band' })).toBeTruthy();
  expect(screen.getByText('02 Új obturátor • Folyamatban', { selector: '.mrtl-band' })).toBeTruthy();
  expect(screen.queryByText('Idegen beteg')).toBeNull();
  expect(screen.getByText('Visszaigazolva').parentElement?.textContent).toContain('2099. jan. 01.');
  expect(screen.getByText('Javasolt időpont').parentElement?.textContent).toContain('Átadás');
  expect(screen.getByText('Tervezett időszak').parentElement?.textContent).toContain('Kontroll');
  expect(Array.from(container.querySelectorAll('strong'), el => el.textContent))
    .toEqual(['Új epizód', 'Új epizód', 'Fogpróba', 'Átadás', 'Kontroll']);
});

it('preserves uncertain operation dates, deduplicates carried history, and never assumes attendance', () => {
  const chart = { ...base, surgeries: [{ surgery: {
    id: 'op', occurredOn: null, approximateDate: '2020 tavasza', procedure: 'Maxillectomia',
    indication: '', institution: '', source: 'Rejtett forrás',
  }, sources: [], previous: [] }], exams: ['one', 'two'].map(id => ({
    id, episodeId: 'ep', effectiveOn: '2022-11-03',
  })) } as unknown as PatientChart;
  const reviews = chart.exams.map(exam => ({ ...exam, patientId: 'patient', content: { guided: {
    kind: 'control', rows: { radiation: [{ id: 'rt', start: '2021', dose: '60' }, { id: 'rt2', end: '2022' }] },
  } } })) as unknown as EpisodeClinicalReview[];
  const past = { ...visit, startTime: '2023-01-01T10:00:00Z' };
  render(<ClinicalTimeline chart={chart} visits={[past]} items={[]} reviews={reviews} />);
  expect(screen.getByText('2020 tavasza')).toBeTruthy();
  expect(screen.queryByText('Rejtett forrás')).toBeNull();
  expect(screen.getAllByText('Sugárkezelés')).toHaveLength(1);
  expect(screen.getByText('60 Gy')).toBeTruthy();
  expect(screen.getByText('Sugárkezelés vége')).toBeTruthy();
  expect(screen.getByText('Nincs rögzített eredmény')).toBeTruthy();
});

it('wraps without truncating events on a narrow panel and handles an empty chart', () => {
  vi.stubGlobal('ResizeObserver', class {
    constructor(private callback: (entries: { contentRect: { width: number } }[]) => void) {}
    observe() { this.callback([{ contentRect: { width: 340 } }]); }
    disconnect() {}
  });
  const { container, rerender } = render(<ClinicalTimeline chart={base} visits={[]} items={[]} reviews={[]} />);
  expect(screen.getByText('Még nincs rögzített klinikai esemény.')).toBeTruthy();
  const visits = Array.from({ length: 11 }, (_, i) => ({ ...visit, id: String(i) }));
  rerender(<ClinicalTimeline chart={base} visits={visits} items={[]} reviews={[]} />);
  expect(container.querySelectorAll('.mrtl-row')).toHaveLength(6);
  expect(screen.getAllByText('Fogpróba')).toHaveLength(11);
});


it('keeps the next booking in the overview and renders the entire longer history inline', () => {
  const visits = Array.from({ length: 11 }, (_, i) => ({
    ...visit, id: String(i), stepLabel: 'Vizit ' + i,
    startTime: '2099-01-' + String(i + 1).padStart(2, '0') + 'T09:00:00Z',
  }));
  const props = { chart: base, visits, items: [], reviews: [] };
  const { container, rerender } = render(<ClinicalTimeline {...props} mode="overview" />);
  expect(screen.getByText('Vizit 0')).toBeTruthy();
  expect(container.querySelectorAll('.mrtl-event')).toHaveLength(8);
  rerender(<ClinicalTimeline {...props} mode="overflow" />);
  expect(container.querySelectorAll('.mrtl-event')).toHaveLength(11);
  expect(container.querySelector('details')).toBeNull();
});
