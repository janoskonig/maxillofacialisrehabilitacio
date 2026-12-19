'use client';

import { useCallback,useEffect,useState } from 'react';
import {GuidedExam} from './guide/GuidedExam';
import { treatmentPlannerHref } from '@/lib/treatment-workspace';
import type {Workspace} from '@/lib/episode-clinical/guide-data';
import Link from 'next/link';
import { requiresGuardian } from '@/lib/legal/legal-capacity';
import { ClipboardCheck,Plus,Trash2 } from 'lucide-react';
import { ReviewChartImport } from '@/components/patient-chart/ReviewChartImport';
import { budapestToday } from '@/lib/aftercare/model';
import type { StateEvidence } from '@/lib/prosthesis-lifecycle/model';
import { canonical } from '@/lib/prosthesis-lifecycle/model';
import { BASIC_LABELS,CLINICAL_BOOLEAN_FIELDS,CLINICAL_TEXT_FIELDS,reviewCommandSchema,type EpisodeClinicalContent,type EpisodeClinicalReview,type EpisodeClinicalWorkspace } from '@/lib/episode-clinical/model';
import { EpisodeClinicalFields } from './EpisodeClinicalFields';
import { EpisodeBasicsFields } from './EpisodeBasicsFields';
import { LegacyDentalChart } from './LegacyDentalChart';
import { DefectRaster } from '@/components/patient-form/DefectRaster';
import { useToast } from '@/contexts/ToastContext';
import { FormErrors,formInput,primaryButton,secondaryButton } from '@/components/prosthesis-lifecycle/WorkflowForm';

type Props={chartEdit?:boolean;patientId:string;episodeId:string;canEdit:boolean;states:StateEvidence[];onSaved:()=>void;onStateChange:(state:{dirty:boolean;saving:boolean})=>void};
const steps=['Alapadatok','Anamnézis és állapot','Műtétek és jóváhagyás'];
async function read(url:string,signal?:AbortSignal):Promise<EpisodeClinicalWorkspace>{const response=await fetch(url,{signal,cache:'no-store'});const value=await response.json();if(!response.ok)throw new Error(value.error||'Az adatfelülvizsgálat nem tölthető be.');return value;}

function ReviewDetails({review}:{review:EpisodeClinicalReview}){
  const content=review.content;
  return <div className="space-y-3 text-sm">
    <p className="text-xs text-slate-500">Állapot napja: {review.effectiveOn} · Rögzítve: {new Date(review.recordedAt).toLocaleString('hu-HU')} · {review.recorder} · Forrás: {review.source}</p>
    <dl className="grid gap-3 sm:grid-cols-2"><div><dt className="font-semibold">A vizsgálatkor ismert kezelési indok</dt><dd>{content.reason}</dd></div><div><dt className="font-semibold">Diagnózis</dt><dd>{content.anamnesis.diagnozis||'Nincs rögzítve'}{content.anamnesis.bno&&` · ${content.anamnesis.bno}`}</dd></div></dl>
    {content.anamnesis.kortortenetiOsszefoglalo&&<p className="whitespace-pre-wrap">{content.anamnesis.kortortenetiOsszefoglalo}</p>}
    <div><p className="font-semibold">Műtéti előzmények</p>{content.surgeries.length?<ol className="mt-2 space-y-2">{[...content.surgeries].sort((a,b)=>(a.occurredOn??'').localeCompare(b.occurredOn??'')).map(s=><li key={s.id} className="rounded-xl bg-slate-50 p-3 dark:bg-slate-900"><p className="font-medium">{s.occurredOn||s.approximateDate||'Időpontja nem ismert'} · {s.procedure}</p>{s.indication&&<p>Indok: {s.indication}</p>}{s.institution&&<p>{s.institution}</p>}<p className="text-xs text-slate-500">Forrás: {s.source}</p></li>)}</ol>:<p className="text-slate-500">{content.surgicalHistory==='none'?'A felülvizsgálatkor nem jeleztek műtéti előzményt.':'A műtéti előzmények még nem ismertek.'}</p>}</div>
    {content.dental&&<EpisodeClinicalFields content={content} readOnly dentalOnly/>}
    <details><summary className="cursor-pointer font-medium">Az adatfelvétel teljes tartalma</summary><div className="mt-3 space-y-3"><dl className="grid gap-2 sm:grid-cols-2">{Object.entries(BASIC_LABELS).filter(([key])=>!key.startsWith('torvenyesKepviselo')||requiresGuardian(content.basics.szuletesiDatum,new Date(`${review.effectiveOn}T12:00:00`))).map(([key,label])=><div key={key}><dt className="text-xs text-slate-500">{label}</dt><dd>{content.basics[key as keyof typeof content.basics]||'Nincs adat'}</dd></div>)}{CLINICAL_TEXT_FIELDS.map(([key,label])=>content.anamnesis[key]&&<div key={key}><dt className="text-xs text-slate-500">{label}</dt><dd className="whitespace-pre-wrap">{content.anamnesis[key]}</dd></div>)}{CLINICAL_BOOLEAN_FIELDS.map(([key,label])=><div key={key}><dt className="text-xs text-slate-500">{label}</dt><dd>{content.anamnesis[key]===true?'Igen':content.anamnesis[key]===false?'Nem':'Nem ismert'}</dd></div>)}</dl><div className="grid gap-3 md:grid-cols-2"><DefectRaster jaw="maxilla" value={content.anamnesis.maxillaDefektusRaszter} readOnly/><DefectRaster jaw="mandibula" value={content.anamnesis.mandibulaDefektusRaszter} readOnly/></div>{review.note&&<p>Megjegyzés: {review.note}</p>}</div></details>
  </div>;
}

