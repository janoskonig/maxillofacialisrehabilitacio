'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowUpRight, CheckCircle, Pencil, Plus } from 'lucide-react';
import { episodeAnamnesisHref, newReviewHref } from '@/lib/episode-overview';
import type { ChartExam, ChartResult, ChartSource, PatientChart, Surgery } from '@/lib/patient-chart/model';
import type { Patient } from '@/lib/types';
import { ChartEditor, type ChartEdit } from './ChartEditor';

const hint = 'text-sm text-slate-600 dark:text-slate-300';
const action = 'inline-flex min-h-[44px] items-center gap-2 rounded-lg px-2 text-sm font-semibold text-teal-800 hover:bg-teal-50 dark:text-teal-200 dark:hover:bg-teal-950';
const card = 'min-w-0 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900 sm:p-5';
const sub = 'min-h-[44px] cursor-pointer py-3 text-sm font-semibold text-teal-800 dark:text-teal-200';
const heading = 'text-lg font-semibold';
const day = (date:string) => date.replace(/-/g,'. ')+'.';
const time = (date:string) => new Date(date).toLocaleString('hu-HU',{timeZone:'Europe/Budapest',dateStyle:'medium',timeStyle:'short'});
const examUrl = (patientId:string,exam:ChartExam) =>
  episodeAnamnesisHref(patientId,exam.episodeId,exam.id);

function Sources({patientId,sources}:{patientId:string;sources:ChartSource[]}) {
  return <ul className={'space-y-1 '+hint}>
    {sources.map((s,i)=><li key={i}>
      {s.exam ? <Link href={examUrl(patientId,s.exam)} className="inline-flex min-h-[44px] items-center gap-1 underline">
        {day(s.exam.effectiveOn)} · {s.exam.version}. változat · {s.exam.source}<ArrowUpRight size={16} className="shrink-0"/>
      </Link> : s.label}
      {s.recorder && ' · '+s.recorder}
      {s.recordedAt && ' · '+time(s.recordedAt)}
    </li>)}
  </ul>;
}

function SurgeryText({surgery}:{surgery:Surgery}) {
  return <div className="space-y-1 whitespace-pre-wrap">
    <p>{surgery.procedure||'Csak a műtét időpontja ismert.'}</p>
    {surgery.indication&&<p className={hint}>Indok · {surgery.indication}</p>}
    {surgery.institution&&<p className={hint}>{surgery.institution}</p>}
  </div>;
}

const surgeryDate = (s:Surgery)=>s.occurredOn ? day(s.occurredOn) : s.approximateDate || 'Ismeretlen időpont';

