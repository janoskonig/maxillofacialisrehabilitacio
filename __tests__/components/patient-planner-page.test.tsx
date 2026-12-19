import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, within, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import PatientPlannerPage from '@/app/patients/[id]/planner/page';
import { ToastProvider } from '@/contexts/ToastContext';

const mocks = vi.hoisted(() => ({ router: { push: vi.fn(), replace: vi.fn() }, user: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => mocks.router }));
vi.mock('@/lib/auth', () => ({ getCurrentUser: mocks.user }));
vi.mock('@/components/layout/AppShell', () => ({
  AppShell: ({ children }: { children: React.ReactNode }) => <main>{children}</main>,
}));
vi.mock('@/components/PatientHeaderBar', () => ({
  PatientHeaderBar: ({ patient }: { patient: { nev: string } }) => <header>Betegkarton · {patient.nev}</header>,
}));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const providerId = '006b0928-ab89-4d02-88bc-4498e13591fe';
const upper = { assignedProviderId: providerId, assignedProviderName: 'Dr. Példa', id: 'upper', patientId: 'patient', caseTitle: 'Felső fogpótlás', status: 'open', openedAt: '2026-12-01', carePathwayId: 'path' };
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

const slots = [
  { id: 'early', startTime: '2027-01-11T12:00:00Z', durationMinutes: 30 },
  { id: 'second', startTime: '2027-01-18T07:30:00Z', durationMinutes: 60 },
  { id: 'later', startTime: '2027-01-25T13:00:00Z', durationMinutes: 60 },
].map(slot => ({ ...slot, dentistUserId: providerId, dentistName: upper.assignedProviderName, slotPurpose: 'work' }));

type Search = { action?: string; section?: string; appointments?: string; statusAppointmentId?: string; slotId?: string; episodeId?: string; appointmentId?: string; workPhaseId?: string; stepCode?: string; pool?: string };
const plan = () => within(screen.getByRole('region', { name: 'Kezelési terv' }));
const selectedVisit = () => plan().getByRole('button', { name: /Vázpróba/, pressed: true });
const openDentition = () => act(async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Fogazati státusz megnyitása' }));
});
function expectReadOnly() {
  expect(screen.getByRole('region', { name: 'Treatment Flow' })).toHaveTextContent('Nincs mentés vagy foglalás.');
  expect(screen.queryByRole('button', { name: /Időpont foglalása|Lefoglalom|Sorozat foglalása|Terv mentése/ })).not.toBeInTheDocument();
}

const page = (searchParams: Search) => <ToastProvider>
  <PatientPlannerPage params={{ id: 'patient' }} searchParams={searchParams} />
</ToastProvider>;