export function EpisodeClinicalReviewPanel({chartEdit=false,patientId,episodeId,canEdit,states,onSaved,onStateChange}:Props){
  const {confirm,showToast}=useToast();
  const [invalidReview,setInvalidReview]=useState(false);
  const [workspace,setWorkspace]=useState<EpisodeClinicalWorkspace|null>(null),[draft,setDraft]=useState<EpisodeClinicalContent|null>(null);
  const [editing,setEditing]=useState(false),[step,setStep]=useState(0),[selectedId,setSelectedId]=useState(''),[sourceReviewId,setSourceReviewId]=useState<string|null>(null);
  const [effectiveOn,setEffectiveOn]=useState(budapestToday),[source,setSource]=useState('Saját vizsgálat és a beteg kikérdezése'),[note,setNote]=useState(''),[reviewed,setReviewed]=useState(false);
  const [requestKey,setRequestKey]=useState(()=>crypto.randomUUID()),[base,setBase]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[loading,setLoading]=useState(true),[conflict,setConflict]=useState(false);
  const url=`/api/patients/${patientId}/episodes/${episodeId}/clinical`;
  const packet=canonical({content:draft,effectiveOn,source,note,sourceReviewId,reviewed});
  const dirty=!!draft&&!!base&&packet!==base;
  const reset=useCallback((data:EpisodeClinicalWorkspace)=>{
    const day=budapestToday(),origin='Saját vizsgálat és a beteg kikérdezése';
    setError('');setConflict(false);setWorkspace(data);setDraft(data.template);setEffectiveOn(day);setSource(origin);setNote('');setReviewed(false);setSourceReviewId(data.current?.id??null);setSelectedId(data.current?.id??'');setRequestKey(crypto.randomUUID());
    setBase(canonical({content:data.template,effectiveOn:day,source:origin,note:'',sourceReviewId:data.current?.id??null,reviewed:false}));
    if(!data.current)setEditing(true);
  },[]);
  useEffect(()=>{const controller=new AbortController();setLoading(true);void read(url,controller.signal).then(data=>{if(!controller.signal.aborted){
      reset(data);
      const query=new URLSearchParams(window.location.search);
      const selected=query.get('clinicalReviewId');
      if(selected){
        const valid=data.history.some(review=>review.id===selected);
        setInvalidReview(!valid);
        if(valid){setSelectedId(selected);setEditing(false);}
      }else if(query.get('newReview')==='1') setEditing(true);
    }}).catch(e=>{if(!controller.signal.aborted)setError(e.message);}).finally(()=>{if(!controller.signal.aborted)setLoading(false);});return()=>controller.abort();},[url,reset]);
  useEffect(()=>{if(!loading&&window.location.hash==='#adatfelulvizsgalat')requestAnimationFrame(()=>document.getElementById('adatfelulvizsgalat')?.scrollIntoView?.({block:'start'}));},[loading]);
  useEffect(()=>{if(!workspace||!('guidedContext' in workspace))onStateChange({dirty,saving:busy});},[workspace,dirty,busy,onStateChange]);
  useEffect(()=>()=>onStateChange({dirty:false,saving:false}),[onStateChange]);
  function change(next:EpisodeClinicalContent){setDraft(next);setRequestKey(crypto.randomUUID());setReviewed(false);setError('');}
  function metaChange(update:()=>void){update();setRequestKey(crypto.randomUUID());setError('');}
  async function toggle(){if(busy)return;if(editing&&dirty&&!await confirm('Az adatfelülvizsgálat nincs mentve. Elveted a módosításokat?'))return;if(editing&&workspace)reset(workspace);setEditing(!editing);}
  async function copyReview(id:string){
    if(!id||!workspace||!draft)return;
    if(dirty&&!await confirm('A jelenlegi piszkozatot lecseréled a kiválasztott előzményre?'))return;
    setBusy(true);setError('');try{
      const selection=workspace.availableReviews.find(r=>r.id===id);if(!selection)throw new Error('Az előzmény nem található.');
      const previous=await read(`/api/patients/${patientId}/episodes/${selection.episodeId}/clinical`);
      const review=previous.history.find(r=>r.id===id);if(!review)throw new Error('Az előzményváltozat már nem érhető el.');
      change({...review.content,reason:draft.reason,baselineStateId:null});setSourceReviewId(review.id);
    }catch(e){setError((e as Error).message);}finally{setBusy(false);}
  }
  async function save(){
    if(!draft||!workspace||busy)return;
    const parsed=reviewCommandSchema.safeParse({requestKey,expectedVersion:workspace.latestVersion,expectedReason:workspace.episode.reason,effectiveOn,source,note,sourceReviewId,reviewed,content:draft});
    if(!parsed.success){setError(parsed.error.issues.map(i=>i.message).join(' '));return;}
    setBusy(true);setError('');try{
      const response=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(parsed.data)});const result=await response.json();if(!response.ok){if(result._errorMeta?.code==='EPISODE_CLINICAL_CONFLICT')setConflict(true);throw new Error(result.error||'Az adatfelülvizsgálat nem menthető.');}
      reset(await read(url));setEditing(false);setStep(0);onSaved();showToast('A vizsgálatot elmentettük.','success');
    }catch(e){setError((e as Error).message);}finally{setBusy(false);}
  }
  if(loading)return <section id="adatfelulvizsgalat" className="rounded-2xl border p-4" role="status">Anamnézis betöltése…</section>;
  if(!workspace||!draft)return <section id="adatfelulvizsgalat" className="rounded-2xl border p-4"><p role="alert">{error}</p><button className="underline" onClick={()=>read(url).then(reset).catch(e=>setError(e.message))}>Újrapróbálás</button></section>;
  if(invalidReview) return <section className="card" role="alert">
    <p>A kiválasztott vizsgálat nem található ennél a kezelésnél.</p>
    <Link href={`/patients/${patientId}/view`} className="btn-secondary mt-3 inline-flex">Vissza a kartonhoz</Link>
  </section>;
  if('guidedContext' in workspace)return <GuidedExam chartEdit={chartEdit} key={episodeId} initial={workspace as Workspace} patientId={patientId} url={url} canEdit={canEdit} selectedId={selectedId} renderReview={r=><ReviewDetails review={r}/>} onSaved={onSaved} onStateChange={onStateChange}/>;
  const viewed=workspace.history.find(r=>r.id===selectedId)??workspace.current;
  const earliestDay=workspace.history.at(-1)?.effectiveOn;
  const startingReview=workspace.history.find(r=>r.effectiveOn===earliestDay);
  return <section id="adatfelulvizsgalat" aria-label="Anamnézis és műtétek" className="scroll-mt-24 space-y-4 rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 dark:border-slate-700 dark:bg-slate-950">
    <div className="flex flex-wrap items-start justify-between gap-3"><div><h3 className="flex items-center gap-2 font-semibold"><ClipboardCheck className="h-5 w-5"/>Anamnézis és műtéti előzmények</h3><p className="mt-1 text-sm text-slate-500">Az adott kezelés vizsgálati lelete. A betegkarton külön szerkeszthető.</p></div>{canEdit&&<button type="button" className={secondaryButton} disabled={busy} onClick={()=>{void toggle();}}>{editing?'Szerkesztés bezárása':workspace.current?'Új adatfelülvizsgálat':'Induló adatok felülvizsgálata'}</button>}</div>
    {!editing && !busy && canEdit && workspace.episode.status === 'open' && viewed &&
      (!viewed.content.guided || viewed.content.guided.kind === 'full') && (
        <Link prefetch={false} href={treatmentPlannerHref(patientId, episodeId)} className={primaryButton}>
          Tovább a Treatment Flow-ba
        </Link>
      )}
    {!workspace.current&&<p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">A kezelés induló adatai még nincsenek felülvizsgálva. A közös karton adatai csak ellenőrizendő kiindulási javaslatok; korábbi vizsgálati állapotot nem igazolnak.</p>}
    {workspace.current&&<><label className="block text-xs font-medium text-slate-500">Megőrzött adatfelvételek<select className={`${formInput} mt-1`} disabled={busy} aria-label="Megőrzött adatfelvételek" value={selectedId} onChange={e=>setSelectedId(e.target.value)}>{workspace.history.map(r=><option key={r.id} value={r.id}>{r.effectiveOn} · {r.version}. változat{r.id===startingReview?.id?' · induló adatfelvétel':''}{r.id===workspace.current?.id?' · aktuális klinikai állapot':''}</option>)}</select></label>{viewed&&<><ReviewDetails review={viewed}/><Link aria-disabled={dirty||busy} onClick={e=>{if(dirty||busy)e.preventDefault();}} className="inline-block text-sm underline" href={`/patients/${patientId}/view?tab=adminisztracio&episodeId=${episodeId}&clinicalReviewId=${viewed.id}`}>Dokumentumok és méltányossági export ezzel az adatfelvétellel</Link></>}</>}
    {canEdit&&editing&&<div className="space-y-4 border-t pt-4 dark:border-slate-800">
      <p className="text-sm font-medium">{workspace.current?'Új, megőrzött adatfelvétel készül. A korábbi változatok megmaradnak.':'A kezelés induló adatfelvétele'}</p>
      {!!workspace.availableReviews.length&&<label className="block text-sm">Korábbi kezelés adatainak átvétele<select className={`${formInput} mt-1`} aria-label="Korábbi kezelés adatainak átvétele" disabled={busy} value="" onChange={e=>{void copyReview(e.target.value);}}><option value="">Válassz korábbi adatfelvételt…</option>{workspace.availableReviews.map(r=><option key={r.id} value={r.id}>{r.caseTitle||'Korábbi kezelés'} · {r.effectiveOn}</option>)}</select></label>}
      <div className="grid gap-2 sm:grid-cols-3" role="group" aria-label="Adatfelülvizsgálat lépései">{steps.map((label,index)=><button key={label} type="button" aria-pressed={step===index} className={`rounded-xl border p-3 text-left text-sm ${step===index?'border-blue-600 bg-blue-50 dark:bg-blue-950':'border-slate-200 dark:border-slate-700'}`} onClick={()=>setStep(index)}>{index+1}. {label}</button>)}</div>
      <fieldset disabled={busy} className="min-w-0 space-y-5 [overflow-wrap:anywhere]">
        {step===0&&<div className="space-y-4"><EpisodeBasicsFields value={draft.basics} effectiveOn={effectiveOn} onChange={basics=>change({...draft,basics})}/><p className="text-xs text-slate-500">Ezek az adatok a vizsgálathoz tartoznak. A kapcsolatfelvételhez használt közös törzsadatokat a <Link className="underline" aria-disabled={dirty||busy} onClick={e=>{if(dirty||busy)e.preventDefault();}} href={`/patients/${patientId}/view?tab=torzsadatok&episodeId=${episodeId}`}>Törzsadatok fülön</Link> módosíthatod.</p></div>}
        {step===1&&<div className="space-y-4">
          <EpisodeClinicalFields content={draft} onChange={change}/>
          {!draft.dental&&<label className="block text-sm">Az adatfelvételhez tartozó fogazati státusz<select className={`${formInput} mt-1`} aria-label="Az adatfelvételhez tartozó fogazati státusz" value={draft.baselineStateId??''} onChange={e=>change({...draft,baselineStateId:e.target.value||null})}><option value="">Még nincs hozzákapcsolt vizsgálati státusz</option>{states.map(s=><option key={s.id} value={s.id}>{s.occurred_on} · {s.note||s.source}</option>)}</select></label>}
        </div>}
        {step===2&&<div className="space-y-4">
          <ReviewChartImport patientId={patientId} value={draft} onChange={change}/>
          <label className="block text-sm">Műtéti előzmények ismertsége<select className={`${formInput} mt-1`} aria-label="Műtéti előzmények ismertsége" value={draft.surgicalHistory} onChange={e=>change({...draft,surgicalHistory:e.target.value as EpisodeClinicalContent['surgicalHistory']})}><option value="unknown">Még nem ismert</option><option value="none">Felülvizsgálva, nem jeleztek műtéti előzményt</option><option value="documented">Egy vagy több műtétet rögzítünk</option></select></label>
          {draft.surgeries.map((s,index)=><fieldset key={s.id} aria-label={`${index+1}. műtét`} className="space-y-3 rounded-xl border p-3"><legend className="px-1 font-medium">{index+1}. műtét</legend><div className="flex justify-end"><button type="button" aria-label={`${index+1}. műtét eltávolítása a piszkozatból`} className="min-h-[44px] min-w-[44px] p-3 text-red-700" onClick={()=>change({...draft,surgeries:draft.surgeries.filter(r=>r.id!==s.id)})}><Trash2 className="h-4 w-4"/></button></div>{([['procedure','Műtét megnevezése / leírása'],['indication','Műtét indoka'],['occurredOn','Műtét napja · ha pontosan ismert'],['approximateDate','Hozzávetőleges időszak · ha a nap nem ismert'],['institution','Intézmény'],['source','Műtéti adat forrása']] as const).map(([key,label])=><label key={key} className="block text-sm">{label}<input type={key==='occurredOn'?'date':'text'} className={`${formInput} mt-1`} value={s[key]??''} onChange={e=>change({...draft,surgeries:draft.surgeries.map(r=>r.id===s.id?{...r,[key]:key==='occurredOn'?(e.target.value||null):e.target.value}:r)})}/></label>)}</fieldset>)}
          <button type="button" className={secondaryButton} onClick={()=>change({...draft,surgicalHistory:'documented',surgeries:[...draft.surgeries,{id:crypto.randomUUID(),occurredOn:null,approximateDate:'',procedure:'',indication:'',institution:'',source:''}]})}><Plus className="h-4 w-4"/>Újabb műtét megadása</button>
          <div className="grid gap-3 sm:grid-cols-2"><label className="block text-sm">Adatfelvétel tényleges napja<input type="date" max={budapestToday()} className={`${formInput} mt-1`} value={effectiveOn} onChange={e=>metaChange(()=>setEffectiveOn(e.target.value))}/></label><label className="block text-sm">Adatfelvétel forrása<input className={`${formInput} mt-1`} value={source} onChange={e=>metaChange(()=>setSource(e.target.value))}/></label></div>
          <label className="block text-sm">Felülvizsgálat megjegyzése<textarea aria-label="Felülvizsgálat megjegyzése" className={`${formInput} mt-1`} value={note} onChange={e=>metaChange(()=>setNote(e.target.value))}/></label><label className="flex items-start gap-2 text-sm"><input className="mt-1" type="checkbox" checked={reviewed} onChange={e=>metaChange(()=>setReviewed(e.target.checked))}/>A megadott naphoz tartozó alapadatokat, kezelési indokot, anamnézist, fogazati és implantátumadatokat, valamint a műtéti előzményeket felülvizsgáltam. A hiányzó adatok ismeretlenek maradnak.</label>
          <button type="button" className={primaryButton} disabled={busy||!reviewed} onClick={()=>{void save();}}>{busy?'Mentés…':'Vizsgálat mentése'}</button>
        </div>}
      </fieldset>
      <FormErrors messages={error?[error]:[]}/>
      {conflict&&<button type="button" className={secondaryButton} disabled={busy} onClick={async()=>{setBusy(true);try{const latest=await read(url);setWorkspace(latest);setSelectedId(latest.current?.id??'');setReviewed(false);setRequestKey(crypto.randomUUID());setConflict(false);setError('A friss szerveroldali adatfelvétel fent látható. A piszkozatod megmaradt; egyeztesd az eltéréseket, majd ismét erősítsd meg a felülvizsgálatot.');}catch(e){setError((e as Error).message);}finally{setBusy(false);}}}>Friss állapot betöltése a piszkozat megtartásával</button>}
      <div className="flex justify-between gap-3"><button type="button" className={secondaryButton} disabled={step===0||busy} onClick={()=>setStep(s=>s-1)}>Vissza</button>{step<2&&<button type="button" className={primaryButton} disabled={busy} onClick={()=>setStep(s=>s+1)}>Tovább</button>}</div>
    </div>}
    {(!canEdit||!editing)&&!viewed?.content.dental&&<LegacyDentalChart dental={workspace.legacyDental??workspace.template.dental}/>}
    {!editing&&error&&<FormErrors messages={[error]}/>}
  </section>;
}
