import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { Outcomes } from '@/components/patient-chart/board/Outcomes';
import type { PatientChart } from '@/lib/patient-chart/model';

const chart: PatientChart = {
  patientId: 'patient-1', editable: true, expected: '', reason: null, summary: null, diagnosis: null, bno: null,
  exams: [], surgeries: [], changes: [], referrals: [],
  episodes: [
    { id: 'new', title: 'Második pótlás', status: 'open', openedOn: '2025-01-01', autoCreated: false, reason: '' },
    { id: 'old', title: 'Első pótlás', status: 'closed', openedOn: '2023-02-01', autoCreated: false, reason: '' },
  ],
};

function response(data: unknown, ok = true) {
  return Promise.resolve({ ok, json: async () => data });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Betegkarton – fogpótlások és életminőség', () => {
  it('distinguishes confirmed use, delivery, retirements and superseded milestones', async () => {
    const event = { active: true, patient_id: chart.patientId, occurred_on: '2025-04-04' };
    vi.stubGlobal('fetch', vi.fn((url: string) => {
      if (url.endsWith('prosthesis-lifecycle')) return response({
        prostheses: [
          { id: 'p', patient_id: chart.patientId, label: 'Fogpótlás' },
          { id: 'q', patient_id: chart.patientId, label: 'Fogpróba', delivery_date: '2025-06-03' },
          { id: 'r', patient_id: chart.patientId, label: 'Első eszköz' },
          { id: 's', patient_id: 'other', label: 'Másik beteg eszköze' },
        ],
        events: [
          { ...event, prosthesis_id: 'p', kind: 'in_use' },
          { ...event, prosthesis_id: 'p', kind: 'retired', active: false },
          { ...event, prosthesis_id: 'q', kind: 'in_use', patient_id: 'other' },
          { ...event, prosthesis_id: 'r', kind: 'retired' },
        ],
      });
      return response({ summary: { episodeId: url.split('=')[1] } });
    }));
    render(<Outcomes chart={chart} episodeId="new" />);
    const rows = await screen.findAllByRole('listitem');
    expect(rows).toHaveLength(3);
    expect(within(rows[0]).getByText('Viseli')).toBeTruthy();
    expect(within(rows[1]).getByText('Átadva')).toBeTruthy();
    expect(within(rows[1]).getByText('2025. június')).toBeTruthy();
    expect(within(rows[2]).getByText('Kivonva')).toBeTruthy();
    expect(screen.getByLabelText('Fogpótlások megnyitása').getAttribute('href')).toBe('/patients/patient-1/view?panel=care&episodeId=new&view=prostheses#fogpotlasok');
  });

  it('plots actual scores including zero, separates episodes and leaves missing measurements unconnected', async () => {
    const completedAt = '2024-10-12T23:00:00Z';
    vi.stubGlobal('fetch', vi.fn((url: string) => {
      if (url.endsWith('prosthesis-lifecycle')) return response({ prostheses: [], events: [] });
      return response({ summary: url.endsWith('=old')
        ? { episodeId: 'old', T0: { totalScore: 56, completedAt }, T1: { totalScore: 0 }, T3: { totalScore: 19 } }
        : { episodeId: 'new', T0: { totalScore: 21 } } });
    }));
    const { rerender } = render(<Outcomes chart={chart} episodeId="new" />);
    const plots = await screen.findAllByRole('img');
    expect(plots).toHaveLength(2);
    expect(plots[0].getAttribute('aria-label')).toContain('01 Első pótlás');
    expect(plots[0].getAttribute('aria-label')).toContain('0 pont');
    expect(plots[0].querySelectorAll('line[stroke="currentColor"]')).toHaveLength(1);
    expect(plots[1].getAttribute('aria-label')).toContain('02 Második pótlás');
    expect(plots[1].getAttribute('aria-label')).toContain('21 pont');
    expect(screen.getByText('24.10.13.')).toBeTruthy();
    expect(screen.getByLabelText('OHIP-14 megnyitása').getAttribute('href')).toBe('/patients/patient-1/view?panel=exam&episodeId=new#section-ohip14');
    rerender(<Outcomes chart={{ ...chart, patientId: 'patient-2', episodes: [] }} />);
    expect(screen.queryAllByRole('img')).toHaveLength(0);
    expect(await screen.findByRole('alert')).toBeTruthy();
  });

  it('keeps errors distinct from empty results and retries only the failed lookup', async () => {
    const fetch = vi.fn().mockImplementationOnce(() => response({ prostheses: [], events: [] }))
      .mockImplementationOnce(() => response(null, false))
      .mockImplementationOnce(() => response({ summary: { episodeId: null } }));
    vi.stubGlobal('fetch', fetch);
    render(<Outcomes chart={{ ...chart, episodes: [] }} />);
    expect(await screen.findByText('Nincs rögzített fogpótlás.')).toBeTruthy();
    fireEvent.click(await screen.findByText('Újrapróbálás'));
    expect(await screen.findByText('Nincs rögzített OHIP-14 pontszám.')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(3);
  });
});
