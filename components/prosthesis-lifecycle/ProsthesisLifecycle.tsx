'use client';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { episodeDevices,episodeOverviewHref } from '@/lib/episode-overview';
import { CalendarCheck, Layers, Plus, Wrench } from 'lucide-react';
import { ProsthesisOverview } from './ProsthesisOverview';
import { budapestToday } from '@/lib/aftercare/model';
import { editablePhase, isFlowDeviceAction, plannerTarget } from '@/lib/prosthesis-lifecycle/flow';
import { repairStatus } from '@/lib/prosthesis-lifecycle/closure';
import type { ClinicalWorkspace } from '@/lib/prosthesis-lifecycle/service';
import { ACTION_LABELS, ClinicalEntryForm } from './ClinicalEntryForm';
import { StatusComparison } from './StatusComparison';
import { useToast } from '@/contexts/ToastContext';
import { HistoricalAppointmentForm } from '@/components/HistoricalAppointmentForm';
import { FINANCING_MODES,FINANCING_STATUSES } from '@/lib/episode-financing/model';
import type { EpisodeClinicalReview,EpisodeClinicalWorkspace } from '@/lib/episode-clinical/model';
const control='rounded border px-3 py-2 text-sm hover:bg-blue-50 dark:hover:bg-gray-800';
const kindLabels:Record<string,string>={episode_clinical_reviewed:'Klinikai adatok felülvizsgálata',episode_context_updated:'Kezelés adatainak pontosítása',financing_changed:'Finanszírozási döntés',registered:'Nyilvántartásba vétel',mapping_reviewed:'Megfeleltetés',goal_set:'Pótlási cél',lab_completed:'Labor elkészült',accepted:'Klinikailag elfogadva',delivered:'Átadás',in_use:'Használatban',retired:'Használat megszűnt',visit:'Vizit',status:'Státusz',plan_approved:'Jóváhagyott terv',plan_draft:'Tervtervezet',repair_opened:'Javítás indítása',repair_completed:'Javítás lezárása',remake_decided:'Újrakészítés',work_linked:'Munka kapcsolása',episode_closed:'Fogpótlás készítésének lezárása',followup_booked:'Kontroll foglalása'};
const day=(v:unknown)=>v && String(v).includes('T')?new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Budapest'}).format(new Date(String(v))):String(v??'').slice(0,10);
async function request(url:string,body?:unknown) {
  const res=await fetch(url,{method:body?'POST':'GET',headers:body?{'Content-Type':'application/json'}:{},body:body?JSON.stringify(body):undefined,cache:'no-store'});
  const value=await res.json();if(!res.ok)throw new Error(value.error||'A művelet nem sikerült');return value;
}
export function ProsthesisLifecycle({patientId,initialAppointmentId,selectedEpisodeId,embedded=false,onStateChange,onSaved,onOpenLegacyVisit,canPlan=false,onPlan}:{patientId:string;initialAppointmentId?:string;selectedEpisodeId?:string;embedded?:boolean;onStateChange?:(state:{dirty:boolean;saving:boolean})=>void;onSaved?:()=>void;canPlan?:boolean;onPlan?:(href:string)=>void;onOpenLegacyVisit?:(appointmentId:string)=>void}) {
  const {confirm}=useToast();
  const [entryDirty,setEntryDirty]=useState(false),[nextDeviceId,setNextDeviceId]=useState<string|null>(null);
  const [data,setData]=useState<ClinicalWorkspace|null>(null),[error,setError]=useState(''),[message,setMessage]=useState(''),[busy,setBusy]=useState(false);
  const [entry,setEntry]=useState<Record<string,any>|null>(initialAppointmentId?{action:'visit',appointmentId:initialAppointmentId}:null),[view,setView]=useState('devices');
  const [historical,setHistorical]=useState(false);
  const [allDevices,setAllDevices]=useState(false);
  const url=`/api/patients/${patientId}/prosthesis-lifecycle`;
  const load=useCallback(async()=>{const result:ClinicalWorkspace=await request(url);setData(result);return result;},[url]);
  useEffect(()=>{load().catch(e=>setError(e.message));},[load]);
  useEffect(()=>{onStateChange?.({dirty:entryDirty,saving:busy});},[entryDirty,busy,onStateChange]);
  useEffect(()=>()=>onStateChange?.({dirty:false,saving:false}),[onStateChange]);
  async function save(body:unknown) {
    setBusy(true);setError('');setMessage('');
    try {const result=await request(url,body);
      await load();
      setEntry(null);setEntryDirty(false);setNextDeviceId((body as any).action==='register'?result.id:null);
      setMessage((body as any).action==='register'?'A korábbi fogpótlást felvettük a nyilvántartásba.':'Az ellátási adatokat elmentettük.');
      onSaved?.();}
    catch(e){setError((e as Error).message);}finally{setBusy(false);}
  }
  async function closeEntry(){if(busy)return false;if(entryDirty&&!await confirm('A kitöltött adatok még nincsenek mentve. Elveted őket?'))return false;setEntry(null);setEntryDirty(false);return true;}
  const selectedOpen = data?.episodes.find(e => e.id === selectedEpisodeId && e.status === 'open');
  async function open(value: Record<string,any>) {
    if (busy) return;
    if (isFlowDeviceAction(value.action) && !value.historical) {
      if (!canPlan || !onPlan) return;
      const episodeId = value.episodeId ?? selectedOpen?.id;
      onPlan(plannerTarget(patientId, episodeId, {
        action: value.action, prosthesisId: value.prosthesisId,
        repairCaseId: value.repairCaseId, workPhaseId: value.workPhaseId,
      }));
      return;
    }
    if (!await closeEntry()) return;
    const initial = selectedOpen && ['status','repair_result','visit'].includes(value.action) ? { episodeId:selectedOpen.id } : {};
    setHistorical(false);
    setEntry({...initial,...value});
    setError('');setMessage('');setNextDeviceId(null);
    requestAnimationFrame(()=>document.getElementById('clinical-entry')?.scrollIntoView?.({block:'start',behavior:'smooth'}));
  }
  if (!data) return <div role={error?'alert':'status'}>{error||'Fogpótlások betöltése…'}{error&&<button className="ml-3 underline" onClick={()=>load().catch(e=>setError(e.message))}>Újrapróbálás</button>}</div>;
  const active=data.events.filter(e=>e.active), today=budapestToday();
  const pName=(id:string)=>data.prostheses.find(p=>p.id===id)?.label??id;
  const repairs=data.repairs.map(repair=>({repair,status:repairStatus(repair,data)}));
  const openEpisode=(id:string)=>data.episodes.some(e=>e.id===id&&e.status==='open');
  const editableWork=(work:ClinicalWorkspace['work'][number])=>canPlan&&editablePhase(work)&&openEpisode(work.episode_id)&&
    (!work.repair_case_id||repairs.some(({repair,status})=>repair.id===work.repair_case_id&&status.editable));
  return <div className="min-w-0 w-full space-y-5">
    <div className="flex flex-wrap items-start justify-between gap-4"><div>{embedded?<h2 className="text-lg font-semibold">Fogpótlások és gondozási előzmények</h2>:<h1 className="text-2xl font-semibold tracking-tight">Fogpótlások és gondozás</h1>}<p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{data.patientName} · készüléknyilvántartás és gondozási előzmények</p></div><div className="flex flex-wrap gap-2">
      <button type="button" className={control} onClick={()=>open({action:'register',historical:true,origin:'external',episodeId:null})}>Korábbi fogpótlás felvétele</button>
      {canPlan&&selectedOpen&&<button type="button" onClick={()=>open({action:'register'})} className="inline-flex items-center gap-2 rounded-xl bg-blue-700 px-4 py-2.5 text-sm font-medium text-white"><Plus className="h-4 w-4"/>Új fogpótlás tervezése</button>}</div></div>
    {!embedded&&<p className="text-sm text-slate-500">Az aktuális panasz, a terv és a finanszírozás a <Link className="font-medium underline" href={episodeOverviewHref(patientId,selectedEpisodeId)}>Kezelések</Link> fülön látható együtt.</p>}
    {!entry&&<section aria-label="Gyakori feladatok" className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-950"><h2 className="text-sm font-semibold">Mit szeretnél rögzíteni?</h2><div className="mt-3 grid gap-2 sm:grid-cols-3">{[
      {action:'visit',title:'Megtörtént ellátás',hint:'Próba, elkészítés vagy kontroll.',icon:CalendarCheck,needsDevice:true},
      {action:'status',title:'Vizsgálati állapot',hint:'A ténylegesen megfigyelt fogazat.',icon:Layers,needsDevice:false},
      {action:'repair',title:'Javítás indítása',hint:'Javítás hozzáadása a kezelési tervhez.',icon:Wrench,needsDevice:true},
    ].filter(item=>canPlan||item.action!=='repair').map(item=><button key={item.action} type="button" disabled={item.needsDevice&&!data.prostheses.length} onClick={()=>open({action:item.action})} className="flex gap-3 rounded-xl border border-slate-200 p-3 text-left hover:border-blue-400 disabled:opacity-40 dark:border-slate-700"><item.icon className="mt-0.5 h-5 w-5 shrink-0 text-blue-700"/><span><span className="block text-sm font-semibold">{item.title}</span><span className="mt-1 block text-xs text-slate-500">{item.hint}</span></span></button>)}</div>{!data.prostheses.length&&<p className="mt-3 text-xs text-slate-500">Ellátáshoz és javításhoz először vedd fel az érintett fogpótlást.</p>}</section>}
    {error&&<div role="alert" className="rounded border border-red-300 bg-red-50 text-red-800 p-3">{error}</div>}
    {message&&<div role="status" className="rounded-xl bg-teal-50 p-4 text-sm text-teal-900 dark:bg-teal-950 dark:text-teal-200"><p>{message}</p>{nextDeviceId&&<div className="mt-3 flex flex-wrap gap-3"><button type="button" className="font-semibold underline" onClick={()=>open({action:'status',episodeId:data.prostheses.find(p=>p.id===nextDeviceId)?.episode_id})}>Vizsgálat rögzítése</button><Link className="font-semibold underline" href={episodeOverviewHref(patientId,data.prostheses.find(p=>p.id===nextDeviceId)?.episode_id,'plan')}>Kezelési terv kitöltése</Link></div>}</div>}
    {(data.conflicts.length>0||data.closureReview.length>0)&&<div className="rounded border border-amber-300 bg-amber-50 text-amber-900 p-3"><strong>Felülvizsgálat szükséges</strong>{data.conflicts.map((c,i)=><p key={i}>Státuszeltérés: {c.position}, {c.layer}; státusz: {c.stateId}. Dokumentáljon megerősített vizsgálatot vagy forráskorrekciót.</p>)}{data.closureReview.map(id=><p key={id}>A kezelés lezárása óta megváltozott ez a bejegyzés · {id}. A lezárási történet megmaradt.</p>)}</div>}
    <details className="rounded-xl border border-slate-200 bg-white px-4 py-3 dark:border-slate-700 dark:bg-slate-950"><summary className="cursor-pointer text-sm font-medium text-slate-600 dark:text-slate-300">További dokumentálási műveletek</summary><div className="mt-3 flex flex-wrap gap-2">{['milestone','set_goal','work','remake'].filter(action=>action==='milestone'||canPlan&&(!!selectedOpen||action==='remake')).map(action=><button className={control} key={action} onClick={()=>open({action})}>{ACTION_LABELS[action]}</button>)}<button className={control} type="button" onClick={async()=>{if(await closeEntry())setHistorical(v=>!v);}}>Korábbi megtörtént időpont felvétele</button></div></details>
    {historical&&<HistoricalAppointmentForm patientId={patientId} onCancel={()=>setHistorical(false)}
      onLinked={async()=>{await load();setHistorical(false);setMessage('A meglévő időpontot a kezelési lépéshez rendeltük.');}}
      onSaved={async (id,status)=>{await load();setHistorical(false);if(status==='unsuccessful'){setMessage('A sikertelen próbát és az indokot rögzítettük.');return;}open({action:'visit',appointmentId:id});setMessage('A korábbi időpont elkészült. Az elvégzett munkát alább kapcsolhatja hozzá.');}}/>}
    {entry&&<div id="clinical-entry" className="scroll-mt-24"><ClinicalEntryForm key={JSON.stringify(entry)} data={data} initial={entry} historyOnly={!!entry.historical} onSave={save} onCancel={()=>{void closeEntry();}} onDirtyChange={setEntryDirty} busy={busy}/></div>}
    <nav aria-label="Fogpótlás nézetek" className="space-y-2">
      <div className="flex flex-wrap gap-1 rounded-xl bg-slate-100 p-1 dark:bg-slate-900">{Object.entries({devices:'Fogpótlások',visits:'Ellátások',repairs:'Javítások',tasks:'Kontrollok'}).map(([id,label])=><button key={id} type="button" onClick={()=>setView(id)} aria-current={view===id?'page':undefined} className={`rounded-lg px-3 py-2 text-sm ${view===id?'bg-white font-semibold text-blue-800 shadow-sm dark:bg-slate-700 dark:text-blue-100':'text-slate-500'}`}>{label}</button>)}</div>
      <details className="text-sm" open={['status','events','packages'].includes(view)}><summary className="cursor-pointer text-slate-500">Státusz, előzmények és dokumentumok</summary><div className="mt-2 flex flex-wrap gap-2">{Object.entries({status:'Grafikus státusz',events:'Klinikai idővonal',packages:'Belső archívum'}).map(([id,label])=><button key={id} type="button" onClick={()=>setView(id)} aria-current={view===id?'page':undefined} className={`${control} ${view===id?'bg-blue-50 font-semibold text-blue-800 dark:bg-blue-950 dark:text-blue-100':''}`}>{label}</button>)}</div></details>
    </nav>
    {view==='devices'&&<>{selectedEpisodeId&&<label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={allDevices} onChange={e=>setAllDevices(e.target.checked)}/>Más kezelések fogpótlásai is</label>}<ProsthesisOverview canPlan={canPlan} canRegister={canPlan&&!!selectedOpen} episodeScoped={!!selectedEpisodeId&&!allDevices} data={selectedEpisodeId&&!allDevices?{...data,prostheses:episodeDevices(data,selectedEpisodeId)}:data} patientId={patientId} onAction={open}/></>}
    {view!=='devices'&&<p className="text-xs text-slate-500">Itt a beteg összes kezeléséhez tartozó fogpótlások és gondozási események láthatók.</p>}
    {view==='visits'&&<section className="space-y-3"><h2 className="font-semibold text-lg">Vizitek</h2><p className="text-sm">Dokumentált alkalmak: {active.filter(e=>e.kind==='visit').length+data.legacyEncounters.length} · Mért klinikai idő: {active.filter(e=>e.kind==='visit').reduce((sum,e)=>sum+(e.payload.command.clinicalMinutes??0),0)+data.legacyEncounters.reduce((sum,e)=>sum+(e.clinical_minutes??0),0)} perc. A közös vizit egyszer számít.</p>{data.legacyEncounters.map(e=><article key={e.id} className="rounded border p-4"><strong>{e.occurred_on} · korábbi gondozási dokumentáció · {e.clinical_minutes??'Nem mért'} perc</strong><p>{e.links.map((l:any)=>pName(l.prosthesisId)).join(', ')} · {e.note}</p><Link className="underline text-sm" href={`/patients/${patientId}/stages?view=aftercare&appointmentId=${e.appointment_id}#gondozas`} onClick={onOpenLegacyVisit?click=>{click.preventDefault();onOpenLegacyVisit(e.appointment_id);}:undefined}>Eredeti vizitdokumentáció</Link></article>)}{active.filter(e=>e.kind==='visit').map(e=><article key={e.id} className="rounded border p-4"><strong>{day(e.occurred_on)} · {e.payload.command.clinician} · {e.payload.command.clinicalMinutes??'Nem mért'} perc</strong>{e.payload.command.links.map((l:any,i:number)=><p key={i}>{pName(l.prosthesisId)} · {l.phase==='construction'?'Készítés':l.phase==='repair'?'Javítás':'Gondozás'} · {l.activity} · {l.outcome}: {l.result}</p>)}<p className="text-xs">Rögzítve: {new Date(e.recorded_at).toLocaleString('hu-HU')} · {e.recorder}</p>{openEpisode(e.episode_id)&&<button className="underline text-sm" onClick={()=>open({...e.payload.command,episodeId:e.episode_id,requestKey:crypto.randomUUID(),supersedesId:e.id})}>Korrekció új változattal</button>}</article>)}
      <h2 className="font-semibold text-lg">Konkrét munkák</h2>{data.work.map(w=><article key={w.id} className="border rounded p-3"><strong>{w.custom_label||w.work_phase_code}</strong> · {w.status}<p>{w.clinical_scope==='episode'?'A teljes kezeléshez tartozó munka':w.prosthesis_ids.length?w.prosthesis_ids.map(pName).join(', '):'Fogpótláshoz kapcsolás ellenőrzendő'}</p><p className="text-sm">Kifejezett előfeltételek: {w.requires_phase_ids.length||'nincs'}</p>{editableWork(w)&&<button className="underline text-sm" onClick={()=>open({action:'work',workPhaseId:w.id,episodeId:w.episode_id,label:w.custom_label||w.work_phase_code,scope:w.clinical_scope==='episode'?'episode':'prosthesis',prosthesisIds:w.prosthesis_ids,requiresPhaseIds:w.requires_phase_ids,repairCaseId:w.repair_case_id??undefined})}>Kapcsolatok szerkesztése</button>}</article>)}</section>}
    {view==='repairs'&&<section className="space-y-3">
      {repairs.map(({repair:r,status})=><article key={r.id} className="space-y-2 rounded border p-4">
        <h2 className="font-semibold">{pName(r.prosthesis_id)} · {r.reason}</h2>
        {r.plan&&<p className="whitespace-pre-wrap">{r.plan}</p>}
        {r.episode_id&&<Link className="inline-block py-3 font-medium underline" href={episodeOverviewHref(patientId,r.episode_id,status.editable?'plan':undefined)}>Javítási terv és alkalmak</Link>}
        <p>{status.label}</p>
        {status.evidence&&<p>{status.evidence}</p>}
        <p>Kiindulási státusz · {data.states.find(s=>s.id===r.baseline_state_id)?.occurred_on??'Nincs megadva'}</p>
        {r.laboratory_tasks.map((task:string,i:number)=><p key={i}>Labor: {task}</p>)}
        {r.documents.map((id:string)=><p key={id}>Dokumentum: {data.documents.find(d=>d.id===id)?.filename??id}</p>)}
        {status.editable&&<div className="flex flex-wrap gap-4">
          <button className="underline" onClick={()=>open({action:'repair_result',episodeId:r.episode_id,repairCaseId:r.id})}>Lezárás eredménnyel</button>
          {canPlan&&<button className="underline" onClick={()=>open({action:'remake',episodeId:r.episode_id,prosthesisId:r.prosthesis_id,repairCaseId:r.id})}>Váltás teljes újrakészítésre</button>}
          {canPlan&&<button className="underline" onClick={()=>open({action:'work',episodeId:r.episode_id,repairCaseId:r.id,prosthesisIds:[r.prosthesis_id]})}>Javítási munkafázis</button>}
        </div>}
      </article>)}
    </section>}
    {view==='tasks'&&<section className="space-y-3">{data.tasks.map(t=><article key={t.id} className={`border rounded p-3 ${!t.completed&&t.due_on<today?'border-red-300 bg-red-50 text-red-900':''}`}><strong>{t.due_on} · {t.purpose}</strong><p>{pName(t.prosthesis_id)} · {t.completed?'Teljesült':t.due_on<today?'Lejárt':'Esedékes'} · {t.slot_secured?'Időpont foglalva':'Időpont szükséges'}</p><p className="text-xs">Forrás: {t.source_day} · {t.source_event_id}</p>{!t.completed&&<button className="underline" onClick={()=>open({action:'book_task',taskId:t.id,appointmentId:t.appointment_id})}>Időponthoz kapcsolás</button>}</article>)}<p className="text-sm">Közös időponthoz több kontroll kapcsolható. Teljesülést csak a vizitben, feladatonként dokumentált eredmény rögzít.</p></section>}
    {view==='status'&&<StatusComparison data={data}/>}
    {view==='events'&&<section className="space-y-3">{data.events.map(e=><article id={`event-${e.id}`} key={e.id} className={`rounded border p-3 ${e.active?'':'opacity-60'}`}><h2 className="font-semibold">{day(e.occurred_on)}{e.time_precision==='exact'?` · ${new Date(e.occurred_at).toLocaleTimeString('hu-HU')}`:' (nap pontosság)'} · {kindLabels[e.kind]??e.kind}</h2>{e.prosthesis_id&&<p>{pName(e.prosthesis_id)}</p>}<p>{e.note}</p><p className="text-sm">Forrás: {e.source}; rögzítette: {e.recorder}, {new Date(e.recorded_at).toLocaleString('hu-HU')}</p><p className="text-xs break-all">{e.id}{e.supersedes_id&&` · korrigált esemény: ${e.supersedes_id}`}{!e.active&&' · korábbi változat'}</p>{e.active&&(!e.episode_id||openEpisode(e.episode_id))&&['visit','status','lab_completed','accepted','delivered','in_use','retired'].includes(e.kind)&&<button className="underline text-sm" onClick={()=>open({...e.payload.command,episodeId:e.episode_id,requestKey:crypto.randomUUID(),supersedesId:e.id,localTime:e.occurred_at?new Date(new Date(e.occurred_at).getTime()-new Date(e.occurred_at).getTimezoneOffset()*60000).toISOString().slice(0,16):''})}>Korrekció</button>}</article>)}</section>}
    {view==='packages'&&<><Link className="btn-primary inline-flex min-h-11 items-center" href={`/patients/${patientId}/view?tab=adminisztracio&neak=1${selectedEpisodeId?'&episodeId='+selectedEpisodeId:''}`}>NEAK-kérelem összeállítása</Link><ClinicalPackageForm data={data} patientId={patientId} onSaved={async()=>{await load();}}/></>}
  </div>;
}
function ClinicalPackageForm({data,patientId,onSaved}:{data:ClinicalWorkspace;patientId:string;onSaved:()=>Promise<void>}) {
  const [planId,setPlanId]=useState(''),[stateId,setStateId]=useState(''),[devices,setDevices]=useState<string[]>([]),[docs,setDocs]=useState<string[]>([]),[supplement,setSupplement]=useState('');
  const [financingId,setFinancingId]=useState('');
  const [clinicalReviewId,setClinicalReviewId]=useState(''),[clinicalReviews,setClinicalReviews]=useState<EpisodeClinicalReview[]>([]);
  const [requestKey,setRequestKey]=useState(()=>crypto.randomUUID()),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const plan=data.plans.find(p=>p.id===planId), input='block w-full border rounded p-2 dark:bg-gray-900';
  const clinicalEpisodeId=plan?.episode_id;
  useEffect(()=>{let active=true;setClinicalReviewId('');setClinicalReviews([]);if(clinicalEpisodeId)void request(`/api/patients/${patientId}/episodes/${clinicalEpisodeId}/clinical`).then((w:EpisodeClinicalWorkspace)=>{if(active)setClinicalReviews(w.history);}).catch(e=>{if(active)setError(e.message);});return()=>{active=false;};},[patientId,clinicalEpisodeId]);
  async function issue() {
    if (!plan)return;setBusy(true);setError('');
    try {await request(`/api/patients/${patientId}/prosthesis-lifecycle/packages`,{requestKey,episodeId:plan.episode_id,planVersionId:planId,statusStateId:stateId,prosthesisIds:devices,documentIds:docs,financingEventId:financingId||null,...(clinicalReviewId?{clinicalReviewId}:{}),supplementsId:supplement||null});setRequestKey(crypto.randomUUID());await onSaved();}
    catch(e){setError((e as Error).message);}finally{setBusy(false);}
  }
  return <section className="space-y-4 border rounded-xl p-4"><h2 className="text-lg font-semibold">Belső archívum</h2><p className="text-sm">A belső másolat a teljes klinikai adatfelvételt és technikai adatokat is tartalmazhat. A NEAK-nak szánt iratokat a Dokumentumok fülön állíthatja össze.</p>
    {error&&<p role="alert" className="text-red-700">{error}</p>}
    <label>Tervverzió<select className={input} value={planId} onChange={e=>{setPlanId(e.target.value);setDevices([]);setFinancingId('');}}><option value="">Jóváhagyott terv kiválasztása</option>{data.plans.filter(p=>p.approved).map(p=><option key={p.id} value={p.id}>{data.episodes.find(e=>e.id===p.episode_id)?.case_title||'Kezelés'} · {p.version}. változat · {p.content.description.slice(0,80)}{data.plans.some(v=>v.episode_id===p.episode_id&&v.version>p.version)?' · korábbi változat':''}</option>)}</select></label>
    <label>Finanszírozási döntés a csomagban<select className={input} value={financingId} onChange={e=>setFinancingId(e.target.value)}><option value="">Kiadás napján hatályos állapot · hiányzó adat külön jelölve</option>{(data.financingEvents??[]).filter(e=>e.active&&e.episode_id===plan?.episode_id&&(!e.plan_version_id||e.plan_version_id===planId)).map(e=><option key={e.id} value={e.id}>{e.effective_on}-tól · {FINANCING_MODES[e.mode]} · {FINANCING_STATUSES[e.status]}{e.effective_on>budapestToday()?' · jövőbeli hatály':''} · {e.version}. változat</option>)}</select></label>
    <label>Dátumhoz kötött státusz<select className={input} value={stateId} onChange={e=>setStateId(e.target.value)}><option value="">Státusz kiválasztása</option>{data.states.map(s=><option key={s.id} value={s.id}>{s.occurred_on} · {s.note||s.source}</option>)}</select></label>
    <label>A kezeléshez tartozó anamnézis<select className={input} value={clinicalReviewId} onChange={e=>{setClinicalReviewId(e.target.value);setRequestKey(crypto.randomUUID());}}><option value="">Kiadáskor aktuális adatfelvétel · hiánya külön jelölve</option>{clinicalReviews.map(r=><option key={r.id} value={r.id}>{r.effectiveOn} · {r.version}. változat · {r.source}</option>)}</select></label>
    <fieldset><legend>Érintett fogpótlások</legend>{plan?.content.devices.map((p:any)=><label className="block" key={p.id}><input type="checkbox" checked={devices.includes(p.id)} onChange={e=>setDevices(e.target.checked?[...devices,p.id]:devices.filter(id=>id!==p.id))}/> {p.label}</label>)}</fieldset>
    <fieldset><legend>Feltöltött státusz-, terv- és további mellékletek</legend>{data.documents.map(d=><label className="block" key={d.id}><input type="checkbox" checked={docs.includes(d.id)} onChange={e=>setDocs(e.target.checked?[...docs,d.id]:docs.filter(id=>id!==d.id))}/> {d.filename}</label>)}</fieldset>
    <label>Előző csomag kiegészítése<select className={input} value={supplement} onChange={e=>setSupplement(e.target.value)}><option value="">Új csomag</option>{data.packages.map(p=><option key={p.id} value={p.id}>{new Date(p.created_at).toLocaleString('hu-HU')} · {p.id}</option>)}</select></label>
    <button disabled={busy||!plan||!stateId||!devices.length} className="rounded bg-blue-700 text-white px-4 py-2 disabled:opacity-40" onClick={issue}>{busy?'Csomag készítése…':'Belső másolat megőrzése'}</button>
    <div className="space-y-2">{data.packages.map(p=><div key={p.id} className="border rounded p-3"><a className="underline" href={`/api/patients/${patientId}/prosthesis-lifecycle/packages?id=${p.id}`}>Belső másolat letöltése · {new Date(p.created_at).toLocaleString('hu-HU')}</a><p className="text-xs break-all">SHA-256: {p.sha256}</p></div>)}</div>
  </section>;
}
