'use client';

import { appointmentDateLabel } from '@/lib/appointment-date-label';
import { AppointmentDateTime } from '@/components/appointments/AppointmentDateTime';
import { useCallback,useEffect,useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowRight,CalendarDays,Plus } from 'lucide-react';
import { getCurrentUser, type AuthUser } from '@/lib/auth';
import { patientPanelHref } from '@/lib/patient-navigation';
import type { Patient,PatientEpisode } from '@/lib/types';
import { repairStatus } from '@/lib/prosthesis-lifecycle/closure';
import type { ClinicalWorkspace } from '@/lib/prosthesis-lifecycle/service';
import type { EpisodeTreatmentPlanRecord } from '@/lib/episode-treatment-plan';
import { episodeDevices,episodeOverviewHref,episodeAnamnesisHref,EPISODE_TRIGGER_LABELS,resolveTreatment,type EpisodeContext } from '@/lib/episode-overview';
import { financingAt,financingSummary,formatFinancingAmount } from '@/lib/episode-financing/model';
import { budapestToday } from '@/lib/aftercare/model';
import { canNavigateAway, useUnsavedNavigation } from '@/hooks/useUnsavedNavigation';
import { useToast } from '@/contexts/ToastContext';
import { PatientHeaderBar } from '@/components/PatientHeaderBar';
import { PatientTabsNav } from '@/components/PatientTabsNav';
import { PatientEpisodeForm } from '@/components/PatientEpisodeForm';
import { EpisodeProviderControl } from '@/components/EpisodeProviderControl';
import { plannerTarget } from '@/lib/prosthesis-lifecycle/flow';
import { EpisodeTreatmentPlanEditor } from '@/components/EpisodeTreatmentPlanEditor';
import { ClinicalEntryForm } from '@/components/prosthesis-lifecycle/ClinicalEntryForm';
import { EpisodeClosure } from './EpisodeClosure';
import { secondaryButton } from '@/components/prosthesis-lifecycle/WorkflowForm';
import { EpisodeContextEditor } from './EpisodeContextEditor';
import { EpisodeSourceReview } from '@/components/EpisodeSourceReview';
import { EpisodeClinicalReviewPanel } from './EpisodeClinicalReviewPanel';
import { OHIP14Section } from '@/components/OHIP14Section';
import { prosthesisTypeLabel } from '@/lib/prosthesis-registration';

