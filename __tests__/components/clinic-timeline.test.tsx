import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { TreatmentPlanGantt } from '@/components/TreatmentPlanGantt';
import type { TimelineEpisode } from '@/components/TreatmentPlanGantt/types';
import { timelineEpisode, timelineStep } from '../fixtures/treatment-workspace';

const mocks = vi.hoisted(() => ({
  router: { replace: vi.fn() },
  params: new URLSearchParams(),
  episodes: [] as TimelineEpisode[],
  more: vi.fn(),
}));
vi.mock('next/navigation', () => ({
  useSearchParams: () => mocks.params, useRouter: () => mocks.router, usePathname: () => '/treatment-plans',
}));
vi.mock('@/components/TreatmentPlanGantt/useTimelineData', () => ({
  useTimelineData: () => ({
    episodes: mocks.episodes, meta: { serverNow: '2027-01-03T12:00:00Z', nextOffset: 200, matchingEpisodes: 212 },
    loadMore: mocks.more, loading: false, error: null,
  }),
}));

async function mount(onOpenPlans?: (episodes: TimelineEpisode[]) => void) {
  const view = render(<TreatmentPlanGantt onOpenPlans={onOpenPlans} />);
  await screen.findByRole('option', { name: 'Dr. Példa' });
  return view;
}

beforeEach(() => {
  mocks.params = new URLSearchParams();
  mocks.episodes = [
    timelineEpisode({ patientName: 'Első beteg', treatmentTypeLabel: 'Felső', steps: [
      timelineStep({ appointmentStart: '2027-01-02T13:00:00Z', workPhaseId: 'old' }),
      timelineStep({ label: 'Fogpróba', stepSeq: 1, status: 'planned', windowStart: '2027-01-05', windowEnd: '2027-01-12', workPhaseId: 'next' }),
    ] }),
    timelineEpisode({ patientName: 'Másik beteg', episodeId: 'second', patientId: 'other', treatmentTypeLabel: 'Alsó', steps: [
      timelineStep({ label: 'Átadás', appointmentId: 'booked-id', status: 'booked', appointmentStart: '2027-01-05T07:30:00Z', workPhaseId: 'delivery' }),
      timelineStep({ label: 'Korrekció', stepSeq: 1, stepCode: 'care:control', appointmentId: 'control' }),
    ] }),
  ];
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ providers: [{ id: 'a', name: 'Dr. Példa' }] })));
});

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.clearAllMocks(); vi.unstubAllGlobals(); });

