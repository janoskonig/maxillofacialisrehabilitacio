import '@testing-library/jest-dom/vitest';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { AftercareWorkspace, Prosthesis } from '@/lib/aftercare/model';
import type { TimelineEpisode } from '@/components/TreatmentPlanGantt/types';
import { careWorkspace, prosthesis, timelineEpisode, timelineStep } from '../fixtures/treatment-workspace';
import { TreatmentCareWorkspace } from '@/components/patient-chart/TreatmentCareWorkspace';
import { patientSchema } from '@/lib/types/patient';

const mocks = vi.hoisted(() => ({ router: { push: vi.fn(),replace:vi.fn() }, toast: vi.fn(), confirm: vi.fn(), user: vi.fn(), timeline: [] as TimelineEpisode[] }));
vi.mock('next/navigation', () => ({ useRouter: () => mocks.router, useParams: () => ({ id: 'patient' }),useSearchParams:()=>new URLSearchParams(window.location.search) }));
vi.mock('@/components/TreatmentPlanGantt/useTimelineData', () => ({ useTimelineData: () => ({ episodes: mocks.timeline, meta: null, error: null }) }));
vi.mock('@/components/PatientTreatmentJourney', () => ({
  PatientTreatmentJourney: ({episode,onOpenStep}: {episode:TimelineEpisode; onOpenStep:(step:object)=>void}) => <div data-testid="journey">{episode.episodeId}
    <button onClick={()=>onOpenStep({workPhaseId:'phase',status:'planned'})}>Tervezett lépés</button>
    <button onClick={()=>onOpenStep({appointmentId:'visit',stepCode:'care:visit',status:'booked'})}>Foglalt kontroll</button>
    <button onClick={()=>onOpenStep({appointmentId:'visit',stepCode:'care:visit',status:'completed'})}>Lezajlott kontroll</button>
  </div>
}));
vi.mock('@/components/aftercare/PatientAftercare', () => ({ PatientAftercare: ({ selectedEpisodeId, initialAppointmentId }: { selectedEpisodeId: string; initialAppointmentId?: string }) => <div data-testid="aftercare">{selectedEpisodeId}:{initialAppointmentId}</div> }));
vi.mock('@/components/prosthesis-lifecycle/ProsthesisLifecycle',()=>({ProsthesisLifecycle:({selectedEpisodeId,initialAppointmentId,onStateChange,onOpenLegacyVisit}:any)=><div data-testid="prostheses">{selectedEpisodeId}:{initialAppointmentId}<button onClick={()=>onStateChange({dirty:true,saving:false})}>Nem mentett fogpótlás</button><button onClick={()=>onOpenLegacyVisit('legacy-visit')}>Korábbi vizit megnyitása</button></div>}));
vi.mock('@/lib/auth', () => ({ getCurrentUser: mocks.user }));
vi.mock('@/contexts/ToastContext', () => ({ useToast: () => ({ showToast: mocks.toast, confirm: mocks.confirm }) }));
vi.mock('@/components/layout/AppShell', () => ({ AppShell: ({ children }: { children: ReactNode }) => <main>{children}</main> }));
vi.mock('@/components/PatientHeaderBar', () => ({ PatientHeaderBar: () => <div>Betegfejléc</div> }));
vi.mock('@/components/PatientTabsNav', () => ({ PatientTabsNav: () => <nav>Fülek</nav> }));
vi.mock('@/components/EpisodeTreatmentPlanEditor', () => ({ EpisodeTreatmentPlanEditor: ({ episodeId, onStateChange }: { episodeId: string; onStateChange?: (state: { dirty: boolean; saving: boolean }) => void }) => <div data-testid="clinical-plan">{episodeId}<button onClick={() => onStateChange?.({ dirty: true, saving: false })}>Mark plan unsaved</button></div> }));
vi.mock('@/components/visit-plan/PatientEpisodePlan', () => ({ PatientEpisodePlan: ({ episode, onManageAppointments }: { episode: { id: string }; onManageAppointments: () => void }) => <div data-testid="plan">{episode.id}:workspace<button onClick={()=>onManageAppointments()}>Státusz megnyitása</button></div> }));
vi.mock('@/components/treatment-flow/FlowAppointments', () => ({
  FlowAppointments: ({ episodeId, canPlan, statusAppointmentId, onStatusOpened }: {
    episodeId: string | null; canPlan: boolean; statusAppointmentId?: string; onStatusOpened: () => void;
  }) => <div data-testid="appointments" data-can-plan={canPlan} data-episode={episodeId ?? ''}>
    {episodeId}{statusAppointmentId && <button onClick={onStatusOpened}>{statusAppointmentId}</button>}
  </div>,
}));
vi.mock('@/components/PatientStageStepper', () => ({ PatientStageStepper: ({ episodeId }: { episodeId: string }) => <div data-testid="stage">{episodeId}</div> }));
vi.mock('@/components/PatientStageSelector', () => ({ PatientStageSelector: () => <div>Régi stádiumkezelés</div> }));
vi.mock('@/components/EpisodeRecallPanel', () => ({ EpisodeRecallPanel: ({ episodeId }: { episodeId: string }) => <div data-testid="recall">{episodeId}</div> }));
vi.mock('@/components/PatientQuickTaskBlock', () => ({ PatientQuickTaskBlock: () => <div data-testid="tasks" /> }));
vi.mock('@/components/PatientCareTimeline', () => ({ PatientCareTimeline: () => <div data-testid="timeline" /> }));
vi.mock('@/components/PatientEpisodeForm', () => ({ PatientEpisodeForm: () => <div data-testid="new-episode" /> }));
vi.mock('@/components/EpisodePathwayEditor', () => ({ EpisodePathwayEditor: () => <div /> }));
vi.mock('@/components/EpisodeProviderControl', () => ({ EpisodeProviderControl: () => <div /> }));
vi.mock('@/components/EpisodeObstaclesPanel', () => ({ EpisodeObstaclesPanel: ({ episodeId }: { episodeId: string }) => <div data-testid="obstacles">{episodeId}</div> }));
vi.mock('@/components/ConditionalAppointmentOffers', () => ({ ConditionalAppointmentOffers: () => <div /> }));

