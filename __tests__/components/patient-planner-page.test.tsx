import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import PatientPlannerPage from '@/app/patients/[id]/planner/page';
import { ToastProvider } from '@/contexts/ToastContext';
import { _resetPlanBoardCachesForTests } from '@/components/visit-plan/usePlanBoard';

const mocks = vi.hoisted(() => ({ router: { push: vi.fn(), replace: vi.fn() }, user: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => mocks.router, useSearchParams: () => new URLSearchParams() }));
vi.mock('@/lib/auth', () => ({ getCurrentUser: mocks.user }));

afterEach(() => {
  cleanup();
  _resetPlanBoardCachesForTests();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const upper = { id: 'upper', patientId: 'patient', caseTitle: 'Felső fogpótlás', status: 'open', openedAt: '2026-12-01', carePathwayId: 'path' };
const lower = { ...upper, id: 'lower', caseTitle: 'Alsó fogpótlás' };
const visits = [1, 2].map(seq => ({ id: 'v' + seq, seq, label: 'Vázpróba', daysOffset: 7 }));
const phases = visits.map(({ id, seq }) => ({
  id: 'w' + seq, visitId: id, seq, episodeId: upper.id, workPhaseCode: 'vaz', pool: 'work',
  status: 'pending', pathwayOrderIndex: seq, durationMinutes: seq * 30, defaultDaysOffset: 7, teeth: [seq === 1 ? 22 : 36],
}));
const items = phases.map(phase => ({
  episodeId: upper.id, patientId: upper.patientId, workPhaseId: phase.id, stepCode: phase.workPhaseCode,
  nextStep: 'Vázpróba', stepSeq: phase.seq - 1, durationMinutes: phase.durationMinutes,
  pool: phase.pool, status: 'ready', windowStart: '2027-01-10T07:00:00Z', windowEnd: '2027-01-24T17:00:00Z',
}));

type Search = { episodeId?: string; workPhaseId?: string };
const page = (searchParams: Search) => <ToastProvider>
  <PatientPlannerPage params={{ id: 'patient' }} searchParams={searchParams} />
</ToastProvider>;

async function setup({ role = 'admin', episodes = [upper], deceased = false, search = {}, dentition = {}, states = [] }: {
  role?: string | null; episodes?: typeof upper[]; deceased?: boolean; search?: Search; dentition?: Record<string, unknown>; states?: unknown[];
} = {}) {
  mocks.user.mockResolvedValue(role ? { role } : null);
  const calls: { url: string; method: string; body: unknown }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? 'GET', body: JSON.parse(String(init?.body || 'null')) });
    if (url === '/api/patients/patient') return Response.json({
      patient: { id: 'patient', nev: 'Teszt Anna', halalDatum: deceased ? '2026-12-02' : null, ...dentition },
    });
    if (url === '/api/patients/patient/episodes') return Response.json({ episodes });
    if (url === '/api/episodes/upper/work-phases') return Response.json({ visits, workPhases: phases });
    if (url.endsWith('/treatment-plan')) return Response.json({ plan: { episodeId: 'upper', patientId: 'patient', states } });
    if (url.endsWith('/plan-validation')) return Response.json({ issues: [], approvable: true });
    if (url.includes('wip-next-appointments')) return Response.json({ items });
    if (url.includes('slots-for-booking')) return Response.json({
      slots: [{ id: 'slot', startTime: '2027-01-15T12:00:00Z', durationMinutes: 60 }],
    });
    if (url === '/api/appointments' && init?.method === 'POST') return Response.json({ appointment: { id: 'saved' } }, { status: 201 });
    return Response.json({});
  }));
  let view!: ReturnType<typeof render>;
  await act(async () => { view = render(page(search)); });
  return {
    calls,
    slotRequests: () => calls.filter(c => c.url.includes('slots-for-booking')),
    navigate: (next: Search) => act(async () => { view.rerender(page(next)); }),
  };
}

