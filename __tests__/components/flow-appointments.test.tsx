import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FlowAppointments } from '@/components/treatment-flow/FlowAppointments';
import { EpisodeRecallPanel } from '@/components/EpisodeRecallPanel';
import { PatientForm } from '@/components/PatientForm';
import { patientSchema } from '@/lib/types';
import type { PatientEpisode } from '@/lib/types';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/contexts/ToastContext', () => {
  const context = { confirm: vi.fn(), showToast: vi.fn() };
  return { useToast: () => context };
});
vi.mock('@/contexts/StaffUserContext', () => ({ useStaffUser: () => ({ role: 'admin' }) }));

const episodes: PatientEpisode[] = ['upper', 'lower'].map(id => ({
  id, caseTitle: id === 'upper' ? 'Felső' : 'Alsó', patientId: 'patient',
  reason: 'traumás sérülés', chiefComplaint: 'Minta', openedAt: '2026-01-01', status: 'open',
}));
const props = { patientId: 'patient', episodeId: 'upper', episodes, canPlan: true };
const future = { patientId: 'patient', id: 'next', episodeId: 'upper', startTime: '2027-02-01T10:00:00Z', stepLabel: 'Vázpróba', approvalStatus: 'pending' };
const past = { ...future, id: 'old', startTime: '2026-12-01T10:00:00Z', stepLabel: 'Lenyomat', appointmentStatus: 'completed',
  approvalStatus: 'approved', completionNotes: 'Korábbi feljegyzés', timePrecision: 'day', occurredOn: '2026-12-01' };

beforeEach(() => vi.setSystemTime(new Date('2027-01-10T00:00:00Z')));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('Chart appointment history', () => {
  it('links from the old chart section to the selected episode without mounting a second appointment editor', async () => {
    const read = vi.fn(async (_url: string) => Response.json({
      users: [], institutions: [], quoteRequests: [], matches: [],
    }));
    vi.stubGlobal('fetch', read);
    const onSave = vi.fn();
    const patient = patientSchema.parse({ id: 'patient', nev: 'Minta' });
    const form = (episodeId: string | null) => (
      <PatientForm patient={patient} episodeId={episodeId} onSave={onSave} onCancel={vi.fn()} showOnlySections={['idopont']} />
    );
    const { rerender } = render(form('upper'));
    const planner = () => screen.getByRole('link', { name: 'Kezeléstervező' });
    expect(await screen.findByRole('link', { name: 'Kezeléstervező' })).toHaveAttribute('href', '/patients/patient/planner?episodeId=upper');
    rerender(form('lower'));
    expect(planner()).toHaveAttribute('href', '/patients/patient/planner?episodeId=lower');
    rerender(form(null));
    expect(planner()).toHaveAttribute('href', '/patients/patient/planner');
    expect(screen.queryByLabelText('Ellátási epizód kiválasztása')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Beteg frissítése' })).toBeNull();
    expect(onSave).not.toHaveBeenCalled();
    expect(read.mock.calls.some(([url]) => /appointments|episodes|time-slots|slots-for-booking|treatment-types/.test(url))).toBe(false);
  });

  it('filters by episode and status, shows day-only history and offers only the selected planner', async () => {
    const read = vi.fn(async (_url: string, _init: RequestInit) => Response.json({
      appointments: [past, future, { ...future, episodeId: 'lower', id: 'other', stepLabel: 'Kontroll' },
        { ...past, patientId: 'other-patient', stepLabel: 'Nem ide tartozik' }],
    }));
    vi.stubGlobal('fetch', read);
    const { rerender } = render(<FlowAppointments {...props} />);
    expect(await screen.findByText('Válaszra vár')).toBeInTheDocument();
    expect(screen.getByText('Sikeresen teljesült')).toBeInTheDocument();
    expect(screen.queryByText('Kontroll')).toBeNull();
    expect(screen.getByRole('link')).toHaveAttribute('href', '/patients/patient/planner?episodeId=upper');
    fireEvent.click(screen.getByRole('button', { name: /Előzmények/ }));
    expect(screen.queryByText('Vázpróba')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /pontos idő nem ismert/ }));
    expect(screen.getByText('Korábbi feljegyzés')).toBeInTheDocument();
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'all' } });
    fireEvent.click(screen.getByRole('button', { name: /Összes/ }));
    expect(screen.getByText('Kontroll')).toBeInTheDocument();
    expect(screen.queryByText('Nem ide tartozik')).toBeNull();
    expect(read).toHaveBeenCalledOnce();
    expect(read.mock.calls[0][0]).toMatch(/^\/api\/appointments\?patientId=patient&/);
    expect(read.mock.calls[0][1]).toMatchObject({ credentials: 'include', cache: 'no-store' });
    expect(read.mock.calls[0][1].method ?? 'GET').toBe('GET');
    rerender(<FlowAppointments {...props} episodeId="lower" />);
    expect(await screen.findByText('Kontroll')).toBeInTheDocument();
    expect(screen.queryByText('Vázpróba')).toBeNull();
    expect(screen.getByRole('link')).toHaveAttribute('href', '/patients/patient/planner?episodeId=lower');
  });

  it('finds and focuses a status link across server and display pages, including another episode', async () => {
    const handled = vi.fn();
    const read = vi.fn(async (url: string) => Response.json({
      appointments: url.includes('page=1') ? Array.from({ length: 10 }, (_, i) => ({ ...future, id: String(i) }))
        : [{ ...past, episodeId: 'lower' }],
      pagination: { totalPages: 2 },
    }));
    vi.stubGlobal('fetch', read);
    render(<FlowAppointments {...props} statusAppointmentId="old" onStatusOpened={handled} />);
    await waitFor(() => expect(handled).toHaveBeenCalledOnce());
    expect(read).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('button', { name: /Lenyomat/ })).toHaveFocus();
    expect(screen.getByText('Korábbi feljegyzés')).toBeInTheDocument();
    expect(screen.getByRole('combobox')).toHaveValue('all');
    fireEvent.click(screen.getByRole('button', { name: 'Előző oldal' }));
    expect(screen.queryByText('Lenyomat')).toBeNull();
  });

  it('retries failed reads, reports a missing reference and disables planning after death', async () => {
    const read = vi.fn().mockResolvedValueOnce({ ok: false })
      .mockResolvedValueOnce(Response.json({ appointments: [{ ...past, patientDeceased: true }] }));
    vi.stubGlobal('fetch', read);
    render(<FlowAppointments {...props} statusAppointmentId="missing" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Újrapróbálás' }));
    expect(await screen.findByText(/hivatkozott időpont nem található/)).toBeInTheDocument();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('shows recall data and a planner link without mounting editable controls', async () => {
    const read = vi.fn(async (url: string, _init: RequestInit) => Response.json(url.endsWith('recall-tasks?readOnly=1')
      ? { recallTasks: [{ id: 'r', intervalDays: 14, label: 'Kontroll', dueAt: '2027-01-20', source: 'auto' }] }
      : { episode: { recallRiskLevel: 'medium' } }));
    vi.stubGlobal('fetch', read);
    render(<EpisodeRecallPanel episodeId="upper" patientId="patient" readOnly plannerHref="/patients/patient/planner?episodeId=upper" />);
    expect(await screen.findByText('Kontroll')).toBeInTheDocument();
    expect(screen.getByText(/Közepes/)).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByRole('link')).toHaveAttribute('href', '/patients/patient/planner?episodeId=upper');
    expect(read.mock.calls.every(([, init]) => (init.method ?? 'GET') === 'GET')).toBe(true);
  });
});