async function setup({ embedded = false, deceased = false, stage = 'STAGE_5', prostheses = [], pendingWork = false, appointments = [], episodes = [
  { id: 'upper', caseTitle: 'Felső fogpótlás', status: 'open', reason:'MRONJ' },
  { id: 'lower', caseTitle: 'Alsó fogpótlás', status: 'open' },
] }: { embedded?: boolean; deceased?: boolean; stage?: string; prostheses?: Prosthesis[]; pendingWork?: boolean; appointments?: AftercareWorkspace['appointments']; episodes?: Array<{ id: string; caseTitle: string; status: string; reason?:string }> } = {}) {
  if(window.location.pathname==='/'&&!window.location.search&&episodes.some(e=>e.id==='upper')){
    window.history.replaceState(null,'','/?episodeId=upper'+window.location.hash);
  }
  mocks.user.mockResolvedValue({ role: 'admin' });
  mocks.confirm.mockResolvedValue(true);
  mocks.timeline = episodes.map((ep) => timelineEpisode({ episodeId: ep.id, currentStageCode: stage, steps: pendingWork ? [timelineStep({ status: 'planned' })] : [] }));
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    const data = url.endsWith('/aftercare') ? careWorkspace({ prostheses, appointments }) : url.endsWith('/episodes') ? { episodes }
      : url.endsWith('/stages') ? { timeline: { currentStage: null }, useNewModel: true }
        : { patient: { id: 'patient', nev: 'Tesztbeteg', halalDatum: deceased ? '2026-10-01' : null } };
    return { ok: true, json: async () => data } as Response;
  }));
  await act(async () => {
    render(embedded ? <TreatmentCareWorkspace embedded
      user={{ id: 'user', email: 'tester@example.test', role: 'admin' }}
      patient={patientSchema.parse({ id: 'patient', nev: 'Tesztbeteg', halalDatum: deceased ? '2026-10-01' : null })}
    /> : <TreatmentCareWorkspace />);
  });
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); window.history.replaceState(null, '', '/'); });

