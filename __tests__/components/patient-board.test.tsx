import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { PatientBoard } from '@/components/patient-chart/board/PatientBoard';
import type { PatientChart } from '@/lib/patient-chart/model';
import type { Patient } from '@/lib/types';
import type { WorklistItemBackend as Phase } from '@/lib/worklist-types';

const chart: PatientChart = {
  patientId: 'patient', editable: true, expected: '', reason: null, summary: null, diagnosis: null, bno: null,
  exams: [], surgeries: [], changes: [], referrals: [],
  episodes: [{ id: 'e1', title: 'Pótlás', status: 'open', openedOn: '2025-02-01', autoCreated: false, reason: '' }],
};
const patient = { id: 'patient', nev: 'Teszt Elek', taj: '123456789' } as Patient;
const phase = (seq: number, status: string) => ({
  patientId: patient.id, episodeId: 'e1', stepSeq: seq, stepStatus: status, workPhaseId: 'phase-' + seq, stepLabel: seq + '. fázis',
} as Phase);
const visit = { id: 'visit', patientId: 'patient', episodeId: 'e1', approvalStatus: 'approved', startTime: '2099-01-03T08:30:00Z', durationMinutes: 45 };
const navigate = vi.fn();

function show(current = chart, record = patient) {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.startsWith('/api/appointments?')) return Response.json({ appointments: [
      { ...visit, id: 'foreign', patientId: 'other', startTime: '2098-01-01T10:00:00Z' },
      { ...visit, id: 'another', episodeId: 'e2', startTime: '2098-02-01T10:00:00Z' },
      { ...visit, id: 'rejected', approvalStatus: 'rejected', startTime: '2098-03-01T10:00:00Z' },
      visit,
    ] });
    if (url.endsWith('/documents')) return Response.json({ documents: [
      { patientId: 'patient', id: 'doc', filename: 'lelet.pdf' },
      { patientId: 'other', id: 'foreign', filename: 'másik.pdf' },
    ] });
    if (url.endsWith('/clinical')) return Response.json({ current: null, history: [] });
    return Response.json({ prostheses: [], events: [], episodeId: 'e1' });
  }));
  const items = [phase(3, 'skipped'), phase(1, 'completed'), phase(2, 'pending'),
    { ...phase(4, 'completed'), patientId: 'other' }];
  const query = { status: 'success' as const, retry: vi.fn() };
  render(<PatientBoard patient={record} chart={current} episode={current.episodes[0]}
    plan={{ ...query, data: { items } }} onGoToTab={navigate}
    messages={{ ...query, data: { logs: [] } }}>
    <p>Kartonműveletek</p>
  </PatientBoard>);
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('Betegkarton nyitóoldal', () => {
  it('csak a beteg adatait és a kiválasztott kezelés érvényes foglalását emeli ki', async () => {
    show();
    const card = within(screen.getByRole('region', {name: 'Kezelési terv és következő vizit'}));
    expect((await card.findByRole('link', {name: /Visszaigazolva/})).getAttribute('href')).toBe('/patients/patient/planner?episodeId=e1&appointments=1&statusAppointmentId=visit');
    expect(card.getByText('1 / 2 kész')).toBeTruthy();
    expect(card.getByText('Kihagyva')).toBeTruthy();
    expect(card.getByText('2. fázis').closest('a')?.getAttribute('href')).toBe('/patients/patient/planner?episodeId=e1&workPhaseId=phase-2');
    expect(card.getByText('45 perc')).toBeTruthy();
    expect(card.queryByText('4. fázis')).toBeNull();
    expect(document.body.textContent).not.toContain('123456789');
    expect(await screen.findAllByText('lelet.pdf')).toBeTruthy();
    expect(screen.queryByText('másik.pdf')).toBeNull();
    fireEvent.click(screen.getByRole('button', {name: 'Kommunikáció megnyitása'}));
    expect(navigate).toHaveBeenCalledWith('kommunikacio');
  });

  it('nem helyettesíti a hiányzó végleges leletet korábbi fogászati adatokkal', async () => {
    show({ ...chart, exams: [{ id: 'final', episodeId: 'e1', effectiveOn: '2025-03-01' } as PatientChart['exams'][number]] });
    expect(await screen.findByText(/legutóbbi vizsgálat betöltése sikertelen/)).toBeTruthy();
    expect(screen.queryByText('Defektus és fogazat')).toBeNull();
    expect(screen.getByText('Kartonműveletek')).toBeTruthy();
  });

  it('lezárt ellátásnál nem ajánl foglalást', async () => {
    show(chart, { ...patient, halalDatum: '2025-03-05' });
    await screen.findAllByText('lelet.pdf');
    expect(screen.queryByRole('link', {name: 'Kezeléstervező'})).toBeNull();
    expect(screen.queryByText('Időpontfoglalás')).toBeNull();
    expect(screen.queryByText('Következő vizit')).toBeNull();
  });
});
