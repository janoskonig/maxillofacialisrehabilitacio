import { afterEach,describe,expect,it,vi } from 'vitest';
import { cleanup,fireEvent,render,screen,waitFor,within } from '@testing-library/react';
import { EpisodeStageCard } from '@/components/EpisodeStageCard';
import { PlanValidationPanel } from '@/components/PlanValidationPanel';
import { PatientEpisodeWorkspace } from '@/components/episode-overview/PatientEpisodeWorkspace';
const mocks=vi.hoisted(()=>({router:{push:vi.fn(),replace:vi.fn()},confirm:vi.fn(),registered:vi.fn()}));
vi.mock('next/navigation',()=>({useRouter:()=>mocks.router}));
vi.mock('next/link',()=>({default:({children,prefetch,...props}:any)=><a {...props}>{children}</a>}));
vi.mock('@/lib/auth',()=>({getCurrentUser:async()=>({role:'admin'})}));
vi.mock('@/contexts/ToastContext',()=>({useToast:()=>({confirm:mocks.confirm,showToast:vi.fn()})}));
vi.mock('@/components/PatientHeaderBar',()=>({PatientHeaderBar:()=>null}));
vi.mock('@/components/EpisodeProviderControl',()=>({EpisodeProviderControl:({assignedProviderName}:any)=><p>{assignedProviderName}</p>}));
vi.mock('@/components/EpisodePathwayEditor',()=>({EpisodePathwayEditor:()=>null}));
vi.mock('@/components/PatientEpisodeForm',()=>({PatientEpisodeForm:()=>null}));
vi.mock('@/components/episode-overview/EpisodeClinicalReviewPanel',()=>({EpisodeClinicalReviewPanel:({episodeId,onStateChange}:any)=><section data-testid="clinical-review">{episodeId}<button onClick={()=>onStateChange({dirty:true,saving:false})}>Nem mentett anamnézis</button></section>}));
vi.mock('@/components/OHIP14Section',()=>({OHIP14Section:()=> <p>Életminőség-felmérés</p>}));
vi.mock('@/components/visit-plan/PatientEpisodePlan',()=>({PatientEpisodePlan:({episode}:any)=><section data-testid="visits">{episode.id}</section>}));
vi.mock('@/components/prosthesis-lifecycle/ClinicalEntryForm',()=>({ClinicalEntryForm:({initial}:any)=>{mocks.registered(initial);return <p>Fogpótlás rögzítése az epizódhoz</p>;}}));
const patientId=crypto.randomUUID(),upper=crypto.randomUUID(),lower=crypto.randomUUID(),device=crypto.randomUUID(),planId=crypto.randomUUID();
const episodes=[{id:upper,patientId,status:'open',caseTitle:'Felső végleges',chiefComplaint:'Felső foghiány rehabilitációja',reason:'traumás sérülés',openedAt:'2026-09-01T10:00:00Z',assignedProviderName:'Dr. Felelős'},
  {id:lower,patientId,status:'closed',caseTitle:'Alsó javítás',chiefComplaint:'Alsó lemez törése',reason:'traumás sérülés',openedAt:'2026-08-01T10:00:00Z'}];
const clinical={events:[],closurePreviews:{[upper]:{revision:'b'.repeat(64),earliestDay:'2026-09-01',draftVersion:1}},episodes:episodes.map(e=>({id:e.id})),prostheses:[{id:device,episode_id:upper,jaw:'felso',role:'definitive',origin:'local',label:'Felső lemezes készülék',prosthesis_type:'removable'}],episodeLinks:[{episode_id:upper,prosthesis_id:device}],repairs:[],states:[],
  episodePlans:[{episodeId:upper,jaw:'felso',treatmentPlanUpper:'Felső fogpótlás elkészítése',treatmentPlanLower:'Másik állcsont megőrzött régi szövege',clinicalPlan:{id:planId,version:2,approved:true}}],
  financingEvents:[{id:crypto.randomUUID(),episode_id:upper,plan_version_id:planId,active:true,version:1,effective_on:'2026-09-01',occurred_on:'2026-09-01',mode:'equity',status:'approved',patient_amount:'20000.00',currency:'HUF'}]};