describe('Treatment plan and appointments page', () => {
  it('opens appliances within the treatment workspace and preserves the episode in the URL',async()=>{
    await setup();await screen.findByTestId('journey');
    await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Fogpótlások'}));});
    expect(screen.getByTestId('prostheses')).toHaveTextContent('upper:');expect(screen.queryByTestId('plan')).not.toBeInTheDocument();
    expect(new URLSearchParams(window.location.search).get('episodeId')).toBe('upper');expect(new URLSearchParams(window.location.search).get('view')).toBe('prostheses');
    fireEvent.click(screen.getByRole('button',{name:'Nem mentett fogpótlás'}));mocks.confirm.mockResolvedValue(false);
    await act(async()=>{fireEvent.click(screen.getByRole('link',{name:'Kezeléstervező'}));});
    expect(screen.getByTestId('prostheses')).toBeInTheDocument();expect(screen.queryByTestId('plan')).not.toBeInTheDocument();
    expect(mocks.router.push).not.toHaveBeenCalled();
    await act(async()=>{fireEvent.change(screen.getByLabelText('Kezelés kiválasztása'),{target:{value:'lower'}});});
    expect(screen.getByTestId('prostheses')).toHaveTextContent('upper:');
    mocks.confirm.mockResolvedValue(true);
    await act(async()=>{fireEvent.change(screen.getByLabelText('Kezelés kiválasztása'),{target:{value:'lower'}});});
    expect(screen.getByTestId('journey')).toHaveTextContent('lower');
  });
  it('preserves a prosthesis visit link without switching to the legacy care form',async()=>{
    window.history.replaceState(null,'','/?episodeId=lower&view=prostheses&appointmentId=clinical-visit');
    await setup({appointments:[{id:'clinical-visit',episodeId:'lower',startTime:'2026-10-01T10:00:00Z',occurredOn:'2026-10-01',appointmentStatus:'completed',clinician:'Doctor'}]});expect(screen.getByTestId('prostheses')).toHaveTextContent('lower:clinical-visit');expect(screen.queryByTestId('aftercare')).not.toBeInTheDocument();
  });
  it('opens a legacy visit from appliance history on its own episode within the same page',async()=>{
    window.history.replaceState(null,'','/?episodeId=upper&view=prostheses');
    await setup({appointments:[{id:'legacy-visit',episodeId:'lower',startTime:'2026-10-01T10:00:00Z',occurredOn:'2026-10-01',appointmentStatus:'completed',clinician:'Doctor'}]});
    await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Korábbi vizit megnyitása'}));});
    expect(screen.getByTestId('aftercare')).toHaveTextContent('lower:legacy-visit');expect(screen.queryByTestId('prostheses')).not.toBeInTheDocument();
    const query=new URLSearchParams(window.location.search);expect(query.get('episodeId')).toBe('lower');expect(query.get('appointmentId')).toBe('legacy-visit');expect(query.get('view')).toBe('aftercare');
  });
  it('loads the daily overview without mounting secondary workflows', async () => {
    await setup();
    expect(await screen.findByTestId('journey')).toHaveTextContent('upper');
    for (const id of ['appointments', 'recall', 'stage', 'tasks', 'timeline']) expect(screen.queryByTestId(id)).not.toBeInTheDocument();
    expect(screen.queryByText(/Fogalomtár/)).not.toBeInTheDocument();
  });

  it('keeps plan, booking and follow-up on the selected active episode', async () => {
    await setup();
    await screen.findByTestId('journey');
    await act(async () => { fireEvent.change(screen.getByLabelText('Kezelés kiválasztása'), { target: { value: 'lower' } }); });
    expect(screen.getByTestId('journey')).toHaveTextContent('lower');
    expect(screen.getByTestId('obstacles')).toHaveTextContent('lower');
    expect(screen.getByRole('link',{name:/Időpontok és előzmények/})).toHaveAttribute('href','/patients/patient/planner?episodeId=lower&appointments=1');
    expect(screen.queryByTestId('appointments')).toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Kontroll és visszarendelés' })); });
    expect(screen.getByTestId('recall')).toHaveTextContent('lower');
  });

  it('opens planned work and future visits in Treatment Flow but completed controls in aftercare', async () => {
    await setup({ appointments:[{id:'visit',episodeId:'upper',startTime:'2026-10-01T10:00:00Z',occurredOn:'2026-10-01',appointmentStatus:'completed',clinician:'Doctor'}] });
    await act(async()=>fireEvent.click(screen.getByText('Tervezett lépés')));
    expect(mocks.router.push).toHaveBeenLastCalledWith('/patients/patient/planner?episodeId=upper&workPhaseId=phase');
    await act(async()=>fireEvent.click(screen.getByText('Foglalt kontroll')));
    expect(mocks.router.push).toHaveBeenLastCalledWith('/patients/patient/planner?episodeId=upper&appointments=1&statusAppointmentId=visit');
    await act(async()=>fireEvent.click(screen.getByText('Lezajlott kontroll')));
    expect(screen.getByTestId('aftercare')).toHaveTextContent('upper:visit');
    expect(mocks.router.push).toHaveBeenCalledTimes(2);
  });

  it('opens booking for existing profile deep links', async () => {
    window.history.replaceState(null, '', '/#gyors-foglalas');
    await setup();
    expect(mocks.router.replace).toHaveBeenCalledWith('/patients/patient/planner?episodeId=upper&appointments=1');
  });

  it.each([0, 1, 2])('keeps a standalone calendar link in full history with %i episodes after an edit', async count => {
    window.history.replaceState(null, '', '/?statusAppointmentId=standalone#gyors-foglalas');
    await setup({
      episodes: ['upper', 'lower'].slice(0, count).map(id => ({ id, caseTitle: id, status: 'open' })),
      appointments: [{ id: 'standalone', episodeId: null, startTime: '2027-01-21T10:00:00Z', occurredOn: '2027-01-21', appointmentStatus: null, clinician: 'Doctor' }],
    });
    expect(mocks.router.replace).toHaveBeenCalledWith('/patients/patient/planner?appointments=1&statusAppointmentId=standalone');
    vi.mocked(fetch).mockClear();
    await act(async () => { window.dispatchEvent(new CustomEvent('treatment-flow:changed', { detail: { patientId: 'patient', episodeId: null } })); });
    expect(fetch).toHaveBeenCalledWith('/api/patients/patient/aftercare', expect.anything());
    expect(fetch).toHaveBeenCalledWith('/api/patients/patient/episodes', expect.anything());
    expect(screen.queryByTestId('appointments')).toBeNull();
    expect(screen.queryByTestId('plan')).not.toBeInTheDocument();
    if (count) {
      fireEvent.change(screen.getByLabelText('Kezelés kiválasztása'), { target: { value: 'upper' } });
      expect(screen.getByTestId('journey')).toHaveTextContent('upper');
    }
  });

  it.each([0, 2])('allows patient history with %i episodes without auto-selecting a plan', async count => {
    window.history.replaceState(null, '', '/?view=plan#gyors-foglalas');
    await setup({ episodes: ['upper', 'lower'].slice(0, count).map(id => ({ id, caseTitle: id, status: 'open' })) });
    expect(mocks.router.replace).toHaveBeenCalledWith('/patients/patient/planner?appointments=1');
    expect(screen.queryByTestId('appointments')).toBeNull();
    expect(screen.queryByTestId('plan')).not.toBeInTheDocument();
  });

  it('rejects a stale calendar appointment before offering patient booking', async () => {
    window.history.replaceState(null, '', '/?statusAppointmentId=unknown#gyors-foglalas');
    await setup();
    expect(screen.getByRole('alert')).toHaveTextContent('nem található');
    expect(screen.queryByTestId('appointments')).not.toBeInTheDocument();
  });

  it('opens the treatment selected by a waiting-list link', async () => {
    window.history.replaceState(null, '', '/?episodeId=lower#akadalyok');
    await setup();
    expect(await screen.findByTestId('obstacles')).toHaveTextContent('lower');
    expect(screen.getByTestId('journey')).toHaveTextContent('lower');
  });

  it('opens stage changes for an assigned patient group and keeps the selected episode', async () => {
    await setup();
    await screen.findByTestId('journey');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Stádium módosítása' })); });
    expect(screen.getByTestId('stage')).toHaveTextContent('upper');
    expect(screen.getByRole('link',{name:'Kezelés összefoglalója'}).getAttribute('href')).toBe('/patients/patient/episodes?episodeId=upper');
    expect(screen.queryByTestId('new-episode')).not.toBeInTheDocument();
  });

  it('offers a clear start when there is no active treatment', async () => {
    await setup({ episodes: [] });
    expect((await screen.findByRole('link',{name:'Új kezelés indítása'})).getAttribute('href')).toBe('/patients/patient/episodes?new=1');
    expect(screen.queryByTestId('new-episode')).not.toBeInTheDocument();
    expect(screen.queryByTestId('plan')).not.toBeInTheDocument();
  });

  it('preserves the restriction on starting treatment after death', async () => {
    await setup({ deceased: true, episodes: [] });
    await screen.findByText('Az ellátás lezárult.');
    expect(screen.queryByRole('button', { name: 'Új kezelés' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link',{name:'Új kezelés indítása'})).not.toBeInTheDocument();
  });
});


describe('Stage-aware daily view', () => {
  it('opens care first in Gondozás and keeps the selected journey context', async () => {
    await setup({ stage: 'STAGE_7', prostheses: [prosthesis()] });
    expect(screen.getByTestId('aftercare')).toHaveTextContent('upper');
    expect(screen.getByTestId('journey')).toHaveTextContent('upper');
    expect(screen.queryByTestId('plan')).not.toBeInTheDocument();
    expect(screen.getByRole('link',{name:'Kezeléstervező'})).toHaveAttribute('href','/patients/patient/planner?episodeId=upper');
  });
  it('switches after actual delivery even before the stage is updated', async () => {
    await setup({ prostheses: [prosthesis()] });
    expect(screen.getByTestId('aftercare')).toHaveTextContent('upper');
  });
  it('keeps both workflows available when one prosthesis is still being constructed', async () => {
    await setup({ prostheses: [prosthesis(), prosthesis({ id: 'p2', deliveryDate: null })], pendingWork: true });
    expect(screen.getByRole('link',{name:'Kezeléstervező'})).toHaveAttribute('href','/patients/patient/planner?episodeId=upper');
    expect(screen.getByText('Készítés és gondozás párhuzamosan')).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Gondozás / igazítás' })); });
    expect(screen.getByTestId('aftercare')).toHaveTextContent('upper');
  });
  it('keeps a direct care appointment link on its own episode', async () => {
    window.history.replaceState(null, '', '/?view=aftercare&appointmentId=visit');
    await setup({ appointments: [{ id: 'visit', episodeId: 'lower', startTime: '2026-10-01T10:00:00Z', occurredOn: '2026-10-01', appointmentStatus: 'completed', clinician: 'Doctor' }] });
    expect(screen.getByTestId('aftercare')).toHaveTextContent('lower:visit');
    expect(screen.getByTestId('journey')).toHaveTextContent('lower');
  });
  it('never lets an appointment parameter replace an explicitly requested stale episode', async () => {
    window.history.replaceState(null, '', '/?episodeId=gone&view=aftercare&appointmentId=visit');
    await setup({ appointments: [{ id: 'visit', episodeId: 'lower', startTime: '2026-10-01T10:00:00Z', occurredOn: '2026-10-01', appointmentStatus: 'completed', clinician: 'Doctor' }] });
    expect(screen.getByRole('alert')).toHaveTextContent('A hivatkozott kezelés vagy időpont nem található');
    expect(screen.queryByTestId('aftercare')).not.toBeInTheDocument();
    expect(screen.queryByTestId('appointments')).not.toBeInTheDocument();
  });

  it('allows ongoing care for a directly selected closed episode without reopening plan editing', async () => {
    window.history.replaceState(null, '', '/?episodeId=closed&view=aftercare');
    await setup({ stage: 'STAGE_7', episodes: [{ id: 'closed', caseTitle: 'Korábbi fogpótlás', status: 'closed' }] });
    expect(screen.getByTestId('aftercare')).toHaveTextContent('closed');
    expect(screen.queryByRole('link',{name:'Kezeléstervező'})).toBeNull();
    expect(screen.queryByTestId('plan')).not.toBeInTheDocument();
    expect(screen.getByRole('link',{name:'Kezelés összefoglalója'})).toHaveAttribute('href','/patients/patient/episodes?episodeId=closed');
  });
});


it('keeps a generic old care link usable when every episode is closed', async () => {
  window.history.replaceState(null, '', '/?view=aftercare');
  await setup({ stage: 'STAGE_7', episodes: [{ id: 'closed', caseTitle: 'Korábbi fogpótlás', status: 'closed' }] });
  expect(screen.getByTestId('aftercare')).toHaveTextContent('closed');
  expect(screen.getByText('Korábbi kezelés')).toBeInTheDocument();
});


it('allows switching between closed episodes for subsequent care', async () => {
  await setup({ stage: 'STAGE_7', episodes: [
    { id: 'recent', caseTitle: 'Újabb fogpótlás', status: 'closed' },
    { id: 'older', caseTitle: 'Korábbi fogpótlás', status: 'closed' },
  ] });
  await act(async () => { fireEvent.change(screen.getByLabelText('Kezelés kiválasztása'), { target: { value: 'older' } }); });
  expect(screen.getByTestId('aftercare')).toHaveTextContent('older');
  expect(screen.getByTestId('journey')).toHaveTextContent('older');
  expect(screen.getByRole('link', { name: 'Kezelés összefoglalója' })).toBeInTheDocument();
});


it('shows only the episode summary link and routes all work planning to Treatment Flow',async()=>{
  await setup({stage:'STAGE_2'});
  expect(screen.queryByTestId('clinical-plan')).not.toBeInTheDocument();
  expect(screen.queryByTestId('plan')).toBeNull();
  expect(screen.getByRole('link',{name:'Kezeléstervező'})).toHaveAttribute('href','/patients/patient/planner?episodeId=upper');
  expect(screen.getByTestId('journey')).toHaveTextContent('upper');
  expect(screen.getByRole('link',{name:'Kezelés összefoglalója'}).getAttribute('href')).toBe('/patients/patient/episodes?episodeId=upper');
});

it('redirects an old clinical plan link with its exact episode and financing section',async()=>{
  window.history.replaceState(null,'','/?episodeId=lower&plan=1#finanszirozas');
  await setup();
  expect(mocks.router.replace).toHaveBeenCalledWith('/patients/patient/planner?episodeId=lower&section=financing');
  expect(screen.queryByTestId('clinical-plan')).not.toBeInTheDocument();
});

it('requires a choice for multiple open treatments and refuses invalid direct links',async()=>{
  window.history.replaceState(null,'','/?view=plan');
  await setup();
  expect(screen.queryByTestId('plan')).not.toBeInTheDocument();
  await act(async()=>fireEvent.change(screen.getByLabelText('Kezelés kiválasztása'),{target:{value:'lower'}}));
  expect(screen.getByTestId('journey')).toHaveTextContent('lower');
  expect(mocks.router.replace).toHaveBeenCalledWith('/patients/patient/planner?episodeId=lower');
  cleanup();
  window.history.replaceState(null,'','/?episodeId=missing');
  await setup();
  expect(screen.getByRole('alert')).toHaveTextContent('nem található');
  expect(screen.queryByTestId('plan')).not.toBeInTheDocument();
});

it('waits for an explicit choice on a stale episode link even when only one treatment is available', async () => {
  window.history.replaceState(null, '', '/?episodeId=missing#gyors-foglalas');
  await setup({ episodes: [{ id: 'upper', caseTitle: 'Felső fogpótlás', status: 'open' }] });
  expect(screen.getByRole('alert')).toHaveTextContent('nem található');
  expect(screen.queryByTestId('appointments')).not.toBeInTheDocument();
  expect(screen.queryByTestId('plan')).not.toBeInTheDocument();
  fireEvent.change(screen.getByRole('combobox', { name: /Kezelés kiválasztása/ }), { target: { value: 'upper' } });
  expect(screen.getByTestId('journey')).toHaveTextContent('upper');
  expect(new URLSearchParams(location.search).get('episodeId')).toBe('upper');
});

it('limits the appointment drawer to read-only history after care closes on death', async () => {
  window.history.replaceState(null, '', '/#gyors-foglalas');
  await setup({ deceased: true });
  expect(await screen.findByTestId('appointments')).toHaveAttribute('data-can-plan','false');
  expect(screen.queryByRole('button', { name: 'Kontroll és visszarendelés' })).not.toBeInTheDocument();
});

describe('Treatment care embedded in the patient record', () => {
  function lastCareLink() {
    const [href, options] = mocks.router.replace.mock.lastCall!;
    const link = new URL(href, window.location.href);
    expect(options).toEqual({ scroll: false });
    expect(link.pathname).toBe('/patients/patient/view');
    expect(link.searchParams.get('panel')).toBe('care');
    return link;
  }

  it('uses the chart identity, omits the second shell and links to the selected episode and examination', async () => {
    window.history.replaceState(null, '', '/patients/patient/view?panel=care&episodeId=upper#fogpotlasok');
    await setup({ embedded: true, stage: 'STAGE_2' });
    expect(screen.getByTestId('prostheses')).toHaveTextContent('upper:');
    expect(screen.queryByRole('main')).toBeNull();
    expect(screen.queryByText('Betegfejléc')).toBeNull();
    expect(screen.queryByText('Fülek')).toBeNull();
    expect(mocks.user).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalledWith('/api/patients/patient', expect.anything());
    for (const part of ['aftercare', 'episodes', 'stages']) {
      expect(fetch).toHaveBeenCalledWith('/api/patients/patient/' + part, expect.anything());
    }
    expect(screen.getByRole('link', { name: 'Kezelés összefoglalója' })).toHaveAttribute('href', '/patients/patient/view?panel=episodes&episodeId=upper');
    expect(screen.getByRole('link', { name: 'Anamnézis és vizsgálati adatok' })).toHaveAttribute('href', '/patients/patient/view?panel=exam&episodeId=upper');
  });

  it('guards a draft before changing the work view inside the chart', async () => {
    window.history.replaceState(null, '', '/patients/patient/view?panel=care&episodeId=upper&view=prostheses');
    await setup({ embedded: true });
    fireEvent.click(screen.getByRole('button', { name: 'Nem mentett fogpótlás' }));
    mocks.confirm.mockResolvedValueOnce(false);
    const change = () => fireEvent.click(screen.getByRole('button', { name: 'Gondozás / igazítás' }));
    await act(async () => { change(); });
    expect(mocks.confirm).toHaveBeenCalledTimes(1);
    expect(mocks.router.replace).not.toHaveBeenCalled();
    expect(screen.getByTestId('prostheses')).toBeInTheDocument();
    await act(async () => { change(); });
    const link = lastCareLink();
    expect(link.searchParams.get('episodeId')).toBe('upper');
    expect(link.searchParams.get('view')).toBe('aftercare');
    expect(link.hash).toBe('#gondozas');
    expect(screen.getByTestId('aftercare')).toHaveTextContent('upper:');
  });

  it('keeps the original visit in the chart and drops the visit when the user changes episode', async () => {
    window.history.replaceState(null, '', '/patients/patient/view?panel=care&episodeId=upper&view=prostheses');
    await setup({ embedded: true, appointments: [
      { id: 'legacy-visit', episodeId: 'lower', startTime: '2026-10-01T10:00:00Z', occurredOn: '2026-10-01', appointmentStatus: 'completed', clinician: 'Doctor' },
    ] });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Korábbi vizit megnyitása' })); });
    expect(screen.getByTestId('aftercare')).toHaveTextContent('lower:legacy-visit');
    const visit = lastCareLink();
    expect(visit.searchParams.get('episodeId')).toBe('lower');
    expect(visit.searchParams.get('appointmentId')).toBe('legacy-visit');
    expect(visit.searchParams.get('view')).toBe('aftercare');
    expect(visit.hash).toBe('#gondozas');
    await act(async () => { fireEvent.change(screen.getByLabelText('Kezelés kiválasztása'), { target: { value: 'upper' } }); });
    const next = lastCareLink();
    expect(next.searchParams.get('appointmentId')).toBeNull();
    expect(next.searchParams.get('episodeId')).toBe('upper');
    expect(next.searchParams.get('view')).toBe('aftercare');
    expect(next.hash).toBe('#gondozas');
    expect(screen.getByTestId('aftercare')).toHaveTextContent('upper:');
  });

  it.each([
    { id: 'another-patient', role: 'admin', restrictedView: false },
    { id: 'patient', role: 'technikus', restrictedView: false },
    { id: 'patient', role: 'beutalo_orvos', restrictedView: true },
  ] as const)('blocks care requests for a mismatched patient or unauthorized chart ($role)', ({ id, role, restrictedView }) => {
    vi.stubGlobal('fetch', vi.fn());
    render(<TreatmentCareWorkspace embedded user={{ email: 'tester@example.test', role, restrictedView }} patient={patientSchema.parse({ id })} />);
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
    expect(mocks.user).not.toHaveBeenCalled();
  });
});
