import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import TreatmentPlansPage from '@/app/treatment-plans/page';
import { TreatmentPlannerLauncher } from '@/components/TreatmentPlannerLauncher';
import { EpisodeRow } from '@/components/TreatmentPlanGantt/EpisodeRow';
import { StepPopover } from '@/components/TreatmentPlanGantt/StepPopover';
import { timelineEpisode, timelineStep } from '../fixtures/treatment-workspace';

const { getCurrentUser, router } = vi.hoisted(() => ({ getCurrentUser: vi.fn(), router: { push: vi.fn() } }));
vi.mock('@/lib/auth', () => ({ getCurrentUser }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('@/components/layout/AppShell', () => ({ AppShell: ({ children }: { children: React.ReactNode }) => children }));
vi.mock('@/components/TreatmentPlanGantt', () => ({ TreatmentPlanGantt: () => null }));
vi.mock('@/components/charts/CapacityForecastChart', () => ({ CapacityForecastChart: () => null }));
vi.mock('@/components/widgets/IntakeRecommendationBadge', () => ({ IntakeWaitingList: () => null }));
vi.mock('@/components/ObstacleWaitingList', () => ({ ObstacleWaitingList: () => null }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const patient = { id: 'patient', nev: 'Teszt Anna' };
const patients = () => Response.json({ patients: [patient], total: 1 });
const search = (value: string) => fireEvent.change(screen.getByRole('searchbox'), { target: { value } });

describe('Treatment plans overview', () => {
  it.each([{ role: 'beutalo_orvos' }, { role: 'fogpótlástanász', restrictedView: true }])(
    'keeps the restricted overview free of patient search for %o', async user => {
      getCurrentUser.mockResolvedValueOnce(user);
      render(<TreatmentPlansPage />);
      expect(await screen.findByRole('navigation', { name: 'Kezelési tervek nézetei' })).toBeVisible();
      expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
    });

  it('keeps the search available across all four tabs for a treating clinician', async () => {
    getCurrentUser.mockResolvedValueOnce({ role: 'fogpótlástanász', restrictedView: false });
    render(<TreatmentPlansPage />);
    const searchbox = await screen.findByRole('searchbox');
    for (const name of ['Várólista', 'Akadályok', 'Idővonal', 'Kapacitás']) {
      const tab = screen.getByRole('button', { name });
      fireEvent.click(tab);
      expect(tab).toHaveAttribute('aria-pressed', 'true');
      expect(screen.getByRole('searchbox')).toBe(searchbox);
    }
  });
});

describe('Treatment planner launcher', () => {
  it('only searches on demand, then offers the open treatments of the selected patient', async () => {
    const fetchMock = vi.fn(async (url: string) => url.endsWith('/episodes') ? Response.json({ episodes: [
      { id: 'upper', patientId: patient.id, status: 'open', caseTitle: 'Felső fogpótlás' },
      { id: 'lower', patientId: patient.id, status: 'open', chiefComplaint: 'Alsó fogpótlás' },
      { id: 'closed', patientId: patient.id, status: 'closed', caseTitle: 'Régi kezelés' },
      { id: 'paused', patientId: patient.id, status: 'paused', caseTitle: 'Szünetel' },
      { id: 'other', patientId: 'other', status: 'open', caseTitle: 'Másik beteg' },
    ] }) : patients());
    vi.stubGlobal('fetch', fetchMock);
    render(<TreatmentPlannerLauncher />);
    expect(fetchMock).not.toHaveBeenCalled();
    search('T');
    search('Te');
    search('Teszt Anna');
    const result = await screen.findByRole('button', { name: patient.nev });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const url = new URL(fetchMock.mock.calls[0][0], 'https://test.local');
    expect(url.pathname).toBe('/api/patients');
    expect(url.searchParams.get('q')).toBe('Teszt Anna');
    expect(url.searchParams.get('limit')).toBe('8');
    fireEvent.click(result);
    expect(await screen.findByRole('link', { name: /Felső fogpótlás/ })).toHaveAttribute('href', '/patients/patient/planner?episodeId=upper');
    expect(screen.getByRole('link', { name: /Alsó fogpótlás/ })).toHaveAttribute('href', '/patients/patient/planner?episodeId=lower');
    expect(screen.getAllByRole('link')).toHaveLength(2);
    expect(fetchMock.mock.calls[1][0]).toBe('/api/patients/patient/episodes');
    fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'Escape' });
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.getByRole('searchbox')).toHaveValue('Teszt Anna');
    expect(screen.getByRole('button', { name: patient.nev })).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('distinguishes a failed request from a patient without an active treatment', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(patients())
      .mockResolvedValueOnce(new Response(null, { status: 500 }))
      .mockResolvedValueOnce(Response.json({ episodes: [] }));
    vi.stubGlobal('fetch', fetchMock);
    render(<TreatmentPlannerLauncher />);
    search('Anna');
    fireEvent.click(await screen.findByRole('button', { name: patient.nev }));
    const retry = await screen.findByRole('button', { name: 'Újra' });
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    fireEvent.click(retry);
    expect(await screen.findByRole('link', { name: /Kezelés indítása/ })).toHaveAttribute('href', '/patients/patient/episodes?new=1');
  });

  it('does not open a plan or load episodes after death', async () => {
    const fetchMock = vi.fn(async () => Response.json({ patients: [{ ...patient, halalDatum: '2026-01-01' }] }));
    vi.stubGlobal('fetch', fetchMock);
    render(<TreatmentPlannerLauncher />);
    search('Teszt');
    fireEvent.click(await screen.findByRole('button', { name: patient.nev }));
    expect(screen.getByText('Az ellátás lezárult.')).toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('Treatment timeline links', () => {
  it('keeps the name linked to the chart and offers a planner link only for an open episode', () => {
    const row = (status: string) => <EpisodeRow episode={timelineEpisode({ status })}
      range={{ t0: 0, t1: 1, nowMs: 1, rangeMs: 1 }} toPercent={() => 0}
      todayPercent={0} trackMinWidth={640} onStepSelect={vi.fn()} />;
    const { rerender } = render(row('open'));
    expect(screen.getByRole('link', { name: 'Tesztbeteg' })).toHaveAttribute('href', '/patients/patient/stages?episodeId=upper');
    expect(screen.getByRole('link', { name: /Tervező/ })).toHaveAttribute('href', '/patients/patient/planner?episodeId=upper');
    rerender(row('closed'));
    expect(screen.queryByRole('link', { name: /Tervező/ })).not.toBeInTheDocument();
  });

  it('opens the specific phase without a broken worklist shortcut and retains the original care route', () => {
    const props = { open: true, isMobile: false, episode: timelineEpisode(), onClose: vi.fn() };
    const { rerender } = render(<StepPopover {...props} step={timelineStep({ status: 'planned', workPhaseId: 'w2' })} />);
    expect(screen.getByRole('link', { name: /tervezőben/ })).toHaveAttribute('href', '/patients/patient/planner?episodeId=upper&workPhaseId=w2');
    expect(screen.queryByRole('link', { name: /munkalista/ })).not.toBeInTheDocument();
    rerender(<StepPopover {...props} step={timelineStep({ status: 'planned', stepCode: 'test step', workPhaseId: null, pool: 'control' })} />);
    expect(screen.getByRole('link', { name: /tervezőben/ })).toHaveAttribute('href', '/patients/patient/planner?episodeId=upper&stepCode=test+step&pool=control');
    rerender(<StepPopover {...props} step={timelineStep({ stepCode: 'care:a1', appointmentId: 'a1' })} />);
    expect(screen.getByRole('link')).toHaveAttribute('href', '/patients/patient/stages?episodeId=upper&appointmentId=a1&view=aftercare#gondozas');
  });
});
