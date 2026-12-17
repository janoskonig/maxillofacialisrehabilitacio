'use client';

import { appointmentDateLabel } from '@/lib/appointment-date-label';
import { AppointmentDateTime } from '@/components/appointments/AppointmentDateTime';
import { useCallback,useEffect,useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowRight,CalendarDays,Pencil,Plus } from 'lucide-react';
import { treatmentPlannerHref } from '@/lib/treatment-workspace';
import { getCurrentUser } from '@/lib/auth';
import type { Patient,PatientEpisode } from '@/lib/types';
import { repairStatus } from '@/lib/prosthesis-lifecycle/closure';
import type { ClinicalWorkspace } from '@/lib/prosthesis-lifecycle/service';
import type { EpisodeTreatmentPlanRecord } from '@/lib/episode-treatment-plan';
import { episodeDevices,episodeOverviewHref,episodeAnamnesisHref,EPISODE_TRIGGER_LABELS,resolveTreatment,type EpisodeContext } from '@/lib/episode-overview';
import { financingAt,financingSummary,formatFinancingAmount } from '@/lib/episode-financing/model';
import { budapestToday } from '@/lib/aftercare/model';
import { useUnsavedNavigation } from '@/hooks/useUnsavedNavigation';
import { useToast } from '@/contexts/ToastContext';
import { PatientHeaderBar } from '@/components/PatientHeaderBar';
import { PatientTabsNav } from '@/components/PatientTabsNav';
import { PatientEpisodeForm } from '@/components/PatientEpisodeForm';
import { EpisodeProviderControl } from '@/components/EpisodeProviderControl';
import { EpisodeStepsManager } from '@/components/EpisodeStepsManager';
import { EpisodePathwayEditor } from '@/components/EpisodePathwayEditor';
import { EpisodeTreatmentPlanEditor } from '@/components/EpisodeTreatmentPlanEditor';
import { ClinicalEntryForm } from '@/components/prosthesis-lifecycle/ClinicalEntryForm';
import { EpisodeClosure } from './EpisodeClosure';
import { primaryButton,secondaryButton } from '@/components/prosthesis-lifecycle/WorkflowForm';
import { EpisodeContextEditor } from './EpisodeContextEditor';
import { EpisodeSourceReview } from '@/components/EpisodeSourceReview';
import { EpisodeClinicalReviewPanel } from './EpisodeClinicalReviewPanel';
import { OHIP14Section } from '@/components/OHIP14Section';
import { prosthesisTypeLabel } from '@/lib/prosthesis-registration';