export function ChartHistory({chart,patient,onSaved,episodeId}:{
  episodeId?:string|null;
  chart:PatientChart; patient:Patient; onSaved:(result:ChartResult)=>void;
}) {
  const [edit,setEdit] = useState<ChartEdit|null>(null);
  const [saved,setSaved] = useState(false);
  const [showAll,setShowAll] = useState(false);
  const diagnosis = chart.exams.find(e=>e.diagnosis||e.bno);
  const latest = chart.exams[0];
  const visible = showAll ? chart.surgeries : chart.surgeries.slice(0,3);
  const history = chart.changes;
  const active = chart.episodes.filter(e=>e.status==='open');
  const selected = episodeId ? chart.episodes.find(e=>e.id===episodeId) : active.length===1 ? active[0] : null;
  const open = (edit:ChartEdit)=>{setSaved(false);setEdit(edit);};
  useEffect(()=>{
    const target = window.location.hash.slice(1);
    if (!target.startsWith('karton-')) return;
    if (target==='karton-beutalo') document.getElementById(target)?.setAttribute('open','');
    document.getElementById(target)?.scrollIntoView?.({block:'start'});
  },[chart.patientId]);

  return <div className="min-w-0 space-y-4 [overflow-wrap:anywhere]">
    <section className={card} aria-labelledby="chart-history">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className={heading} id="chart-history">Kórelőzmény</h2>
        {chart.editable&&<button type="button" className={action} onClick={()=>open({kind:'history'})}>
          <Pencil size={16} aria-hidden/>Anamnézis
        </button>}
      </div>
      {chart.episodeOnly ? <div className="my-2 rounded-lg bg-teal-50 p-3 text-sm dark:bg-teal-950">
        <p>Az előzmények itt olvashatók. Új adatot az aktív epizód vizsgálatánál rögzíthetsz.</p>
        <Link className={action} href={selected?.status==='open'?newReviewHref(chart.patientId,selected.id):episodeAnamnesisHref(chart.patientId,selected?.id)}>
          {selected?.status==='open' ? 'Vizsgálat megnyitása' : selected ? 'Leletek megtekintése' :
            active.length ? 'Epizód kiválasztása' : 'Anamnézis és vizsgálat'}<ArrowUpRight size={16}/>
        </Link>
      </div> : !chart.editable&&<p role="status"  className="my-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-200">A karton most csak olvasható.</p>}
      {saved&&<p role="status" className="my-2 flex items-center gap-2 text-sm font-medium text-teal-800 dark:text-teal-200"><CheckCircle size={16}/>A bejegyzést mentettük.</p>}
      <div className="flex scroll-mt-64 flex-wrap items-center justify-between gap-x-3 py-3" id="karton-indok">
        <div className="min-w-0">
          <h3 className={hint}>{chart.episodeOnly ? 'Korábbi kartonon rögzített indok' : 'Kezelésre érkezés indoka'}</h3>
          <p className="mt-1 font-medium first-letter:uppercase">{chart.reason||'Még nincs rögzítve'}</p>
        </div>
        {chart.editable&&<button type="button" aria-label="Kezelésre érkezés indokának szerkesztése" className={action} onClick={()=>open({kind:'reason'})}><Pencil aria-hidden size={16}/>Szerkesztés</button>}
      </div>
      {chart.episodes.length>0&&(!chart.reason||chart.episodes.some(e=>e.autoCreated||e.reason!==chart.reason))&&
        <details open={!chart.reason}>
          <summary className={sub}>Kezelésekhez rögzített indokok</summary>
          <ul className="space-y-2 pb-3 text-sm">
            {chart.episodes.map(e=><li key={e.id}>
              <span className={hint}>{day(e.openedOn)} · {e.title}</span>
              <p>{e.reason}{e.autoCreated&&<span className="ml-1 rounded bg-amber-50 px-1 text-amber-900 dark:bg-amber-950 dark:text-amber-100">Automatikus, ellenőrizendő</span>}</p>
            </li>)}
          </ul>
        </details>}
      <div className="border-t border-slate-200 pt-3 dark:border-slate-700">
        <h3 className={hint}>Diagnózis</h3>
        <div className="mt-1 flex flex-wrap items-center justify-between gap-x-2">
          <p className="min-w-0 font-medium">{[diagnosis?.diagnosis,diagnosis?.bno].filter(Boolean).join(' · ') || [chart.diagnosis,chart.bno].filter(Boolean).join(' · ') || 'Még nincs rögzítve'}</p>
          {diagnosis ? <Link className={action} href={examUrl(chart.patientId,diagnosis)}>{day(diagnosis.effectiveOn)}<ArrowUpRight size={16}/></Link>
            : (chart.diagnosis || chart.bno) && <span className={hint}>Korábbi kartonadat</span>}
        </div>
        {latest&&diagnosis&&diagnosis!==latest&&<p className={hint}>A legutóbbi vizsgálatban nem szerepel új diagnózis.</p>}
      </div>
      {chart.summary&&<p className="mt-3 whitespace-pre-wrap border-t border-slate-200 pt-3 dark:border-slate-700">{chart.summary}</p>}
      {history.length>0&&<details>
        <summary className={sub}>Kartonmódosítások</summary>
        <ul className="space-y-3">
          {history.map(({command,recorder,recordedAt,previous})=><li key={command.requestKey}>
            <p className={hint}>{command.kind==='reason'?'Érkezési indok':'Anamnézis'} · {recorder} · {time(recordedAt)}</p>
            <p className="whitespace-pre-wrap">{command.kind==='reason'?command.reason:command.kind==='history'?command.summary:''}</p>
            {typeof previous==='string'&&<p className={'whitespace-pre-wrap '+hint}>Előző változat · {previous}</p>}
          </li>)}
        </ul>
      </details>}
    </section>

    <section id="karton-mutetek" className={'scroll-mt-64 '+card} aria-labelledby="chart-operations">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-x-3">
        <h2 className={heading} id="chart-operations">Műtéti előzmények</h2>
        {chart.editable&&<button type="button" className={action} onClick={()=>open({kind:'surgery'})}><Plus size={18} aria-hidden/>Műtét hozzáadása</button>}
      </div>
      {latest && latest.surgicalHistory!=='documented' && <p className={'mb-3 '+hint}>
        {day(latest.effectiveOn)} · {latest.surgicalHistory==='none'?'A vizsgálatkor nem jeleztek műtétet.':'A műtéti előzmény a vizsgálatkor nem volt ismert.'}
        {visible.length>0&&' Külön műtéti leírás elérhető.'}
      </p>}
      {!latest&&!visible.length&&<p className={hint}>Műtéti előzmény még nem ismert.</p>}
      <ul className="divide-y divide-slate-200 dark:divide-slate-700">
        {visible.map(({surgery:s,sources,previous},index)=><li key={s.id} className="py-2">
          <div className="flex flex-wrap items-center justify-between gap-x-3">
            <div className="min-w-0"><strong>{surgeryDate(s)}</strong> <span className={hint}>· {s.source}</span></div>
            {chart.editable&&<button type="button" className={action} aria-label={`${index+1}. műtéti leírás szerkesztése`} onClick={()=>open({kind:'surgery',surgery:s})}><Pencil size={16} aria-hidden/>Szerkesztés</button>}
          </div>
          <SurgeryText surgery={s}/>
          {sources[0]?.recordedAt&&<p className={'mt-2 '+hint}>{sources[0].recorder} · {time(sources[0].recordedAt)}</p>}
          <details>
            <summary className={sub}>Források és előzmények{previous.length>0?` · ${previous.length} eltérő változat`:''}</summary>
            <Sources patientId={chart.patientId} sources={sources}/>
            {previous.map((old,i)=><div key={i} className="mt-3 rounded-lg bg-slate-50 p-3 dark:bg-slate-800">
              <p className="font-medium">{surgeryDate(old.surgery)} · {old.surgery.source}</p>
              <SurgeryText surgery={old.surgery}/>
              <Sources patientId={chart.patientId} sources={old.sources}/>
            </div>)}
          </details>
        </li>)}
      </ul>
      {chart.surgeries.length>3&&<button type="button" className={action} onClick={()=>setShowAll(v=>!v)}>{showAll?'Kevesebb':`Összes műtét (${chart.surgeries.length})`}</button>}
    </section>

    <details id="karton-beutalo" className={'scroll-mt-64 '+card}>
      <summary className={sub}>Beutalók és korábbi beutalási adatok ({chart.referrals.length})</summary>
      {!chart.referrals.length&&<p className={hint}>Még nincs rögzített beutaló.</p>}
      {chart.referrals.map((r,i)=><div key={i} className="border-t py-3 dark:border-slate-700">
        <p className="font-medium">{[r.day&&day(r.day),r.doctor,r.institution].filter(Boolean).join(' · ')}</p>
        <p className="whitespace-pre-wrap">{r.indication}</p>
        <Sources patientId={chart.patientId} sources={[r.source]}/>
      </div>)}
      {chart.editable&&<button type="button" className={action} onClick={()=>open({kind:'referral'})}><Plus size={18}/>Új beutaló</button>}
    </details>
    {chart.editable&&edit&&<ChartEditor edit={edit} patient={patient} chart={chart} onClose={()=>setEdit(null)}
      onSaved={result=>{setEdit(null);setSaved(true);onSaved(result);}}/>}
  </div>;
}