async function setup({ restrictedView = false, role = 'admin', episodes = [upper], deceased = false, search = {}, dentition = {}, states = [], writable = false, board }: {
  board?: { visits: unknown[]; workPhases: unknown[]; unattachedAppointments?: unknown[] };
  restrictedView?: boolean; role?: string | null; episodes?: typeof upper[]; deceased?: boolean; search?: Search; dentition?: Record<string, unknown>; states?: unknown[]; writable?: boolean;
} = {}) {
  vi.setSystemTime(new Date('2027-01-03T08:00:00Z'));
  // Run the same engine locally instead of relying on a browser worker.
  vi.stubGlobal('Worker', undefined);
  mocks.user.mockResolvedValue(role ? { role, restrictedView } : null);
  const calls: { url: string; method: string; headers: Headers }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? 'GET', headers: new Headers(init?.headers) });
    if (url === '/api/appointments' && init?.method === 'POST' && writable) return Response.json({ appointment: { id: 'real' } }, { status: 201 });
    if (url === '/api/patients/patient') return Response.json({
      patient: { id: 'patient', nev: 'Teszt Anna', halalDatum: deceased ? '2026-12-02' : null, ...dentition },
    });
    if (url === '/api/patients/patient/prosthesis-lifecycle') return Response.json({ episodes, prostheses: [], repairs: [] });
    if (url === '/api/patients/patient/episodes') return Response.json({ episodes });
    if (url === '/api/appointments?patientId=patient&appointmentId=linked') {
      return Response.json({ appointments: [{ patientId: 'patient', episodeId: 'upper', id: 'linked' }] });
    }
    if (url.startsWith('/api/appointments?patientId=patient&')) return Response.json({ appointments: [] });
    if (url === '/api/episodes/upper/work-phases') return Response.json({ visits, workPhases: phases, ...board, planRevision: writable ? 'a'.repeat(64) : undefined });
    if (url.endsWith('/treatment-plan')) return Response.json({ plan: { episodeId: 'upper', patientId: 'patient', states } });
    if (url.includes('wip-next-appointments')) return Response.json({ items });
    if (url.includes('slots-for-booking')) {
      const query = new URL(url, 'https://test.local').searchParams;
      if (query.has('slotId')) return Response.json({ slots: query.get('slotId') === 'far' ? [
        { ...slots[0], id: 'far', startTime: '2027-07-12T10:00:00Z', durationMinutes: 10 },
      ] : [] });
      return Response.json({ slots: slots.filter(s => s.durationMinutes >= Number(query.get('durationMinutes'))
        && Date.parse(s.startTime) >= Date.parse(query.get('windowStart')!)) });
    }
    if (url === '/api/patients/patient/tooth-history') return Response.json({ events: [] });
    throw new Error('Unexpected request ' + url);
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
  it('keeps legacy phases and their bookings visible without creating visits, even on a phase deep link', async () => {
    const phase = { ...phases[0], visitId: null };
    const { calls, slotRequests } = await setup({ writable: true, search: { episodeId: 'upper', workPhaseId: 'booked' },
      board: { visits: [], workPhases: [
        { ...phase, id: 'done', customLabel: 'Lenyomat', status: 'completed', appointmentId: 'old' },
        { ...phase, id: 'booked', customLabel: 'Próba', status: 'scheduled', appointmentId: 'next' },
        { ...phase, id: 'open', customLabel: 'Átadás' },
      ], unattachedAppointments: [{ id: 'next', startTime: slots[0].startTime }, { id: 'extra', startTime: slots[1].startTime }] },
    });
    const legacy = within(await screen.findByRole('region', { name: 'Alkalomhoz nem rendelt adatok' }));
    expect(legacy.getByText('Lenyomat').closest('li')).toHaveTextContent('Kész');
    expect(legacy.getByText('Próba').closest('li')).toHaveTextContent('Időpont foglalva');
    expect(legacy.getByText('Próba').closest('li')).toHaveAttribute('aria-current', 'true');
    expect(legacy.getByText('Átadás').closest('li')).toHaveTextContent('Várakozik');
    expect(legacy.getAllByRole('link').map(a => a.getAttribute('href'))).toEqual(['old', 'next', 'extra'].map(
      id => '/patients/patient/planner?episodeId=upper&appointments=1&statusAppointmentId=' + id));
    expect(legacy.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryByText(/Új kezelési terv|még nincs rögzített alkalom/)).not.toBeInTheDocument();
    expect(slotRequests()).toHaveLength(0);
    fireEvent.click(legacy.getByRole('link', { name: /Időpont megnyitása · Próba/ }));
    expect(await screen.findByRole('combobox', { name: 'Időpontok kezelései' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Vissza a tervhez' }));
    expect(legacy.getByText('Próba')).toBeVisible();
    expect(calls.every(call => call.method === 'GET')).toBe(true);
  });

  it('separates unattached bookings from normal visits without hiding the visit list', async () => {
    await setup({ board: { visits, workPhases: phases, unattachedAppointments: [{ id: 'extra' }] } });
    const legacy = within(await screen.findByRole('region', { name: 'Alkalomhoz nem rendelt adatok' }));
    expect(legacy.getByRole('link')).toHaveAttribute('href', '/patients/patient/planner?episodeId=upper&appointments=1&statusAppointmentId=extra');
    expect(legacy.queryByText(/munkafázisok/)).not.toBeInTheDocument();
    expect(selectedVisit()).toBeVisible();
  });

  it('uses the selected episode for both clinical and finance tabs, separate from visit scheduling', async () => {
    const { navigate, calls } = await setup({ search: {episodeId:'upper',section:'clinical'}, episodes:[upper, lower] });
    expect(await screen.findByLabelText('Tervezett ellátás')).toBeEnabled();
    expect(screen.getByRole('link',{name:'Fogpótlás felvétele'})).toHaveAttribute('href','/patients/patient/planner?episodeId=upper&action=register');
    expect(screen.getByRole('link',{name:'Árajánlat és finanszírozás'})).toHaveAttribute('href','/patients/patient/planner?episodeId=upper&section=financing');
    expect(calls.some(c=>c.url.includes('work-phases'))).toBe(false);
    await navigate({episodeId:'upper',section:'financing'});
    expect(screen.queryByLabelText('Tervezett ellátás')).toBeNull();
    expect(screen.getByRole('link',{name:'Alkalmak és ütemezés'})).toHaveAttribute('href','/patients/patient/planner?episodeId=upper');
    expect(calls.every(c=>c.method==='GET')).toBe(true);
  });

  it('loads appointment history directly without fetching the hidden plan, optimizer or slots', async () => {
    const {calls} = await setup({search:{episodeId:'upper',appointments:'1'}});
    expect(await screen.findByRole('combobox', { name: 'Időpontok kezelései' })).toHaveValue('current');
    expect(calls.some(c=>/work-phases|treatment-plan|wip-next-appointments|slots-for-booking/.test(c.url))).toBe(false);
  });

  it('keeps restricted visits read-only even when a plan revision arrives', async () => {
    await setup({restrictedView:true, writable:true, search:{episodeId:'upper',section:'clinical'}});
    expect(await screen.findByText('Csak olvasható')).toBeInTheDocument();
    expect(screen.queryByRole('link',{name:'Klinikai terv'})).toBeNull();
    expect(screen.queryByRole('button',{name:'Szerkesztés'})).toBeNull();
  });

  it('keeps the chart, active episode and selected visit when inspecting appointment history', async () => {
    const { calls } = await setup({ search: { episodeId: 'upper', workPhaseId: 'w2' } });
    expect(screen.queryByRole('region', { name: 'Alkalomhoz nem rendelt adatok' })).not.toBeInTheDocument();
    expect(screen.getByRole('banner')).toHaveTextContent('Betegkarton · Teszt Anna');
    const tabs = within(screen.getByRole('navigation', { name: 'Betegkarton fülei' }));
    expect(tabs.getByRole('link', { current: 'page' })).toHaveAttribute('href', '/patients/patient/planner?episodeId=upper');
    expect(tabs.getByRole('link', { current: 'page' })).toHaveAccessibleName('Kezelési terv és időpont');
    expect(tabs.getAllByRole('link')).toHaveLength(4);
    expect(tabs.getByRole('link', { name: 'Alapadatok' })).toHaveAttribute('href', '/patients/patient/view?episodeId=upper');
    expect(tabs.getByRole('link', { name: 'Anamnézis és vizsgálat' })).toHaveAttribute('href', '/patients/patient/view?panel=exam&episodeId=upper');
    expect(tabs.getByRole('link', { name: 'Dokumentumok' })).toHaveAttribute('href', '/patients/patient/view?panel=documents&episodeId=upper');
    fireEvent.click(screen.getByRole('button', { name: 'Összes időpont és előzmény' }));
    expect(await screen.findByRole('combobox', { name: 'Időpontok kezelései' })).toHaveValue('current');
    fireEvent.click(screen.getByRole('button', { name: 'Vissza a tervhez' }));
    expect(selectedVisit()).toHaveTextContent('60 perc');
    expect(calls.every(call => call.method === 'GET')).toBe(true);
  });

  it('shows recorded findings separately from the scope of each visit without writing to the chart', async () => {
    const { calls } = await setup({ dentition: {
      meglevoFogak: {
        18: { status: 'M' }, 22: { surfaces: { distal: 'filling' }, description: 'Régi tömés' },
        26: { periapical: true }, 36: { base: 'missing' },
      },
      meglevoImplantatumok: { 36: 'Implantátum leírása', 45: '' },
      nemIsmertPoziciokbanImplantatum: true, nemIsmertPoziciokbanImplantatumRészletek: 'Helye ellenőrzendő.',
    } });
    await openDentition();
    expect(screen.getByRole('button', { name: '22 · tömött: disztális', pressed: true })).toHaveAttribute('data-scope', 'true');
    expect(screen.getByText('Régi tömés')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '18 · Hiányzó' })).toHaveAttribute('data-scope', 'false');
    expect(screen.getByRole('button', { name: '26 · Gyökércsúcsi elváltozás' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '45 · Implantátum' })).toBeInTheDocument();
    expect(screen.getByText(/Helye ellenőrzendő/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Betegvizsgálat' })).toHaveAttribute('href', '/patients/patient/view?panel=exam&episodeId=upper&newReview=1#adatfelulvizsgalat');
    fireEvent.click(screen.getByRole('button', { name: 'Vissza' }));
    fireEvent.click(plan().getByRole('button', { name: /Vázpróba.*60 perc/, pressed: false }));
    expect(selectedVisit()).toHaveTextContent('60 perc');
    await openDentition();
    expect(screen.getByRole('button', { name: '36 · Hiányzó · Implantátum', pressed: true })).toHaveAttribute('data-scope', 'true');
    expect(screen.getByText('Implantátum leírása')).toBeInTheDocument();
    expect(calls.every(call => call.method === 'GET')).toBe(true);
  });

  it('retains a verified appointment when going back to the episode', async () => {
    await setup({ search: { episodeId: 'upper', appointmentId: 'linked' } });
    const tabs = within(screen.getByRole('navigation', { name: 'Betegkarton fülei' }));
    expect(tabs.getByRole('link', { name: 'Anamnézis és vizsgálat' })).toHaveAttribute('href', '/patients/patient/view?panel=exam&episodeId=upper&appointmentId=linked');
    expect(tabs.getByRole('link', { current: 'page' })).toHaveAttribute('href', '/patients/patient/planner?episodeId=upper&appointmentId=linked');
    await openDentition();
    expect(screen.getByRole('link', {name:'Betegvizsgálat'})).toHaveAttribute('href','/patients/patient/view?panel=exam&episodeId=upper&appointmentId=linked&newReview=1#adatfelulvizsgalat');
    fireEvent.click(screen.getByRole('button', { name: 'Vissza' }));
    expectReadOnly();
  });

  it('never loads a plan when a linked appointment belongs to a different treatment', async () => {
    const { calls } = await setup({ search: { episodeId: 'lower', appointmentId: 'linked' }, episodes: [upper, lower] });
    expect(screen.getByRole('alert')).toHaveTextContent('másik kezeléshez tartozik');
    expect(calls.some(c => c.url.includes('work-phases') || c.url.includes('slots-for-booking'))).toBe(false);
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
    await openDentition();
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
    await waitFor(() => expect(mocks.router.push).toHaveBeenCalledWith('/patients/patient/planner?episodeId=lower'));
  });

  it('opens the patient chart to start a treatment when no episode is active', async () => {
    const { calls } = await setup({ episodes: [] });
    expect(screen.getByRole('link', { name: 'Kezelések megnyitása' })).toHaveAttribute('href', '/patients/patient/view?panel=episodes');
    expect(calls).toHaveLength(2);
  });

  it('returns to the closed episode with the verified appointment', async () => {
    await setup({ episodes: [{ ...upper, status: 'closed' }], search: { episodeId: 'upper', appointmentId: 'linked' } });
    expect(screen.getByRole('link', { name: 'Kezelések megnyitása' })).toHaveAttribute(
      'href', '/patients/patient/view?panel=episodes&episodeId=upper&appointmentId=linked',
    );
  });

  it('closes a standalone device form into the chart’s episode panel', async () => {
    await setup({ episodes: [], search: { action: 'repair' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Vissza a kezeléstervezőhöz' }));
    expect(mocks.router.replace).toHaveBeenCalledWith('/patients/patient/view?panel=episodes');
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

  it.each([{ workPhaseId: 'removed' }, { stepCode: 'vaz', pool: 'work' }])(
    'waits for explicit recovery from a stale or ambiguous phase link %o before loading slots', async target => {
      const { slotRequests } = await setup({ search: { episodeId: 'upper', ...target } });
      expect(screen.getByRole('alert')).toHaveTextContent(/munkafázis nem található/);
      expect(slotRequests()).toHaveLength(0);
      fireEvent.click(screen.getByRole('button', { name: 'Teljes terv megnyitása' }));
      await screen.findByRole('button', { name: 'Mentett terv', pressed: true });
      expect(slotRequests()).toHaveLength(2);
      expectReadOnly();
    },
  );

  it('reads the whole chain without side effects and selects the linked phase when names and codes repeat', async () => {
    const { calls, slotRequests } = await setup({ role: 'beutalo_orvos', search: { episodeId: 'upper', workPhaseId: 'w2' } });
    expectReadOnly();
    expect(screen.getByRole('button', { name: 'Mentett terv', pressed: true })).toBeVisible();
    expect(selectedVisit()).toHaveTextContent(/60 perc.*Tervezett/);
    expect(plan().getAllByRole('button', { name: /Vázpróba/ })).toHaveLength(2);
    expect(calls.find(c => c.url.endsWith('/work-phases'))?.headers.get('X-Plan-Read-Only')).toBe('1');
    const worklist = calls.find(c => c.url.includes('wip-next-appointments'))!;
    expect(worklist.url).toContain('patientId=patient');
    expect(worklist.url).toContain('readOnly=1');
    const queries = slotRequests().map(c => new URL(c.url, 'https://test.local').searchParams);
    expect(queries.map(q => q.get('durationMinutes'))).toEqual(['1', '1']);
    for (const q of queries) {
      expect(q.get('readOnly')).toBe('1');
      expect(q.get('providerId')).toBe(providerId);
      expect(q.get('pool')).toBe('work');
    }
    expect(calls.every(call => call.method === 'GET')).toBe(true);
  });

  it('books the selected live phase only after confirmation and refreshes the saved plan', async () => {
    const { calls } = await setup({ search: { episodeId: 'upper', workPhaseId: 'w2', slotId: 'second' }, writable: true });
    const button = screen.getByRole('button', { name: 'Időpont foglalása' });
    expect(screen.queryByText('Csak olvasható')).toBeNull();
    fireEvent.click(button);
    const dialog = within(screen.getByRole('dialog', { name: 'Foglalás megerősítése' }));
    expect(dialog.getByText(/Teszt Anna/)).toBeVisible();
    expect(calls.every(call => call.method === 'GET')).toBe(true);
    fireEvent.click(dialog.getByRole('button', { name: 'Lefoglalom' }));
    await screen.findByText(/Időpont lefoglalva/);
    await waitFor(() => expect(calls.filter(call => call.url.endsWith('/work-phases'))).toHaveLength(2));
    const posts = vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(JSON.parse(String(posts[0][1]?.body))).toMatchObject({
      patientId: 'patient', episodeId: 'upper', expectedVisitId: 'v2', workPhaseId: 'w2',
      expectedAppointmentId: null, timeSlotId: 'second', expectedSlot: {
        providerId, startTime: slots[1].startTime, durationMinutes: 60,
      },
    });
  });

  it('offers the exact linked phase and short slot outside the usual page, with no silent substitution on stale links', async () => {
    const search = { episodeId: 'upper', workPhaseId: 'w2', slotId: 'far' };
    const { navigate, calls } = await setup({ search, writable: true });
    expect(selectedVisit()).toHaveTextContent('60 perc');
    fireEvent.click(screen.getByRole('button', { name: 'Időpont foglalása' }));
    expect(screen.getByRole('dialog')).toHaveTextContent('12:00 · 10 perc');
    expect(screen.getByRole('dialog')).toHaveTextContent('60 percből csak 10 percet');
    fireEvent.click(screen.getByRole('button', { name: 'Mégse' }));
    await navigate({ ...search, slotId: 'gone' });
    expect(await screen.findByText(/A megadott idősáv nem érhető el/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Időpont foglalása' })).toBeNull();
    expect(calls.every(call => call.method === 'GET')).toBe(true);
  });

  it('confirms a real proposal and never posts a trial opening', async () => {
    const { calls } = await setup({ search: { episodeId: 'upper', workPhaseId: 'w1' }, writable: true });
    fireEvent.click(screen.getByRole('button', { name: 'Javaslat' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Időpont foglalása' }));
    fireEvent.click(screen.getByRole('button', { name: 'Mégse' }));
    expect(calls.every(call => call.method === 'GET')).toBe(true);
  });

  it('pins real openings to consecutive visits in the draft and resets without sending any requests', async () => {
    const { calls } = await setup({ search: { episodeId: 'upper', workPhaseId: 'w2' } });
    const readCount = calls.length;
    expectReadOnly();
    fireEvent.click(screen.getByRole('button', { name: 'Kézi terv' }));
    const pin = async (label: RegExp) => {
      fireEvent.click(screen.getByRole('button', { name: label }));
      const panel = within(screen.getByRole('region', { name: 'Időpont hozzárendelése' }));
      fireEvent.click(await panel.findByRole('button', { name: /Teszt Anna.*Vázpróba.*Próba/ }));
    };
    await pin(/Szabad hely, .*13:00, 30 perc/);
    expect(selectedVisit()).toHaveTextContent(/30 perc.*13:00.*Kézi/);
    await pin(/Szabad hely, .*08:30, 60 perc/);
    expect(selectedVisit()).toHaveTextContent(/60 perc.*08:30.*Kézi/);
    expect(plan().getAllByRole('button', { name: 'Kézi időpont feloldása' })).toHaveLength(2);
    expectReadOnly();
    fireEvent.click(screen.getByRole('button', { name: 'Alaphelyzet' }));
    expect(plan().queryByRole('button', { name: 'Kézi időpont feloldása' })).not.toBeInTheDocument();
    expect(selectedVisit()).toHaveTextContent(/60 perc.*Tervezett/);
    fireEvent.click(screen.getByRole('button', { name: 'Javaslat' }));
    await waitFor(() => expect(selectedVisit()).toHaveTextContent(/60 perc.*08:30.*Javaslat/));
    expect(screen.getAllByRole('button', { name: /Szabad hely,/ })).toHaveLength(3);
    expect(calls).toHaveLength(readCount);
    expect(calls.every(call => call.method === 'GET')).toBe(true);
  });

  it('recomputes the selected visit after editing its duration and gap locally, then restores the original values', async () => {
    const { calls } = await setup({ role: 'fogpótlástanász' });
    const readCount = calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Javaslat' }));
    fireEvent.click(plan().getByRole('button', { name: /Vázpróba.*60 perc/, pressed: false }));
    await waitFor(() => expect(selectedVisit()).toHaveTextContent(/60 perc.*7 nap szünet.*08:30/));
    fireEvent.click(plan().getByRole('button', { name: 'Szerkesztés' }));
    const editor = within(screen.getByRole('dialog', { name: 'Kezelési terv modellezése' }));
    const minutes = editor.getAllByRole('spinbutton', { name: 'Perc' });
    const gaps = editor.getAllByRole('spinbutton', { name: 'Szünet (nap)' });
    expect(gaps[0]).toBeDisabled();
    fireEvent.change(minutes[1], { target: { value: '45' } });
    fireEvent.change(gaps[1], { target: { value: '14' } });
    fireEvent.click(editor.getByRole('button', { name: 'Terv kipróbálása' }));
    await waitFor(() => expect(selectedVisit()).toHaveTextContent(/45 perc.*14 nap szünet.*14:00/));
    expect(plan().getByRole('button', { name: /Vázpróba.*30 perc/ })).toHaveTextContent('13:00');
    expectReadOnly();
    fireEvent.click(screen.getByRole('button', { name: 'Alaphelyzet' }));
    expect(plan().getByRole('button', { name: /Vázpróba.*60 perc/ })).toHaveTextContent('7 nap szünet');
    expect(calls).toHaveLength(readCount);
    expect(calls.every(call => call.method === 'GET')).toBe(true);
  });

  it('re-reads the phase when browsing between links for the same episode', async () => {
    const { navigate } = await setup({ search: { episodeId: 'upper', workPhaseId: 'w1' } });
    expect(selectedVisit()).toHaveTextContent('30 perc');
    await navigate({ episodeId: 'upper', workPhaseId: 'w2' });
    expect(selectedVisit()).toHaveTextContent('60 perc');
  });
});