async function read<T>(url:string,signal?:AbortSignal):Promise<T>{const response=await fetch(url,{credentials:'include',cache:'no-store',signal});const result=await response.json();if(!response.ok)throw new Error(result.error||'A kezelés adatai nem tölthetők be.');return result;}
const idle={dirty:false,saving:false};
const statusLabel:Record<string,string>={open:'Folyamatban',closed:'Lezárt',paused:'Szünetel'};
const day=(value:string)=>new Intl.DateTimeFormat('hu-HU',{timeZone:'Europe/Budapest',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(value));

export function PatientEpisodeWorkspace({patientId,initialEpisodeId,initialAppointmentId,initiallyEditing=false,initiallyCreating=false,section='episode'}:{patientId:string;initialEpisodeId?:string;initialAppointmentId?:string;initiallyEditing?:boolean;initiallyCreating?:boolean;section?:'episode'|'anamnesis'}){
  const anamnesis=section==='anamnesis';
  const router=useRouter(),{confirm,showToast}=useToast();
  const [headerRevision, setHeaderRevision] = useState(0);
  const [patient,setPatient]=useState<Patient|null>(null),[episodes,setEpisodes]=useState<PatientEpisode[]>([]),[data,setData]=useState<ClinicalWorkspace|null>(null),[role,setRole]=useState('');
  const [selected,setSelected]=useState<string|null>(initialEpisodeId??null),[loading,setLoading]=useState(true),[error,setError]=useState('');
  const [editing,setEditing]=useState(initiallyEditing),[creating,setCreating]=useState(initiallyCreating),[clinicalAction,setClinicalAction]=useState<'register'|'status'|'repair'|'repair_result'>('register'),[registering,setRegistering]=useState(false),[registrationDirty,setRegistrationDirty]=useState(false),[registrationSaving,setRegistrationSaving]=useState(false),[planRefresh,setPlanRefresh]=useState(0);
  const [creationState,setCreationState]=useState(idle),[contextState,setContextState]=useState(idle),[clinicalState,setClinicalState]=useState(idle),[planState,setPlanState]=useState(idle),[records,setRecords]=useState<Record<string,EpisodeTreatmentPlanRecord>>({});
  const [ohipDirty,setOhipDirty]=useState(false);
  const [closureState,setClosureState]=useState(idle);
  const otherDirty=ohipDirty||creationState.dirty||contextState.dirty||clinicalState.dirty||planState.dirty||registrationDirty;
  const dirty=otherDirty||closureState.dirty;
  const saving=closureState.saving||creationState.saving||contextState.saving||clinicalState.saving||planState.saving||registrationSaving;
  const canEdit=role==='admin'||role==='fogpótlástanász';
  const [appointmentId,setAppointmentId]=useState(initialAppointmentId);
  const [settingsRevision,setSettingsRevision]=useState(0);
  const [editContext, setEditContext]=useState(false);
  const {episode:active,issue}=resolveTreatment(episodes,selected,appointmentId,data?.appointments);
  useEffect(()=>{setOhipDirty(false);},[active?.id]);
  useEffect(() => {
    if (!anamnesis || !active?.id || loading) return;
    function openOhip() {
      if (window.location.hash !== '#section-ohip14') return;
      const requested = new URLSearchParams(window.location.search).get('episodeId');
      if (requested && requested !== active?.id) return;
      const panel = document.querySelector<HTMLDetailsElement>('details#section-ohip14');
      if (panel) {
        panel.open = true;
        panel.scrollIntoView?.({ block: 'start' });
      }
    }
    openOhip();
    window.addEventListener('hashchange', openOhip);
    return () => window.removeEventListener('hashchange', openOhip);
  }, [anamnesis, active?.id, loading]);
  async function navigate(href:string){if(await canLeave())router.push(href);}
  const load=useCallback(async(signal?:AbortSignal)=>{
    const [profile,ep,clinical]=await Promise.all([read<{patient:Patient}>(`/api/patients/${patientId}`,signal),read<{episodes:PatientEpisode[]}>(`/api/patients/${patientId}/episodes`,signal),read<ClinicalWorkspace>(`/api/patients/${patientId}/prosthesis-lifecycle`,signal)]);
    if(!signal?.aborted){setPatient(profile.patient);setEpisodes(ep.episodes);setData(clinical);setError('');}
    return clinical;
  },[patientId]);
  useEffect(()=>{
    const controller=new AbortController();
    void(async()=>{try{const user=await getCurrentUser();if(controller.signal.aborted)return;if(!user){router.push('/login');return;}if(!['admin','fogpótlástanász','beutalo_orvos'].includes(user.role)){router.push(`/patients/${patientId}/view`);return;}setRole(user.role);await load(controller.signal);}catch(e){if(!controller.signal.aborted)setError((e as Error).message);}finally{if(!controller.signal.aborted)setLoading(false);}})();
    return()=>controller.abort();
  },[load,patientId,router]);

  useEffect(()=>{setSelected(initialEpisodeId??null);setAppointmentId(initialAppointmentId);},[initialEpisodeId,initialAppointmentId]);
  useEffect(()=>{if(!anamnesis&&window.location.hash==='#adatfelulvizsgalat')router.replace(episodeAnamnesisHref(patientId,initialEpisodeId));},[anamnesis,patientId,initialEpisodeId,router]);
  useEffect(()=>{const open=()=>{if(initiallyEditing||window.location.hash==='#kezelesi-terv')setEditing(true);};open();window.addEventListener('hashchange',open);return()=>window.removeEventListener('hashchange',open);},[initiallyEditing]);
  useEffect(()=>{
    if(loading||!active?.id||!editing||anamnesis)return;
    const frame=requestAnimationFrame(()=>document.getElementById('kezelesi-terv')?.scrollIntoView?.({block:'start'}));
    return()=>cancelAnimationFrame(frame);
  },[active?.id,loading,editing,anamnesis]);
  useUnsavedNavigation({dirty,saving,navigate:href=>router.push(href)});
  useEffect(()=>{
    // Pin the chosen treatment while editing, even if a refresh adds another treatment.
    if(active&&!selected)setSelected(active.id);
  },[active,selected]);
  const recordChanged=useCallback((record:EpisodeTreatmentPlanRecord)=>setRecords(previous=>previous[record.episodeId]===record?previous:{...previous,[record.episodeId]:record}),[]);
  async function canLeave(){if(saving)return false;return !dirty||await confirm('A kezelés módosításai még nincsenek mentve. Elveted őket és továbblépsz?');}
  async function choose(id:string){
    if(!await canLeave())return;
    setSelected(id);setAppointmentId(undefined);setEditContext(false);setRegistering(false);setRegistrationDirty(false);setContextState(idle);setClinicalState(idle);setPlanState(idle);setEditing(false);setCreating(false);setError('');
    window.history.replaceState(null,'',anamnesis?episodeAnamnesisHref(patientId,id):episodeOverviewHref(patientId,id));
  }
  function contextSaved(context:EpisodeContext){setEpisodes(items=>items.map(e=>e.id===active?.id?{...e,...context}:e));}
  async function refreshEpisodes(){try{const result=await read<{episodes:PatientEpisode[]}>(`/api/patients/${patientId}/episodes`);setEpisodes(result.episodes);}catch(e){setError((e as Error).message);}}
  async function register(body:unknown){
    setRegistrationSaving(true);setError('');
    try{const response=await fetch(`/api/patients/${patientId}/prosthesis-lifecycle`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const result=await response.json();if(!response.ok)throw new Error(result.error||'A fogpótlás nem rögzíthető.');const updated=await load();
      if(clinicalAction==='repair'&&!hasOpen){
        const target=updated.repairs.find(r=>r.id===result.id)?.episode_id;
        if(target){
          setSelected(target);setAppointmentId(undefined);setEditing(false);
          window.history.replaceState(null,'',anamnesis?episodeAnamnesisHref(patientId,target):episodeOverviewHref(patientId,target));
        }
      }
      setRegistering(false);setRegistrationDirty(false);setPlanRefresh(v=>v+1);showToast(clinicalAction==='repair'?'A javítást hozzáadtuk a kezelési tervhez.':clinicalAction==='repair_result'?'A javítás eredményét rögzítettük.':clinicalAction==='register'?'A fogpótlást hozzáadtuk a kezeléshez.':'Vizsgálati állapot rögzítve. A tervnél válaszd ki kiindulásként.','success');}catch(e){setError((e as Error).message);}finally{setRegistrationSaving(false);}
  }
  async function closeRegistration(){if(registrationSaving)return;if(registrationDirty&&!await confirm('A kitöltött klinikai adatok még nincsenek mentve. Elveted őket?'))return;setRegistering(false);setRegistrationDirty(false);}

  if(loading)return <p role="status" className="p-4">Kezelések betöltése…</p>;
  if(!patient||!data)return <div role="alert" className="rounded-xl border p-4">{error||'A kezelés adatai nem érhetők el.'}<button type="button" className="ml-3 underline" onClick={()=>load().catch(e=>setError(e.message))}>Újrapróbálás</button></div>;
  const devices=active?episodeDevices(data,active.id):[];
  const cached=active?records[active.id]:null;
  const plan=cached??data.episodePlans.find(p=>p.episodeId===active?.id);
  const financeState=active?(cached?.financing?.current??financingAt(data.financingEvents.filter(f=>f.episode_id===active.id),budapestToday(),plan?.clinicalPlan?.id??null)):undefined;
  const finance=financeState&&plan?.requiresDeviceReview?{...financeState,requiresReview:true}:financeState;
  const baseline=cached?.states?.find(s=>s.id===plan?.clinicalPlan?.baselineStateId)??data.states.find(s=>s.id===plan?.clinicalPlan?.baselineStateId);
  const episodeRepairs=data.repairs.filter(r=>r.episode_id===active?.id);
  const repairCases=episodeRepairs.map(repair=>({repair,status:repairStatus(repair,data)}));
  const repair=episodeRepairs.length===1&&devices.every(p=>p.episode_id!==active?.id)?episodeRepairs[0]:undefined;
  const parent=episodes.find(e=>e.id===active?.parentEpisodeId);
  const related=active?episodes.filter(e=>e.id!==active.id&&(e.id===active.parentEpisodeId||e.parentEpisodeId===active.id||!!active.parentEpisodeId&&e.parentEpisodeId===active.parentEpisodeId)):[];
  const isDeceased=!!patient.halalDatum;
  const actualReason=active?.chiefComplaint?.trim();
  const stageUrl='/patients/'+patientId+'/stages?episodeId='+active?.id;
  const title=(e:PatientEpisode)=>e.caseTitle||e.chiefComplaint||'Kezelés';
  function nextAppointment(id:string, textOnly = false){
    const next=(data?.appointments??[]).filter(a=>a.episodeId===id && a.appointment_status==null && new Date(a.startTime).getTime()>=Date.now())
      .sort((a,b)=>Date.parse(a.startTime)-Date.parse(b.startTime))[0];
    if (!next) return 'Nincs foglalás';
    return textOnly ? appointmentDateLabel(next, 'compact') : <AppointmentDateTime appointment={next} format="compact" />;
  }
  const hasOpen=episodes.some(e=>e.status==='open');
  const allowEdit=canEdit&&!isDeceased&&active?.status==='open'&&!closureState.dirty;
  const mayCreate=!isDeceased&&!hasOpen;



  return <div className="min-w-0 space-y-4 break-words">
    <PatientHeaderBar patient={patient} completenessRevision={headerRevision} episodeId={active?.id} currentStage={null} canSeeNextStep={!!active} canAssignDoctor={canEdit}
      onEditDetails={()=>navigate(`/patients/${patientId}/view?tab=torzsadatok${active?`&episodeId=${active.id}`:""}${appointmentId?`&appointmentId=${appointmentId}`:""}`)}
      onGoToScheduling={()=>navigate(active?stageUrl+'#gyors-foglalas':'/patients/'+patientId+'/stages#gyors-foglalas')}/>
    <PatientTabsNav patientId={patientId} activeTab={anamnesis?'anamnezis':'epizod'} episodeId={active?.id} appointmentId={appointmentId} onNavigate={navigate}/>
    <div className="flex flex-wrap items-center justify-between gap-2">
      {anamnesis&&<><h1 className="text-xl font-semibold">Anamnézis és vizsgálat</h1></>}
      {!anamnesis&&active&&episodes.length===1&&<h1 className="text-xl font-semibold">{title(active)} · <span className="text-base font-normal">{statusLabel[active.status]}</span></h1>}
      {active&&episodes.length>1&&<label className="min-w-0 flex-auto text-sm font-medium sm:max-w-md">Kezelés kiválasztása
        <select className="mt-1 block min-h-11 w-full rounded-lg border border-slate-300 bg-white p-2 dark:border-slate-700 dark:bg-slate-900"
          value={active.id} disabled={saving} onChange={e=>{void choose(e.target.value);}}>
          {episodes.map(e=><option key={e.id} value={e.id}>{title(e)} · {statusLabel[e.status]} · {e.id.slice(0,8)} · {e.status==='open'?nextAppointment(e.id, true):day(e.openedAt)}</option>)}
        </select>
      </label>}
      {!isDeceased&&(!creating||hasOpen)&&(!anamnesis||mayCreate)&&<div className="flex flex-wrap gap-2">
        {active?.status==='open'&&<button type="button" className={secondaryButton} disabled={saving}
          onClick={()=>navigate(treatmentPlannerHref(patientId,active.id))}>
          <CalendarDays className="h-4 w-4" aria-hidden/>Kezeléstervező
        </button>}
        {active&&allowEdit&&!editing&&<button type="button" className={primaryButton} disabled={saving||registering} onClick={()=>setEditing(true)}>
          <Pencil className="h-4 w-4"/>Terv szerkesztése
        </button>}
        {mayCreate&&canEdit&&data.prostheses.some(p=>p.delivery_date)&&<button type="button" disabled={saving||dirty||registering} className={secondaryButton} onClick={()=>{setClinicalAction('repair');setRegistering(true);}}>Önálló javítás indítása</button>}
        {mayCreate&&<button type="button" disabled={saving||dirty||registering} className={secondaryButton} onClick={()=>setCreating(true)}>
          <Plus className="h-4 w-4"/>Új kezelés
        </button>}
      </div>}
    </div>
    {error&&<p role="alert" className="rounded-xl bg-red-50 p-3 text-sm text-red-800">{error}</p>}
    {mayCreate&&registering&&clinicalAction==='repair'&&<ClinicalEntryForm data={data} initial={{action:'repair',episodeId:null}} onSave={register} onCancel={()=>{void closeRegistration();}} onDirtyChange={setRegistrationDirty} busy={registrationSaving}/>}
    {creating&&mayCreate?<div className="rounded-xl border bg-white p-4 dark:border-slate-700 dark:bg-slate-950">
      <PatientEpisodeForm patientId={patientId} embedded onStateChange={setCreationState} onClose={()=>setCreating(false)}
        onEpisodeCreated={episode=>{
          setCreating(false);setSelected(episode.id);setAppointmentId(undefined);setEditing(true);setRecords({});setEditContext(false);
          setEpisodes(current=>[episode,...current]);
          window.history.replaceState(null,'',anamnesis?episodeAnamnesisHref(patientId,episode.id):episodeOverviewHref(patientId,episode.id));void load().catch(e=>setError(e.message));
        }}/>
    </div>:!active?<section className="space-y-3 rounded-xl border bg-white p-4 dark:border-slate-700 dark:bg-slate-900">
      {issue==='appointment'||issue==='episode'?<p role="alert" className="rounded-xl bg-amber-50 p-3 text-amber-900">
        {issue==='appointment'?'A megadott időpont nem található ennél a betegnél vagy másik kezeléshez tartozik.':'A hivatkozott kezelés nem található ennél a betegnél.'}
      </p>:null}
      <h2 className="font-semibold">{episodes.length?'Melyik kezelést nyitod meg?':'Még nincs kezelés.'}</h2>
      {!episodes.length&&<Link className="inline-block py-3 text-sm underline" href={'/patients/'+patientId+'/view'}>Vissza a kartonhoz</Link>}
      {episodes.map(e=><button type="button" key={e.id} onClick={()=>choose(e.id)} className="flex w-full flex-wrap items-center justify-between gap-2 rounded-xl border p-3 text-left hover:border-teal-700">
        <span className="min-w-0"><span className="font-semibold">{title(e)}</span><span className="block text-sm">{statusLabel[e.status]} · {day(e.openedAt)} · {e.id.slice(0,8)}</span></span>
        {e.status==='open'&&<span className="text-sm">{nextAppointment(e.id)}</span>}
        <ArrowRight className="h-4 w-4"/>
      </button>)}
    </section>:anamnesis?<>
      <section aria-label="A vizsgálathoz tartozó kezelés" className="rounded-2xl border border-blue-200 bg-blue-50 p-4 dark:border-blue-900 dark:bg-blue-950/30">
        <p className="text-xs font-medium uppercase tracking-wide text-slate-500">{statusLabel[active.status]} · Indítás: {day(active.openedAt)}</p>
        <h2 className="mt-1 font-semibold">{active.caseTitle||active.chiefComplaint||'Kezelés'}</h2>
        <p className="mt-1 text-sm">{[active.reason,actualReason].filter(Boolean).join(' · ')}</p>
        <Link className="mt-3 inline-block text-sm font-medium underline" href={episodeOverviewHref(patientId,active.id)} onClick={async e=>{e.preventDefault();if(await canLeave())router.push(episodeOverviewHref(patientId,active.id));}}>Kezelési terv megnyitása</Link>
      </section>
      <EpisodeClinicalReviewPanel key={`clinical-${active.id}`} patientId={patientId} episodeId={active.id} canEdit={active.status==='open'&&!isDeceased&&['admin','fogpótlástanász','beutalo_orvos'].includes(role)} states={data.states} onStateChange={setClinicalState} onSaved={()=>{setHeaderRevision(v=>v+1);void refreshEpisodes();}}/>
      {canEdit&&!isDeceased&&<EpisodeSourceReview key={active.id} patientId={patientId} episodeId={active.id}/>}
      <details key={'ohip-panel-'+active.id} id="section-ohip14" className="scroll-mt-24 rounded-2xl border bg-white p-4 dark:border-slate-700 dark:bg-slate-950"><summary className="cursor-pointer text-sm font-medium">Életminőség-felmérések · OHIP-14</summary><div className="mt-3"><OHIP14Section key={`ohip-${active.id}`} patientId={patientId} episodeId={active.id} isViewOnly={!canEdit} onDirtyChange={setOhipDirty}/></div></details>

    </>:<>
      <div id="kezelesi-terv" className="min-w-0 scroll-mt-24 space-y-4">
        <EpisodeTreatmentPlanEditor key={'plan-'+active.id+'-'+planRefresh} episodeId={active.id}
          canEdit={allowEdit&&!registering} unified planVisible={editing} onClose={()=>setEditing(false)} repair={repair}
          onStateChange={setPlanState} onRecordChange={recordChanged}>
          <div id="kezelesi-alkalmak" className="scroll-mt-24">
            {active.status==='open'&&!isDeceased?<EpisodeStepsManager
              key={'visits-'+active.id} presentation="workspace" episodeId={active.id} patientId={patientId}
              appointmentId={appointmentId} clinicalTreatments={plan?.clinicalPlan?.treatments}
              carePathwayId={active.carePathwayId??null} carePathwayName={active.carePathwayName}
              episodePathways={active.episodePathways}
              assignedProviderId={active.assignedProviderId} assignedProviderName={active.assignedProviderName}
              canEditPalette={allowEdit} refreshTrigger={settingsRevision}
              onManageAppointments={id=>navigate(stageUrl+(id?'&statusAppointmentId='+encodeURIComponent(id):'')+'#gyors-foglalas')}
              settingsPanel={allowEdit?<EpisodePathwayEditor episodeId={active.id} patientId={patientId}
                carePathwayId={active.carePathwayId} carePathwayName={active.carePathwayName} treatmentTypeId={active.treatmentTypeId}
                onSaved={async()=>{await refreshEpisodes();setSettingsRevision(v=>v+1);}} compact/>:undefined}
            />:<p className="rounded-xl border p-4 text-sm">A korábbi alkalmak az ellátási előzményekben láthatók.</p>}
          </div>
          <div className="flex flex-wrap gap-x-4 text-sm font-medium">
            {([['','Idővonal és előzmények'],['&view=prostheses','Fogpótlások és javítások'],['&view=aftercare','Gondozás és igazítás'],['#gyors-foglalas','Időpontok kezelése']] as const).map(([search,label])=>
              <Link key={search} href={stageUrl+search} onClick={e=>{e.preventDefault();void navigate(stageUrl+search);}} className="py-3 underline underline-offset-4">{label}</Link>)}
          </div>
        </EpisodeTreatmentPlanEditor>
      </div>
      {(finance?.requiresReview||finance?.event)&&<div aria-label="A kezelés finanszírozásának összefoglalója" role="region" className="rounded-xl border p-3 text-sm">
        {financingSummary(finance)}{finance.event&&<> · Beteg terhe <strong>{formatFinancingAmount(finance.event.patient_amount,finance.event.currency)}</strong></>}
      </div>}
      <EpisodeClosure key={'closure-'+active.id} data={data} patientId={patientId} episodeId={active.id}
        canEdit={canEdit&&!isDeceased&&active.status==='open'} disabled={otherDirty||registering||creationState.saving||contextState.saving||planState.saving}
        onStateChange={setClosureState} onSaved={async()=>{await load();setEditing(false);setEditContext(false);}}/>
      <details key={active.id} id="epizod-szerkesztes"  className="rounded-xl border bg-white p-4 dark:border-slate-700 dark:bg-slate-950">
        <summary className="cursor-pointer py-2 font-semibold">A kezelés részletei · {active.assignedProviderName||'Felelős orvos'}{contextState.dirty||registrationDirty?' · mentésre vár':''}</summary>
        <section aria-label="A kezelés áttekintése" className="mt-4 space-y-3">
          <p className="text-sm">{statusLabel[active.status]} · {day(active.openedAt)}{active.closedAt&&' – '+day(active.closedAt)}</p>
          <p className="whitespace-pre-wrap">{actualReason||'Az aktuális panasz még nincs rögzítve.'}</p>
          <p className="text-sm">{[active.reason,active.triggerType&&EPISODE_TRIGGER_LABELS[active.triggerType]].filter(Boolean).join(' · ')}</p>
          {allowEdit&&(editContext?<EpisodeContextEditor key={'context-'+active.id} episode={active} onSaved={contextSaved} onStateChange={setContextState}/>:
            <button type="button" className={secondaryButton} onClick={()=>setEditContext(true)}>Panasz és megnevezés szerkesztése</button>)}
          <EpisodeProviderControl key={active.id} episodeId={active.id} patientId={patientId} assignedProviderId={active.assignedProviderId??null}
            assignedProviderName={active.assignedProviderName??null} canEdit={allowEdit} onChanged={()=>{void refreshEpisodes();setSettingsRevision(v=>v+1);}} compact/>
          <Link className="inline-block py-3 text-sm font-medium underline" href={episodeAnamnesisHref(patientId,active.id)} onClick={e=>{e.preventDefault();void navigate(episodeAnamnesisHref(patientId,active.id));}}>Anamnézis és vizsgálat</Link>
        </section>
        <section aria-label="A kezeléshez tartozó fogpótlások" className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-950 lg:col-span-2"><h3 className="font-semibold">{repair?'Melyik fogpótlást javítjuk?':devices.length>1?'Milyen fogpótlásokat tervezünk?':'Milyen fogpótlást tervezünk?'}</h3>
          {devices.length?devices.map(p=><article key={p.id} className="mt-3 rounded-xl bg-slate-50 p-3 dark:bg-slate-900"><p className="font-semibold">{p.label}</p><p className="mt-1 text-sm">{p.jaw==='felso'?'Felső':'Alsó'} állcsont · {p.role==='provisional'?'Ideiglenes':p.role==='definitive'?'Végleges':'Szerepe nem ismert'} · {prosthesisTypeLabel(p.prosthesis_type,p.specification??{})}</p><p className="mt-1 text-xs text-slate-500">{p.episode_id!==active.id?'A meglévő készülék javítása':p.origin==='external'?'Máshol készült készülék':p.origin==='local'?'Itt készül / készült':'Eredete nem ismert'}{p.mapping_review_required?' · korábbi megfeleltetés ellenőrizendő':''}</p><Link className="mt-2 inline-block text-xs underline" href={stageUrl + "&view=prostheses"} onClick={e=>{e.preventDefault();void navigate(stageUrl + "&view=prostheses");}}>Készülék és gondozási előzmények</Link></article>):<><p className="mt-3 text-sm text-slate-500">Még nincs ehhez a kezeléshez kapcsolt fogpótlás.</p></>}
          {allowEdit&&<button type="button" className={`${secondaryButton} mt-3`} disabled={dirty||saving||registering} onClick={()=>{setClinicalAction('register');setRegistering(true);}}><Plus className="h-4 w-4"/>{devices.length?'Újabb fogpótlás megadása':'Fogpótlás megadása'}</button>}
          {allowEdit&&data.prostheses.some(p=>p.delivery_date)&&<button type="button" className={secondaryButton+' mt-3'} disabled={dirty||saving||registering} onClick={()=>{setClinicalAction('repair');setRegistering(true);}}>Javítás hozzáadása a tervhez</button>}
          {repairCases.map(({repair:r,status})=><article key={r.id} className="mt-3 rounded-xl border p-3 text-sm">
            <h4 className="font-semibold">Javítás · {data.prostheses.find(p=>p.id===r.prosthesis_id)?.label}</h4>
            <p>{r.reason}</p><p>{r.plan}</p>
            <p>{status.label}</p>
            {status.evidence&&<p>{status.evidence}</p>}
          </article>)}
          {allowEdit&&repairCases.some(({status})=>status.editable)&&<button type="button" disabled={dirty||saving||registering} className={secondaryButton+' mt-3'} onClick={()=>{setClinicalAction('repair_result');setRegistering(true);}}>Javítás eredménye</button>}
          {active.status==='open'&&!repair&&devices.some(p=>p.episode_id===active.id)&&<div className="mt-3 rounded-xl bg-blue-50 p-3 text-sm dark:bg-blue-950"><p>Folyamatban: {devices.filter(p=>p.episode_id===active.id).map(p=>`${p.jaw==='felso'?'Felső':'Alsó'} ${(data.events??[]).some(e=>e.active&&e.prosthesis_id===p.id&&e.kind==='accepted')?'klinikailag kész':'még készül'}`).join(' · ')}</p></div>}
          {dirty&&<p className="mt-2 text-xs text-slate-500">Előbb mentsd a kezelés vagy a terv módosításait.</p>}

          <p className="mt-3 text-sm">Kiindulási vizsgálat · {baseline?baseline.occurred_on+' · '+baseline.source:'Nincs a tervhez kapcsolva'}</p>
          {allowEdit&&!baseline&&<button type="button" disabled={dirty||saving||registering} className="mt-2 py-3 text-sm font-medium underline disabled:opacity-40" onClick={()=>{setClinicalAction('status');setRegistering(true);}}>Kiindulási vizsgálat rögzítése</button>}
        </section>
      {registering&&allowEdit&&<ClinicalEntryForm key={`${clinicalAction}-${active.id}`} data={{...data,episodes:data.episodes.filter(e=>e.id===active.id)}} initial={clinicalAction==='register'?{action:'register',episodeId:active.id,episodeMode:'existing',origin:'local'}:{action:clinicalAction,episodeId:active.id,mode:'assessment'}} onSave={register} onCancel={()=>{void closeRegistration();}} onDirtyChange={setRegistrationDirty} busy={registrationSaving}/>}

        {parent&&<button type="button" className="mt-3 py-3 underline" onClick={()=>choose(parent.id)}>Eredeti kezelés · {title(parent)}</button>}
        {related.filter(e=>e.id!==parent?.id).map(e=><button key={e.id} type="button" className="mt-2 block w-full rounded-xl border p-3 text-left text-sm" onClick={()=>choose(e.id)}>{title(e)} · {statusLabel[e.status]}</button>)}
      </details>
    </>}
  </div>;
}