function setup(initialEpisodeId?:string,empty=false,workspace:any=clinical,section:'episode'|'anamnesis'='episode'){
  mocks.confirm.mockResolvedValue(true);
  const fetch=vi.fn(async(url:string)=>new Response(JSON.stringify(url.endsWith('/prosthesis-lifecycle')?(empty?{...workspace,prostheses:[],episodeLinks:[]}:workspace):url.endsWith('/episodes')?{episodes}:url.endsWith('/treatment-plan')?{plan:{...workspace.episodePlans.find((p:any)=>url.includes(p.episodeId)),episodeId:url.split('/')[3],version:2}}:{patient:{id:patientId,nev:'Beteg',kezelesreErkezesIndoka:'traumás sérülés'}}),{status:200}));
  vi.stubGlobal('fetch',fetch);render(<PatientEpisodeWorkspace patientId={patientId} initialEpisodeId={initialEpisodeId} section={section}/>);return fetch;
}
afterEach(()=>{cleanup();vi.unstubAllGlobals();vi.clearAllMocks();window.localStorage.clear();window.history.replaceState(null,'','/');});
describe('Episode overview',()=>{
  it('keeps anamnesis on a separate page with the same selected episode',async()=>{
    setup(upper);fireEvent.click(await screen.findByText(/A kezelés részletei/));await screen.findByRole('region',{name:'A kezelés áttekintése'});
    expect(screen.queryByTestId('clinical-review')).toBeNull();expect(screen.queryByText('Életminőség-felmérés')).toBeNull();
    const nav=within(screen.getByRole('navigation',{name:'Betegkarton fülei'}));
    expect(screen.getByRole('link',{name:/Anamnézis/}).getAttribute('href')).toBe(`/patients/${patientId}/anamnesis?episodeId=${upper}`);
    expect(nav.getByRole('link',{name:/^Kezelés/}).getAttribute('href')).toBe(`/patients/${patientId}/episodes?episodeId=${upper}`);
    expect(nav.queryByRole('link',{name:/^Fogpótlások/})).toBeNull();
  });
  it('shows clinical history and OHIP on Anamnesis without episode, plan or financing forms',async()=>{
    setup(lower,false,clinical,'anamnesis');await screen.findByRole('region',{name:'A vizsgálathoz tartozó kezelés'});
    expect(screen.getByTestId('clinical-review').textContent).toContain(lower);
    expect(screen.getByText('Életminőség-felmérés')).toBeTruthy();expect(screen.getByText(/Lezárt · Indítás/)).toBeTruthy();
    expect(screen.queryByRole('region',{name:'A kezelés áttekintése'})).toBeNull();
    expect(screen.queryByTestId('visits')).toBeNull();expect(screen.queryByRole('region',{name:'Az epizód finanszírozása'})).toBeNull();
    const nav=within(screen.getByRole('navigation',{name:'Betegkarton fülei'}));
    expect(nav.getByRole('link',{name:/Karton/})).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Kezelés kiválasztása'),{target:{value:upper}});
    await waitFor(()=>expect(window.location.pathname).toBe(`/patients/${patientId}/anamnesis`));
    expect(new URLSearchParams(window.location.search).get('episodeId')).toBe(upper);
  });
  it('opens the linked OHIP section on a closed episode even when another episode is open',async()=>{
    window.history.replaceState(null, '', '/patients/'+patientId+'/anamnesis?episodeId='+lower+'&timepoint=T2#section-ohip14');
    setup(lower,false,clinical,'anamnesis');
    const panel=(await screen.findByText('Életminőség-felmérés')).closest('details');
    expect(panel?.open).toBe(true);
    expect((screen.getByLabelText('Kezelés kiválasztása') as HTMLSelectElement).value).toBe(lower);
    fireEvent.change(screen.getByLabelText('Kezelés kiválasztása'),{target:{value:upper}});
    await waitFor(()=>expect(screen.getByTestId('clinical-review').textContent).toContain(upper));
    expect(screen.getByText('Életminőség-felmérés').closest('details')?.open).toBe(false);
  });
  it('protects unsaved anamnesis on episode changes and navigation',async()=>{
    setup(upper,false,clinical,'anamnesis');await screen.findByTestId('clinical-review');
    fireEvent.click(screen.getByRole('button',{name:'Nem mentett anamnézis'}));mocks.confirm.mockResolvedValue(false);
    fireEvent.change(screen.getByLabelText('Kezelés kiválasztása'),{target:{value:lower}});
    await waitFor(()=>expect(mocks.confirm).toHaveBeenCalledTimes(1));
    expect((screen.getByLabelText('Kezelés kiválasztása') as HTMLSelectElement).value).toBe(upper);
    fireEvent.click(screen.getByRole('link',{name:'Kezelési terv megnyitása'}));
    await waitFor(()=>expect(mocks.confirm).toHaveBeenCalledTimes(2));expect(mocks.router.push).not.toHaveBeenCalled();
  });
  it('redirects the old in-page anamnesis bookmark to its separate route',async()=>{
    window.history.replaceState(null,'','/#adatfelulvizsgalat');setup(lower);
    await waitFor(()=>expect(mocks.router.replace).toHaveBeenCalledWith(`/patients/${patientId}/anamnesis?episodeId=${lower}`));
  });
  it.each([['#kezelesi-terv','clinical'],['#finanszirozas','financing']])('opens the exact episode in Treatment Flow for %s', async (hash,section)=>{
    window.history.replaceState(null,'','/'+hash);setup(upper);
    await waitFor(()=>expect(mocks.router.replace).toHaveBeenCalledWith(`/patients/${patientId}/planner?episodeId=${upper}&section=${section}`));
    expect(screen.queryByTestId('visits')).toBeNull();
  });
  it('shows the reason, appliance, clinical plan, funding and responsible doctor together without opening an editor',async()=>{
    setup(upper);await screen.findByRole('region',{name:'A kezelés áttekintése'});
    fireEvent.click(screen.getByRole('button',{name:'Kezeléstervező'}));
    await waitFor(()=>expect(mocks.router.push).toHaveBeenCalledWith(`/patients/${patientId}/planner?episodeId=${upper}`));
    expect(screen.getByText('Felső foghiány rehabilitációja')).toBeTruthy();expect(screen.getByText('Felső lemezes készülék')).toBeTruthy();
    expect(await screen.findByText('Felső fogpótlás elkészítése')).toBeTruthy();expect(screen.queryByText('Másik állcsont megőrzött régi szövege')).toBeNull();
    expect(screen.getByText('Dr. Felelős')).toBeTruthy();expect(within(screen.getByRole('region',{name:'A kezelés finanszírozásának összefoglalója'})).getByText(/Egyedi méltányosság/)).toBeTruthy();
    expect(screen.queryByRole('button',{name:'Klinikai terv szerkesztése'})).toBeNull();
    expect(screen.queryByRole('form',{name:'Finanszírozási változás rögzítése'})).toBeNull();
    expect(screen.queryByLabelText('Felső állcsont kezelési terve')).toBeNull();expect(screen.queryByTestId('visits')).toBeNull();expect(screen.queryByRole('button',{name:'Finanszírozás megadása'})).toBeNull();expect(screen.getByRole('region',{name:'Az epizód finanszírozása'})).toBeTruthy();expect(screen.getByRole('link',{name:'Idővonal és előzmények'}).getAttribute('href')).toBe(`/patients/${patientId}/stages?episodeId=${upper}`);
    expect(within(screen.getByRole('navigation',{name:'Betegkarton fülei'})).getByRole('link',{name:/^Kezelés/}).getAttribute('href')).toContain(`episodeId=${upper}`);
  });
  it('keeps an explicitly chosen closed episode in context and does not silently substitute another episode',async()=>{
    setup(lower);await screen.findByText('Alsó lemez törése');expect(screen.queryByText('Felső fogpótlás elkészítése')).toBeNull();
    expect(screen.queryByRole('button',{name:'Kezeléstervező'})).toBeNull();
    expect((screen.getByLabelText('Kezelés kiválasztása') as HTMLSelectElement).value).toBe(lower);
    expect(screen.getByRole('link',{name:'Idővonal és előzmények'}).getAttribute('href')).toContain(lower);
  });
  it('preserves unsaved context edits while rejecting episode and tab navigation',async()=>{
    setup(upper);fireEvent.click(await screen.findByText(/A kezelés részletei/));await screen.findByText('Felső foghiány rehabilitációja');
    fireEvent.click(screen.getByRole('button',{name:'Panasz és megnevezés szerkesztése'}));
    fireEvent.change(screen.getByLabelText('Aktuális panasz'),{target:{value:'Saját még nem mentett indok'}});mocks.confirm.mockResolvedValue(false);
    fireEvent.change(screen.getByLabelText('Kezelés kiválasztása'),{target:{value:lower}});
    await waitFor(()=>expect(mocks.confirm).toHaveBeenCalledTimes(1));
    expect((screen.getByLabelText('Kezelés kiválasztása') as HTMLSelectElement).value).toBe(upper);
    expect((screen.getByLabelText('Aktuális panasz') as HTMLTextAreaElement).value).toBe('Saját még nem mentett indok');
    fireEvent.click(within(screen.getByRole('navigation',{name:'Betegkarton fülei'})).getByRole('link',{name:/^Karton/}));await waitFor(()=>expect(mocks.confirm).toHaveBeenCalledTimes(2));expect(mocks.router.push).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:'Kezeléstervező'}));await waitFor(()=>expect(mocks.confirm).toHaveBeenCalledTimes(3));expect(mocks.router.push).not.toHaveBeenCalled();
    mocks.confirm.mockResolvedValue(true);fireEvent.change(screen.getByLabelText('Kezelés kiválasztása'),{target:{value:lower}});await screen.findByText('Alsó lemez törése');
  });
  it('adds an appliance to the chosen empty episode using the explicit existing-episode command',async()=>{
    setup(upper,true);await screen.findByText('Még nincs ehhez a kezeléshez kapcsolt fogpótlás.');
    fireEvent.click(screen.getByRole('button',{name:'Fogpótlás megadása'}));
    await waitFor(()=>expect(mocks.router.push).toHaveBeenCalledWith(`/patients/${patientId}/planner?episodeId=${upper}&action=register`));
    expect(mocks.registered).not.toHaveBeenCalled();
  });
  it('allows either jaw for a second device, including a different role on the same jaw',async()=>{
    setup(upper);await screen.findByText('Felső lemezes készülék');
    fireEvent.click(screen.getByRole('button',{name:'Újabb fogpótlás megadása'}));
    await waitFor(()=>expect(mocks.router.push).toHaveBeenCalledWith(`/patients/${patientId}/planner?episodeId=${upper}&action=register`));
    expect(mocks.registered).not.toHaveBeenCalled();
  });
  it('shows both appliances and their independent acceptance progress and allows further fixed devices',async()=>{
    const lowerDevice=crypto.randomUUID();
    setup(upper,false,{...clinical,prostheses:[...clinical.prostheses,{...clinical.prostheses[0],id:lowerDevice,jaw:'also',label:'Alsó készülék'}],episodeLinks:[...clinical.episodeLinks,{episode_id:upper,prosthesis_id:lowerDevice}],events:[{id:crypto.randomUUID(),active:true,episode_id:upper,prosthesis_id:device,kind:'accepted'}]});
    await screen.findByText('Alsó készülék');
    expect(screen.getByText('Folyamatban: Felső klinikailag kész · Alsó még készül')).toBeTruthy();
    expect(screen.getByRole('button',{name:'Újabb fogpótlás megadása'})).toBeTruthy();
    expect(screen.queryByRole('button',{name:'Új kezelés'})).toBeNull();
    fireEvent.click(screen.getByRole('button',{name:'Epizód lezárása'}));
    expect(screen.getByText('Részleges')).toBeTruthy();
    expect(screen.getByText(/félbehagyott vizsgálat/)).toBeTruthy();
    expect(screen.getByLabelText('Lezárás napja').getAttribute('min')).toBe('2026-09-01');
    fireEvent.change(screen.getByLabelText('Miért nem teljesült?'),{target:{value:'other'}});
    expect((screen.getByLabelText('Egyéb indok') as HTMLTextAreaElement).required).toBe(true);
    fireEvent.change(screen.getByLabelText('Alsó készülék'),{target:{value:'yes'}});
    expect(screen.getByText('Teljes')).toBeTruthy();
  });
  it('reports a mismatched episode link instead of displaying an unrelated current episode',async()=>{
    setup(crypto.randomUUID());await screen.findByText(/A hivatkozott kezelés nem található/);expect(screen.queryByRole('region',{name:'A kezelés áttekintése'})).toBeNull();
  });
});