describe('Interactive clinic timeline', () => {
  it('initially centers the selected upcoming visit even when the month around today is empty', async () => {
    vi.spyOn(Element.prototype, 'scrollWidth', 'get').mockReturnValue(1486);
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(614);
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(214);
    mocks.episodes = [timelineEpisode({ openedAt: '2027-01-01', steps: [
      timelineStep({ status: 'planned', windowStart: '2027-02-04' }),
    ] })];
    await mount();
    const scroll = screen.getByRole('region', { name: 'Naptári sávok' });
    expect(scroll.scrollLeft).toBeGreaterThan(700);
    fireEvent.click(screen.getByRole('button', { name: 'Ma' }));
    expect(scroll.scrollLeft).toBe(0);
  });

  it('synchronizes patient, milestone and detail selections and preserves the exact planner and aftercare links', async () => {
    await mount();
    const details = within(screen.getByRole('complementary', { name: 'Kiválasztott kezelés' }));
    expect(details.getByRole('link', { name: /tervezőben/ })).toHaveAttribute('href', '/patients/patient/planner?episodeId=upper&workPhaseId=next');
    const chart = within(screen.getByRole('region', { name: 'Naptári sávok' }));
    const first = chart.getByRole('button', { name: /Lenyomatvétel/ });
    fireEvent.click(first);
    expect(first).toHaveAttribute('aria-pressed', 'true');
    expect(details.getByRole('button', { name: /Lenyomatvétel/ })).toHaveAttribute('aria-pressed', 'true');
    expect(details.getByRole('link', { name: /tervezőben/ })).toHaveAttribute('href', '/patients/patient/planner?episodeId=upper&workPhaseId=old');
    fireEvent.click(chart.getByRole('button', { name: /Másik beteg Alsó/ }));
    expect(details.getByRole('link', { name: 'Másik beteg' })).toHaveAttribute('href', '/patients/other/stages?episodeId=second');
    expect(details.getByRole('link', { name: /tervezőben/ })).toHaveAttribute('href', '/patients/other/planner?episodeId=second&workPhaseId=delivery');
    expect(details.getByRole('button', { name: /Átadás/ })).toHaveTextContent('08:30');
    expect(details.getByRole('link', { name: 'Időpont kezelése' })).toHaveAttribute('href',
      '/patients/other/planner?episodeId=second&appointments=1&statusAppointmentId=booked-id');
    fireEvent.click(details.getByRole('button', { name: /Korrekció/ }));
    expect(details.getByRole('link', { name: /Gondozás/ })).toHaveAttribute('href', '/patients/other/stages?episodeId=second&appointmentId=control&view=aftercare#gondozas');
    expect(details.queryByRole('link', { name: /tervezőben/ })).not.toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith('/api/staff/assignable-providers', { credentials: 'include' });
  });

  it('keeps URL filters, zoom, patient focus and pagination connected', async () => {
    mocks.params = new URLSearchParams('tplan_patient=patient&tplan_zoom=30d&tplan_view=steps&tplan_status=all');
    await mount();
    expect(screen.getByLabelText('Időablak')).toHaveValue('30d');
    expect(screen.getByRole('button', { name: 'Lépések' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Stádium' }));
    expect(mocks.router.replace).toHaveBeenCalledWith('/treatment-plans?tplan_patient=patient&tplan_zoom=30d&tplan_view=stage&tplan_status=all', { scroll: false });
    fireEvent.change(screen.getByLabelText('Időablak'), { target: { value: '90d' } });
    expect(mocks.router.replace).toHaveBeenLastCalledWith(expect.stringContaining('tplan_zoom=90d'), { scroll: false });
    fireEvent.click(screen.getByRole('button', { name: 'További kezelések' }));
    expect(mocks.more).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Minden beteg' }));
    expect(mocks.router.replace).toHaveBeenLastCalledWith('/treatment-plans?tplan_zoom=30d&tplan_view=steps&tplan_status=all', { scroll: false });
  });

  it('opens up to five saved plans across filtered lists and drops stale selections on refresh', async () => {
    const openPlans = vi.fn();
    const [first, second] = mocks.episodes;
    mocks.episodes.push(
      { ...first, episodeId: 'lower', treatmentTypeLabel: 'Alsó' },
      timelineEpisode({ patientId: 'closed', episodeId: 'closed', status: 'closed', patientName: 'Lezárt' }),
      timelineEpisode({ patientId: 'dead', episodeId: 'dead', patientDeceased: true, patientName: 'Elhunyt' }),
    );
    const view = await mount(openPlans);
    const button = screen.getByRole('button', { name: 'Kijelölt tervek megnyitása' });
    const check = (name: RegExp) => screen.getByRole('checkbox', { name });
    expect(button).toBeDisabled();
    expect(check(/Lezárt/)).toBeDisabled();
    expect(check(/Elhunyt/)).toBeDisabled();
    fireEvent.click(check(/Első beteg · Felső/));
    expect(check(/Első beteg · Alsó/)).toBeDisabled();
    fireEvent.click(check(/Másik beteg/));
    const extra = ['A', 'B', 'C', 'D'].map(id => timelineEpisode({ patientId: id, episodeId: id, patientName: 'Beteg ' + id }));
    mocks.episodes = extra;
    view.rerender(<TreatmentPlanGantt onOpenPlans={openPlans} />);
    for (const id of ['A', 'B', 'C']) fireEvent.click(check(new RegExp('Beteg ' + id)));
    expect(check(/Beteg D/)).toBeDisabled();
    expect(screen.getByText('5 / 5 beteg')).toBeInTheDocument();
    fireEvent.click(button);
    expect(openPlans).toHaveBeenCalledWith([first, second, ...extra.slice(0, 3)]);
    fireEvent.click(screen.getByRole('button', { name: 'Első beteg eltávolítása' }));
    expect(check(/Beteg D/)).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Idővonal frissítése' }));
    expect(button).toBeDisabled();
    expect(screen.getByText('0 / 5 beteg')).toBeVisible();
  });
});