export function ChartExams({chart,episodeId,onReview,onDocuments}:{chart:PatientChart; episodeId?:string; onReview:()=>void; onDocuments:()=>void}) {
  const latest = chart.exams[0];
  return <section className={card} aria-label="Vizsgálatok és iratok">
    <h2 className={heading}>Vizsgálatok és iratok</h2>
    {!latest ? <p className={'mt-3 '+hint}>Még nincs jóváhagyott vizsgálat.</p> :
      <div className="mt-2">
        <Link className={action} href={examUrl(chart.patientId,latest)}>
          {latest.hasDental?'Fogazati státusz':'Vizsgálat'} · {day(latest.effectiveOn)}<ArrowUpRight size={16} className="shrink-0"/>
        </Link>
        {latest.teeth<32&&<p className={hint}>{latest.teeth ? `Részleges fogstátusz · ${latest.teeth} foghely`:'A vizsgálatban nincs fogankénti lelet.'}</p>}
        {chart.exams.length>1&&<details>
          <summary className={sub}>Korábbi leletek ({chart.exams.length-1})</summary>
          {chart.exams.slice(1).map(exam=><div key={exam.id} className="border-t py-2 dark:border-slate-700">
            <Link className={action} href={examUrl(chart.patientId,exam)}>{day(exam.effectiveOn)} · {exam.version}. változat<ArrowUpRight size={16}/></Link>
            <p>{exam.diagnosis||exam.source}</p>
            <p className={hint}>{exam.recorder} · {time(exam.recordedAt)}</p>
          </div>)}
        </details>}
      </div>}
    {!!chart.priorExams?.length && <details>
      <summary className={sub}>Javítás előtti leletek ({chart.priorExams.length})</summary>
      {chart.priorExams.map(exam=><Link className={action} key={exam.id} href={examUrl(chart.patientId,exam)}>
        {day(exam.effectiveOn)} · {exam.version}. változat<ArrowUpRight size={16}/>
      </Link>)}
    </details>}
    <div className="mt-2 flex flex-col items-start">
      <button type="button" className={action} onClick={onDocuments}>Dokumentumok és NEAK-kérelem<ArrowUpRight className="shrink-0" size={16}/></button>
      {episodeId ?
        <Link className={action} href={newReviewHref(chart.patientId,episodeId)}>
          <Plus size={18} className="shrink-0"/>Új vizsgálat rögzítése
        </Link> :
        <button type="button" className={action} onClick={onReview}><Plus size={18} className="shrink-0"/>Új vizsgálat rögzítése</button>}
    </div>
  </section>;
}