describe('Patient planner page', () => {
  it('shows recorded findings separately from the scope of each visit without writing to the chart', async () => {
    const { calls } = await setup({ dentition: {
      meglevoFogak: {
        18: { status: 'M' }, 22: { surfaces: { distal: 'filling' }, description: 'Régi tömés' },
        26: { periapical: true }, 36: { base: 'missing' },
      },
      meglevoImplantatumok: { 36: 'Implantátum leírása', 45: '' },
      nemIsmertPoziciokbanImplantatum: true, nemIsmertPoziciokbanImplantatumRészletek: 'Helye ellenőrzendő.',
    } });
    const open = () => fireEvent.click(screen.getByRole('button', { name: 'Fogazati státusz megnyitása' }));
    open();
    expect(screen.getByRole('button', { name: '22 · tömött: disztális', pressed: true })).toHaveAttribute('data-scope', 'true');
    expect(screen.getByText('Régi tömés')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '18 · Hiányzó' })).toHaveAttribute('data-scope', 'false');
    expect(screen.getByRole('button', { name: '26 · Gyökércsúcsi elváltozás' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '45 · Implantátum' })).toBeInTheDocument();
    expect(screen.getByText(/Helye ellenőrzendő/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Betegvizsgálat' })).toHaveAttribute('href', '/patients/patient/episodes?episodeId=upper&newReview=1#adatfelulvizsgalat');
    fireEvent.click(screen.getByRole('button', { name: 'Vissza' }));
    fireEvent.click(screen.getByRole('button', { name: /Vázpróba.*60 perc/, pressed: false }));
    await screen.findByRole('button', { name: 'Időpont foglalása' });
    open();
    expect(screen.getByRole('button', { name: '36 · Hiányzó · Implantátum', pressed: true })).toHaveAttribute('data-scope', 'true');
    expect(screen.getByText('Implantátum leírása')).toBeInTheDocument();
    expect(calls.every(call => call.method === 'GET')).toBe(true);
  });

  it('uses the most recent clinical state with its prostheses instead of older chart data', async () => {
    await setup({ dentition: { meglevoFogak: { 22: { base: 'crown' } } }, states: [
      { occurred_on: '2026-01-11', layers: { teeth: { 22: { base: 'filled' } }, implants: {}, prostheses: {} } },
      { occurred_on: '2026-12-10', layers: { teeth: { 22: { base: 'missing' } }, implants: { 36: { present: true } }, prostheses: { p: { tooth: 22, role: 'pontic' } } } },
    ] });
    fireEvent.click(screen.getByRole('button', { name: 'Fogazati státusz megnyitása' }));
    expect(screen.getByRole('dialog')).toHaveTextContent('Dokumentált státusz · 2026-12-10');
    expect(screen.getByRole('button', { name: /22 · Hiányzó · Hídtest/, pressed: true })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '36 · Implantátum' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '22 · Korona' })).not.toBeInTheDocument();
  });

  it('does not present an unrecorded dentition as healthy', async () => {
    await setup();
    fireEvent.click(screen.getByRole('button', { name: 'Fogazati státusz megnyitása' }));
    expect(screen.getByRole('dialog')).toHaveTextContent('A betegkartonon nincs fogankénti jelölés.');
    expect(screen.queryByRole('group', { name: 'Felső állcsont' })).not.toBeInTheDocument();
  });

  it.each([[null, '/login'], ['technikus', '/']])('redirects %s without fetching patient data', async (role, destination) => {
    const { calls } = await setup({ role });
    expect(mocks.router.replace).toHaveBeenCalledWith(destination);
    expect(calls).toHaveLength(0);
    expect(screen.queryByText('Teszt Anna')).not.toBeInTheDocument();
  });

  it('requires an explicit choice between open treatments of the same patient', async () => {
    const { calls } = await setup({ episodes: [upper, lower, { ...upper, id: 'old', status: 'closed', caseTitle: 'Régi kezelés' }] });
    expect(screen.getByRole('link', { name: /Felső fogpótlás/ })).toHaveAttribute('href', '/patients/patient/planner?episodeId=upper');
    expect(screen.getByRole('link', { name: /Alsó fogpótlás/ })).toHaveAttribute('href', '/patients/patient/planner?episodeId=lower');
    expect(screen.queryByText(/Régi kezelés/)).not.toBeInTheDocument();
    expect(calls).toHaveLength(2);
  });

  it('drops the previous phase when switching treatments', async () => {
    await setup({ episodes: [upper, lower], search: { episodeId: 'upper', workPhaseId: 'w2' } });
    const chooser = screen.getByRole('combobox', { name: 'Aktív kezelés' });
    expect(chooser).toHaveValue('upper');
    fireEvent.change(chooser, { target: { value: 'lower' } });
    expect(mocks.router.push).toHaveBeenCalledWith('/patients/patient/planner?episodeId=lower');
  });

  it('opens the patient chart to start a treatment when no episode is active', async () => {
    const { calls } = await setup({ episodes: [] });
    expect(screen.getByRole('link', { name: 'Kezelések megnyitása' })).toHaveAttribute('href', '/patients/patient/episodes');
    expect(calls).toHaveLength(2);
  });

  it('keeps the booking workflow closed after death even with an open episode', async () => {
    const { calls } = await setup({ deceased: true, search: { episodeId: 'upper' } });
    expect(screen.getByText('Az ellátás lezárult.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Időpont foglalása' })).not.toBeInTheDocument();
    expect(calls).toHaveLength(2);
  });

  it('does not silently replace a wrong episode with the only active one', async () => {
    const { calls } = await setup({ episodes: [upper, { ...lower, patientId: 'other' }], search: { episodeId: 'lower' } });
    expect(screen.getByRole('alert')).toHaveTextContent(/hivatkozott kezelés/);
    expect(screen.getByRole('link', { name: /Felső fogpótlás/ })).toHaveAttribute('href', '/patients/patient/planner?episodeId=upper');
    expect(screen.queryByRole('link', { name: /Alsó fogpótlás/ })).not.toBeInTheDocument();
    expect(calls).toHaveLength(2);
  });

  it('waits for explicit recovery from a stale phase link before loading slots', async () => {
    const { slotRequests } = await setup({ search: { episodeId: 'upper', workPhaseId: 'removed' } });
    expect(screen.getByRole('alert')).toHaveTextContent(/munkafázis nem található/);
    expect(slotRequests()).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Teljes terv megnyitása' }));
    await screen.findByRole('button', { name: 'Időpont foglalása' });
    expect(slotRequests().length).toBeGreaterThan(0);
  });

  it('uses the linked phase ID for availability and booking when two phases have the same code and title', async () => {
    const { calls, slotRequests } = await setup({ role: 'beutalo_orvos', search: { episodeId: 'upper', workPhaseId: 'w2' } });
    expect(screen.getByRole('button', { name: /Vázpróba/, pressed: true })).toHaveTextContent('60 perc');
    expect(slotRequests()[0].url).toContain('durationMinutes=60');
    fireEvent.click(screen.getByRole('button', { name: 'Időpont foglalása' }));
    expect(calls.every(call => call.method === 'GET')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Lefoglalom' }));
    await screen.findByText(/– lefoglalva/);
    expect(calls.filter(call => call.method !== 'GET')).toEqual([{
      url: '/api/appointments', method: 'POST',
      body: expect.objectContaining({ patientId: 'patient', episodeId: 'upper', workPhaseId: 'w2', timeSlotId: 'slot' }),
    }]);
  });

  it('retains the selected visit on return from the editor', async () => {
    await setup({ role: 'fogpótlástanász' });
    fireEvent.click(screen.getByRole('button', { name: /Vázpróba.*60 perc/, pressed: false }));
    fireEvent.click(screen.getByRole('button', { name: 'Szerkesztés' }));
    fireEvent.click(await screen.findByRole('button', { name: /Vissza az alkalmakhoz/ }));
    await screen.findByRole('button', { name: 'Időpont foglalása' });
    expect(screen.getByRole('button', { name: /Vázpróba/, pressed: true })).toHaveTextContent('60 perc');
  });

  it('re-reads the phase when browsing between links for the same episode', async () => {
    const { navigate } = await setup({ search: { episodeId: 'upper', workPhaseId: 'w1' } });
    expect(screen.getByRole('button', { name: /Vázpróba/, pressed: true })).toHaveTextContent('30 perc');
    await navigate({ episodeId: 'upper', workPhaseId: 'w2' });
    expect(screen.getByRole('button', { name: /Vázpróba/, pressed: true })).toHaveTextContent('60 perc');
  });
});