async function read<T>(url:string,signal?:AbortSignal):Promise<T>{const response=await fetch(url,{credentials:'include',cache:'no-store',signal});const result=await response.json();if(!response.ok)throw new Error(result.error||'A kezelés adatai nem tölthetők be.');return result;}
const idle={dirty:false,saving:false};
const statusLabel:Record<string,string>={open:'Folyamatban',closed:'Lezárt',paused:'Szünetel'};
const day=(value:string)=>new Intl.DateTimeFormat('hu-HU',{timeZone:'Europe/Budapest',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(value));

type WorkspaceProps = {
  patientId: string;
  initialEpisodeId?: string;
  initialAppointmentId?: string;
  initiallyEditing?: boolean;
  initiallyCreating?: boolean;
  section?: 'episode' | 'anamnesis';
  embedded?: boolean;
  patient?: Patient;
  user?: AuthUser;
};

export function PatientEpisodeWorkspace({
  patientId, initialEpisodeId, initialAppointmentId, initiallyEditing=false, initiallyCreating=false,
  section='episode', embedded=false, patient: chartPatient, user: chartUser,
}: WorkspaceProps){
  const anamnesis=section==='anamnesis';
  const panel=anamnesis?'exam':'episodes';
  const suppliedPatient=embedded&&chartPatient?.id===patientId?chartPatient:undefined;
  const hasPatient=!!suppliedPatient;
  const suppliedRole=embedded?chartUser?.role:undefined;
  const restricted=embedded&&chartUser?.restrictedView;
  const router=useRouter(),{confirm,showToast}=useToast();
  const [headerRevision, setHeaderRevision] = useState(0);
  const [profile,setProfile]=useState<Patient|null>(null),[episodes,setEpisodes]=useState<PatientEpisode[]>([]),[data,setData]=useState<ClinicalWorkspace|null>(null),[role,setRole]=useState('');
  const patient=suppliedPatient??profile;
  const [selected,setSelected]=useState<string|null>(initialEpisodeId??null),[loading,setLoading]=useState(true),[error,setError]=useState('');
  const [creating,setCreating]=useState(initiallyCreating),[clinicalAction,setClinicalAction]=useState<'status'|'repair_result'>('status'),[registering,setRegistering]=useState(false),[registrationDirty,setRegistrationDirty]=useState(false),[registrationSaving,setRegistrationSaving]=useState(false),[planRefresh,setPlanRefresh]=useState(0);
  const [creationState,setCreationState]=useState(idle),[contextState,setContextState]=useState(idle),[clinicalState,setClinicalState]=useState(idle),[records,setRecords]=useState<Record<string,EpisodeTreatmentPlanRecord>>({});
  const [ohipDirty,setOhipDirty]=useState(false);
  const [closureState,setClosureState]=useState(idle);
  const otherDirty=ohipDirty||creationState.dirty||contextState.dirty||clinicalState.dirty||registrationDirty;
  const dirty=otherDirty||closureState.dirty;
  const saving=closureState.saving||creationState.saving||contextState.saving||clinicalState.saving||registrationSaving;
  const canEdit=role==='admin'||role==='fogpótlástanász';
  const [appointmentId,setAppointmentId]=useState(initialAppointmentId);
  const [firstDismissed,setFirstDismissed]=useState(false);
  const [createdEpisodeId,setCreatedEpisodeId]=useState<string>();
  // Explicit links belong to the guided viewer. Its appointment/date selection
  // must not be replaced by a correction of the latest examination.
  const [linkedExam]=useState(()=>{
    if(!embedded||typeof window==='undefined')return false;
    const query=new URLSearchParams(window.location.search);
    return !!query.get('clinicalReviewId')||query.get('newReview')==='1'||!!query.get('timepoint')||
      !!query.get('appointmentId')||window.location.hash==='#section-ohip14';
  });
  const [editContext, setEditContext]=useState(false);
  const {episode:active,issue}=resolveTreatment(episodes,selected,appointmentId,data?.appointments);
  useEffect(()=>{setOhipDirty(false);},[active?.id]);
  useEffect(() => {
    if (!anamnesis || !active?.id || loading) return;
    function openOhip() {
      if (window.location.hash !== '#section-ohip14') return;
      const requested = new URLSearchParams(window.location.search).get('episodeId');
      if (requested && requested !== active?.id) return;
      const ohip = document.getElementById('section-ohip14');
      if (ohip) {
        if (ohip instanceof HTMLDetailsElement) ohip.open = true;
        ohip.scrollIntoView?.({ block: 'start' });
      }
    }
    openOhip();
    window.addEventListener('hashchange', openOhip);
    return () => window.removeEventListener('hashchange', openOhip);
  }, [anamnesis, active?.id, loading]);
  async function navigate(href:string){if(await canLeave())router.push(href);}
  const load=useCallback(async(signal?:AbortSignal)=>{
    const [result,ep,clinical]=await Promise.all([
      hasPatient ? null : read<{patient:Patient}>(`/api/patients/${patientId}`,signal),
      read<{episodes:PatientEpisode[]}>(`/api/patients/${patientId}/episodes`,signal),
      read<ClinicalWorkspace>(`/api/patients/${patientId}/prosthesis-lifecycle`,signal),
    ]);
    if(!signal?.aborted){if(result)setProfile(result.patient);setEpisodes(ep.episodes);setData(clinical);setError('');}
    return clinical;
  },[patientId,hasPatient]);
  useEffect(()=>{
    const controller=new AbortController();
    void(async()=>{try{
      const user=suppliedRole?{role:suppliedRole,restrictedView:restricted}:await getCurrentUser();
      if(controller.signal.aborted)return;
      if(!user){router.push('/login');return;}
      if(!['admin','fogpótlástanász','beutalo_orvos'].includes(user.role)){router.push(`/patients/${patientId}/view`);return;}
      setRole(user.restrictedView ? 'restricted' : user.role);
      await load(controller.signal);
    }catch(e){if(!controller.signal.aborted)setError((e as Error).message);}finally{if(!controller.signal.aborted)setLoading(false);}})();
    return()=>controller.abort();
  },[load,patientId,router,suppliedRole,restricted]);

  useEffect(()=>{setSelected(initialEpisodeId??null);setAppointmentId(initialAppointmentId);},[initialEpisodeId,initialAppointmentId]);
  // The form calls onClose on both cancellation and success. Resolve its final
  // selection once, after onEpisodeCreated has supplied the new episode.
  useEffect(()=>{
    if(embedded&&(createdEpisodeId||initiallyCreating&&!creating)){
      router.replace(patientPanelHref(patientId,panel,createdEpisodeId?
        {episodeId:createdEpisodeId}:{episodeId:selected,appointmentId}));
    }
  },[embedded,initiallyCreating,creating,createdEpisodeId,patientId,panel,selected,appointmentId,router]);
  useEffect(()=>{
    if(anamnesis)return;
    const hash=window.location.hash;
    if(hash!=='#adatfelulvizsgalat'&&!(embedded&&hash==='#section-ohip14'))return;
    const query=new URLSearchParams(window.location.search);
    router.replace(embedded?patientPanelHref(patientId,'exam',{
      episodeId:initialEpisodeId,appointmentId:initialAppointmentId,newReview:query.get('newReview'),
      clinicalReviewId:query.get('clinicalReviewId'),timepoint:query.get('timepoint'),
    },hash):episodeAnamnesisHref(patientId,initialEpisodeId));
  },[anamnesis,embedded,patientId,initialEpisodeId,initialAppointmentId,router]);
  useEffect(() => {
    if (anamnesis || loading || active?.status !== 'open' || patient?.halalDatum || dirty || saving) return;
    const episodeId = active.id;
    function openPlanner() {
      const hash = window.location.hash;
      if (hash === '#adatfelulvizsgalat') return;
      const section = hash === '#finanszirozas' ? 'financing' : 'clinical';
      if (initiallyEditing || hash === '#kezelesi-terv' || hash === '#finanszirozas' || hash === '#kezelesi-alkalmak') {
        const query = new URLSearchParams(window.location.search);
        const schedule = hash === '#kezelesi-alkalmak';
        const workPhaseId = schedule ? query.get('rebookPhase') || undefined : undefined;
        router.replace(plannerTarget(patientId, episodeId, {
          appointmentId, section: schedule ? undefined : section, workPhaseId,
          stepCode: schedule && !workPhaseId ? query.get('rebookStep') || undefined : undefined,
        }));
      }
    }
    openPlanner();
    window.addEventListener('hashchange', openPlanner);
    return () => window.removeEventListener('hashchange', openPlanner);
  }, [active?.id, active?.status, anamnesis, appointmentId, dirty, initiallyEditing, loading, patient?.halalDatum, patientId, router, saving]);
  useUnsavedNavigation({dirty,saving,navigate:href=>router.push(href)});
  useEffect(()=>{
    // Pin the chosen treatment while editing, even if a refresh adds another treatment.
    if(active&&!selected)setSelected(active.id);
  },[active,selected]);
  const recordChanged=useCallback((record:EpisodeTreatmentPlanRecord)=>setRecords(previous=>previous[record.episodeId]===record?previous:{...previous,[record.episodeId]:record}),[]);
  async function canLeave(){
    if(saving)return false;
    if(embedded)return canNavigateAway();
    return !dirty||await confirm('A kezelés módosításai még nincsenek mentve. Elveted őket és továbblépsz?');
  }
  async function choose(id:string){
    if(!await canLeave())return;
    if(embedded){
      // Choosing another episode must clear a previous appointment, review or OHIP target.
      router.replace(patientPanelHref(patientId,panel,{episodeId:id}));
      return;
    }
    setSelected(id);setAppointmentId(undefined);setEditContext(false);setRegistering(false);setRegistrationDirty(false);setContextState(idle);setClinicalState(idle);setCreating(false);setError('');
    window.history.replaceState(null,'',anamnesis?episodeAnamnesisHref(patientId,id):episodeOverviewHref(patientId,id));
  }
  function contextSaved(context:EpisodeContext){setEpisodes(items=>items.map(e=>e.id===active?.id?{...e,...context}:e));}
  async function refreshEpisodes(){try{const result=await read<{episodes:PatientEpisode[]}>(`/api/patients/${patientId}/episodes`);setEpisodes(result.episodes);}catch(e){setError((e as Error).message);}}
  async function register(body:unknown){
    setRegistrationSaving(true);setError('');
    try{const response=await fetch(`/api/patients/${patientId}/prosthesis-lifecycle`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const result=await response.json();if(!response.ok)throw new Error(result.error||'A fogpótlás nem rögzíthető.');await load();
      setRegistering(false);setRegistrationDirty(false);setPlanRefresh(v=>v+1);
      showToast(clinicalAction==='repair_result'?'A javítás eredményét rögzítettük.':'A vizsgálati állapotot rögzítettük. A kezeléstervezőben kiválaszthatod kiindulásként.','success');
    }catch(e){setError((e as Error).message);}finally{setRegistrationSaving(false);}
  }
  async function closeRegistration(){if(registrationSaving)return;if(registrationDirty&&!await confirm('A kitöltött klinikai adatok még nincsenek mentve. Elveted őket?'))return;setRegistering(false);setRegistrationDirty(false);}

  if(loading||createdEpisodeId)return <p role="status" className="p-4">Kezelések betöltése…</p>;
  if(!patient||!data)return <div role="alert" className="rounded-xl border p-4">{error||'A kezelés adatai nem érhetők el.'}<button type="button" className="ml-3 underline" onClick={()=>load().catch(e=>setError(e.message))}>Újrapróbálás</button></div>;
  if(embedded&&(patient.id!==patientId||episodes.some(e=>e.patientId!==patientId)))
    return <p role="alert">A kezelés és a beteg adatai eltérnek.</p>;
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
  const stageUrl=embedded?patientPanelHref(patientId,'care',{episodeId:active?.id,appointmentId}):
    '/patients/'+patientId+'/stages?episodeId='+active?.id;
  const title=(e:PatientEpisode)=>e.caseTitle||e.chiefComplaint||'Kezelés';
  function nextAppointment(id:string, textOnly = false){
    const next=(data?.appointments??[]).filter(a=>a.episodeId===id && a.appointment_status==null && new Date(a.startTime).getTime()>=Date.now())
      .sort((a,b)=>Date.parse(a.startTime)-Date.parse(b.startTime))[0];
    if (!next) return 'Nincs foglalás';
    return textOnly ? appointmentDateLabel(next, 'compact') : <AppointmentDateTime appointment={next} format="compact" />;
  }
  const hasOpen=episodes.some(e=>e.status==='open');
  const allowEdit=canEdit&&!isDeceased&&active?.status==='open'&&!closureState.dirty;
  const clinician=['admin','fogpótlástanász','beutalo_orvos'].includes(role);
  const mayCreate=clinician&&!isDeceased&&!hasOpen;
  const writable=clinician&&active?.status==='open'&&!isDeceased;
  const chartEdit=embedded&&writable&&!linkedExam&&!appointmentId;
  const showCreation=mayCreate&&(creating||embedded&&anamnesis&&!episodes.length&&!issue&&!firstDismissed);
  const planner = plannerTarget(patientId, active?.id, { appointmentId });
  const clinical = plannerTarget(patientId, active?.id, { appointmentId, section: 'clinical' });
  const appointments = plannerTarget(patientId, active?.id, { appointments: '1', statusAppointmentId: appointmentId });



  return <div className="min-w-0 space-y-4 break-words">
    {!embedded&&<><PatientHeaderBar patient={patient} completenessRevision={headerRevision} episodeId={active?.id} currentStage={null} canSeeNextStep={!!active} canAssignDoctor={canEdit}
      onEditDetails={()=>navigate(`/patients/${patientId}/view?tab=torzsadatok${active?`&episodeId=${active.id}`:""}${appointmentId?`&appointmentId=${appointmentId}`:""}`)}
      onGoToScheduling={()=>navigate(appointments)}/>
    <PatientTabsNav patientId={patientId} activeTab={anamnesis?'anamnezis':'epizod'} episodeId={active?.id} appointmentId={appointmentId} onNavigate={navigate}/></>}
    <div className="flex flex-wrap items-center justify-between gap-2">
      {anamnesis&&!embedded&&<h1 className="text-xl font-semibold">Anamnézis és vizsgálat</h1>}
      {!anamnesis&&active&&episodes.length===1&&<h1 className="text-xl font-semibold">{title(active)} · <span className="text-base font-normal">{statusLabel[active.status]}</span></h1>}
      {active&&episodes.length>1&&<label className="min-w-0 flex-auto text-sm font-medium sm:max-w-md">Kezelés kiválasztása
        <select className="mt-1 block min-h-11 w-full rounded-lg border border-slate-300 bg-white p-2 dark:border-slate-700 dark:bg-slate-900"
          value={active.id} disabled={saving} onChange={e=>{void choose(e.target.value);}}>
          {episodes.map(e=><option key={e.id} value={e.id}>{title(e)} · {statusLabel[e.status]} · {embedded ? day(e.openedAt) : e.id.slice(0,8)+' · '+(e.status==='open'?nextAppointment(e.id, true):day(e.openedAt))}</option>)}
        </select>
      </label>}
      {!isDeceased&&!showCreation&&(mayCreate||(!anamnesis&&!embedded))&&<div className="flex flex-wrap gap-2">
        {!embedded&&active?.status==='open'&&<button type="button" className={secondaryButton} disabled={saving}
          onClick={()=>navigate(planner)}>
          <CalendarDays className="h-4 w-4" aria-hidden/>Kezeléstervező
        </button>}
        {mayCreate&&canEdit&&data.prostheses.some(p=>p.delivery_date)&&<button type="button" disabled={saving||dirty||registering} className={secondaryButton} onClick={()=>navigate(plannerTarget(patientId,null,{action:'repair'}))}>Önálló javítás indítása</button>}
        {mayCreate&&<button type="button" disabled={saving||dirty||registering} className={secondaryButton} onClick={()=>setCreating(true)}>
          <Plus className="h-4 w-4"/>Új kezelés
        </button>}
      </div>}
    </div>
    {error&&<p role="alert" className="rounded-xl bg-red-50 p-3 text-sm text-red-800">{error}</p>}
    {showCreation?<div className="rounded-xl border bg-white p-4 dark:border-slate-700 dark:bg-slate-950">
      <PatientEpisodeForm patientId={patientId} embedded onStateChange={setCreationState} onClose={()=>{setCreating(false);setFirstDismissed(true);}}
        onEpisodeCreated={episode=>{
          if(embedded){
            // Wait for the new URL before mounting the exam. Otherwise it reads
            // the old appointment and requests the same records a second time.
            setCreatedEpisodeId(episode.id);
            return;
          }
          setCreating(false);setSelected(episode.id);setAppointmentId(undefined);setRecords({});setEditContext(false);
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
      {!chartEdit && <section aria-label="A vizsgálathoz tartozó kezelés" className="rounded-2xl border border-blue-200 bg-blue-50 p-4 dark:border-blue-900 dark:bg-blue-950/30">
        <p className="text-xs font-medium uppercase tracking-wide text-slate-500">{statusLabel[active.status]} · Indítás: {day(active.openedAt)}</p>
        <h2 className="mt-1 font-semibold">{active.caseTitle||active.chiefComplaint||'Kezelés'}</h2>
        <p className="mt-1 text-sm">{[active.reason,actualReason].filter(Boolean).join(' · ')}</p>
        {!embedded&&<Link className="mt-3 inline-block text-sm font-medium underline" href={active.status==='open'&&!isDeceased?clinical:episodeOverviewHref(patientId,active.id)}>Kezelési terv megnyitása</Link>}
      </section>}
      <EpisodeClinicalReviewPanel key={`clinical-${active.id}`} patientId={patientId} episodeId={active.id} chartEdit={chartEdit} canEdit={writable}
        states={data.states} onStateChange={setClinicalState} onSaved={()=>{if(!embedded)setHeaderRevision(v=>v+1);void refreshEpisodes();}}/>
      {canEdit&&!isDeceased&&<EpisodeSourceReview key={active.id} patientId={patientId} episodeId={active.id}/>}
      {embedded?<section key={'ohip-panel-'+active.id} id="section-ohip14" className="card scroll-mt-24">
        <OHIP14Section patientId={patientId} episodeId={active.id} isViewOnly={!writable} onDirtyChange={setOhipDirty}/>
      </section>:<details key={'ohip-panel-'+active.id} id="section-ohip14" className="scroll-mt-24 rounded-2xl border bg-white p-4 dark:border-slate-700 dark:bg-slate-950"><summary className="cursor-pointer text-sm font-medium">Életminőség-felmérések · OHIP-14</summary><div className="mt-3"><OHIP14Section key={`ohip-${active.id}`} patientId={patientId} episodeId={active.id} isViewOnly={!canEdit} onDirtyChange={setOhipDirty}/></div></details>}

    </>:<>
      {embedded && active.status === 'open' && !isDeceased ? <div className="flex flex-wrap gap-x-4 text-sm font-medium">
        <Link className="py-2 underline" href={stageUrl}>Idővonal és előzmények</Link>
        <Link className="py-2 underline" href={stageUrl+'&view=prostheses'}>Fogpótlások és javítások</Link>
        <Link className="py-2 underline" href={stageUrl+'&view=aftercare'}>Gondozás és igazítás</Link>
      </div> : <div id="kezelesi-terv" className="min-w-0 scroll-mt-24 space-y-4">
        <EpisodeTreatmentPlanEditor key={'plan-'+active.id+'-'+planRefresh} episodeId={active.id}
          canEdit={false} unified planVisible={false} repair={repair} onRecordChange={recordChanged}>
          <div className="flex flex-wrap items-center gap-x-4 text-sm font-medium">
            {active.status==='open'&&!isDeceased && <span>Következő alkalom · {nextAppointment(active.id)}</span>}
            <Link className="py-3 underline" href={stageUrl}>Idővonal és előzmények</Link>
            <Link className="py-3 underline" href={stageUrl+'&view=prostheses'}>Fogpótlások és javítások</Link>
            <Link className="py-3 underline" href={stageUrl+'&view=aftercare'}>Gondozás és igazítás</Link>
            <Link className="py-3 underline" href={active.status==='open'&&!isDeceased?appointments:stageUrl+'#gyors-foglalas'}>Időpontok és előzmények</Link>
          </div>
        </EpisodeTreatmentPlanEditor>
      </div>}
      {(finance?.requiresReview||finance?.event)&&<div aria-label="A kezelés finanszírozásának összefoglalója" role="region" className="rounded-xl border p-3 text-sm">
        {financingSummary(finance)}{finance.event&&<> · Beteg terhe <strong>{formatFinancingAmount(finance.event.patient_amount,finance.event.currency)}</strong></>}
      </div>}
      <EpisodeClosure key={'closure-'+active.id} data={data} patientId={patientId} episodeId={active.id}
        canEdit={canEdit&&!isDeceased&&active.status==='open'} disabled={otherDirty||registering||creationState.saving||contextState.saving}
        onStateChange={setClosureState} onSaved={async()=>{await load();setEditContext(false);}}/>
      <details key={active.id} open={embedded || undefined} id="epizod-szerkesztes"  className="rounded-xl border bg-white p-4 dark:border-slate-700 dark:bg-slate-950">
        <summary className="cursor-pointer py-2 font-semibold">A kezelés részletei · {active.assignedProviderName||'Felelős orvos'}{contextState.dirty||registrationDirty?' · mentésre vár':''}</summary>
        <section aria-label="A kezelés áttekintése" className="mt-4 space-y-3">
          <p className="text-sm">{statusLabel[active.status]} · {day(active.openedAt)}{active.closedAt&&' – '+day(active.closedAt)}</p>
          <p className="whitespace-pre-wrap">{actualReason||'Az aktuális panasz még nincs rögzítve.'}</p>
          <p className="text-sm">{[active.reason,active.triggerType&&EPISODE_TRIGGER_LABELS[active.triggerType]].filter(Boolean).join(' · ')}</p>
          {allowEdit&&(editContext?<EpisodeContextEditor key={'context-'+active.id} episode={active} onSaved={contextSaved} onStateChange={setContextState}/>:
            <button type="button" className={secondaryButton} onClick={()=>setEditContext(true)}>Panasz és megnevezés szerkesztése</button>)}
          <EpisodeProviderControl key={active.id} episodeId={active.id} patientId={patientId} assignedProviderId={active.assignedProviderId??null}
            assignedProviderName={active.assignedProviderName??null} canEdit={allowEdit} onChanged={()=>{void refreshEpisodes();}} compact/>
        </section>
        <section aria-label="A kezeléshez tartozó fogpótlások" className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-950 lg:col-span-2"><h3 className="font-semibold">{repair?'Melyik fogpótlást javítjuk?':devices.length>1?'Milyen fogpótlásokat tervezünk?':'Milyen fogpótlást tervezünk?'}</h3>
          {devices.length?devices.map(p=><article key={p.id} className="mt-3 rounded-xl bg-slate-50 p-3 dark:bg-slate-900"><p className="font-semibold">{p.label}</p><p className="mt-1 text-sm">{p.jaw==='felso'?'Felső':'Alsó'} állcsont · {p.role==='provisional'?'Ideiglenes':p.role==='definitive'?'Végleges':'Szerepe nem ismert'} · {prosthesisTypeLabel(p.prosthesis_type,p.specification??{})}</p><p className="mt-1 text-xs text-slate-500">{p.episode_id!==active.id?'A meglévő készülék javítása':p.origin==='external'?'Máshol készült készülék':p.origin==='local'?'Itt készül / készült':'Eredete nem ismert'}{p.mapping_review_required?' · korábbi megfeleltetés ellenőrizendő':''}</p><Link className="mt-2 inline-block text-xs underline" href={stageUrl + "&view=prostheses"} onClick={e=>{e.preventDefault();void navigate(stageUrl + "&view=prostheses");}}>Készülék és gondozási előzmények</Link></article>):<><p className="mt-3 text-sm text-slate-500">Még nincs ehhez a kezeléshez kapcsolt fogpótlás.</p></>}
          {allowEdit&&<button type="button" className={`${secondaryButton} mt-3`} disabled={dirty||saving||registering} onClick={()=>navigate(plannerTarget(patientId,active.id,{action:'register'}))}><Plus className="h-4 w-4"/>{devices.length?'Újabb fogpótlás megadása':'Fogpótlás megadása'}</button>}
          {allowEdit&&data.prostheses.some(p=>p.delivery_date)&&<button type="button" className={secondaryButton+' mt-3'} disabled={dirty||saving||registering} onClick={()=>navigate(plannerTarget(patientId,active.id,{action:'repair'}))}>Javítás hozzáadása a tervhez</button>}
          {repairCases.map(({repair:r,status})=><article key={r.id} className="mt-3 rounded-xl border p-3 text-sm">
            <h4 className="font-semibold">Javítás · {data.prostheses.find(p=>p.id===r.prosthesis_id)?.label}</h4>
            <p>{r.reason}</p><p>{r.plan}</p>
            <p>{status.label}</p>
            {status.evidence&&<p>{status.evidence}</p>}
          </article>)}
          {allowEdit&&repairCases.some(({status})=>status.editable)&&<button type="button" disabled={dirty||saving||registering} className={secondaryButton+' mt-3'} onClick={()=>{setClinicalAction('repair_result');setRegistering(true);}}>Javítás eredménye</button>}
          {active.status==='open'&&!repair&&devices.some(p=>p.episode_id===active.id)&&<div className="mt-3 rounded-xl bg-blue-50 p-3 text-sm dark:bg-blue-950"><p>Folyamatban: {devices.filter(p=>p.episode_id===active.id).map(p=>`${p.jaw==='felso'?'Felső':'Alsó'} ${(data.events??[]).some(e=>e.active&&e.prosthesis_id===p.id&&e.kind==='accepted')?'klinikailag kész':'még készül'}`).join(' · ')}</p></div>}
          {dirty&&<p className="mt-2 text-xs text-slate-500">Előbb mentsd a kezelés módosításait.</p>}

          <p className="mt-3 text-sm">Kiindulási vizsgálat · {baseline?baseline.occurred_on+' · '+baseline.source:'Nincs a tervhez kapcsolva'}</p>
          {allowEdit&&!baseline&&<button type="button" disabled={dirty||saving||registering} className="mt-2 py-3 text-sm font-medium underline disabled:opacity-40" onClick={()=>{setClinicalAction('status');setRegistering(true);}}>Kiindulási vizsgálat rögzítése</button>}
        </section>
      {registering&&allowEdit&&<ClinicalEntryForm key={`${clinicalAction}-${active.id}`} data={{...data,episodes:data.episodes.filter(e=>e.id===active.id)}} initial={{action:clinicalAction,episodeId:active.id,mode:'assessment'}} onSave={register} onCancel={()=>{void closeRegistration();}} onDirtyChange={setRegistrationDirty} busy={registrationSaving}/>}

        {parent&&<button type="button" className="mt-3 py-3 underline" onClick={()=>choose(parent.id)}>Eredeti kezelés · {title(parent)}</button>}
        {related.filter(e=>e.id!==parent?.id).map(e=><button key={e.id} type="button" className="mt-2 block w-full rounded-xl border p-3 text-left text-sm" onClick={()=>choose(e.id)}>{title(e)} · {statusLabel[e.status]}</button>)}
      </details>
    </>}
  </div>;
}