it('requests a treatment on the chart before loading details if several treatments are open',async()=>{
  const fetch=vi.fn().mockResolvedValue(new Response(JSON.stringify({episodes:episodes.map(e=>({...e,status:'open'}))})));
  vi.stubGlobal('fetch',fetch);
  render(<EpisodeStageCard patientId={patientId}/>);
  const choose=await screen.findByRole('link',{name:'Kezelés kiválasztása'});
  expect(choose.getAttribute('href')).toBe('/patients/'+patientId+'/episodes');
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('shows uncertain scheduling approval and rechecks the server without a second approval request',async()=>{
  const plan={issues:[],approvedAt:null,approvable:true};
  const fetch=vi.fn().mockResolvedValueOnce(Response.json(plan))
    .mockRejectedValueOnce(new Error('timeout')).mockResolvedValueOnce(Response.json({...plan,approvedAt:new Date().toISOString()}));
  vi.stubGlobal('fetch',fetch);
  render(<PlanValidationPanel episodeId={upper} signature="first"/>);
  fireEvent.click(await screen.findByRole('button',{name:'Ütemezés jóváhagyása'}));
  await screen.findByRole('alert');
  fireEvent.click(screen.getByRole('button',{name:'Állapot újraellenőrzése'}));
  await screen.findByText('Ütemezés jóváhagyva');
  expect(fetch.mock.calls.filter(call=>call[1]?.method==='POST')).toHaveLength(1);
});

it('shows each saved narrative on the patient dashboard without expanding the episode',async()=>{
  const episode = { ...episodes[0], treatmentPlan: 'Közös leírás', treatmentPlanUpper: 'Felső terv', treatmentPlanLower: 'Alsó terv' };
  const fetch = vi.fn(async (url:string) => Response.json(url.endsWith('/episodes') ? {episodes}
    : url.endsWith(upper) ? {episode} : {}));
  vi.stubGlobal('fetch',fetch);
  render(<EpisodeStageCard dashboard patientId={patientId} episodeId={upper}/>);
  const plan = within(await screen.findByRole('region',{name:'Szöveges kezelési terv'}));
  for (const text of ['Közös leírás','Felső terv','Alsó terv']) expect(plan.getByText(text)).toBeTruthy();
  expect(screen.queryByRole('button',{name:'Kezelés részletei'})).toBeNull();
});
