'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { AlertCircle, X } from 'lucide-react';
import { guardDraftHistory } from '@/hooks/guardDraftHistory';
import { budapestToday } from '@/lib/aftercare/model';
import { REASON_VALUES, type Patient } from '@/lib/types';
import { chartCommand, parseSurgeryDate, type ChartCommand, type ChartResult, type PatientChart, type Surgery } from '@/lib/patient-chart/model';

export type ChartEdit = {kind:'surgery'; surgery?: Surgery} | {kind:'reason'|'history'|'referral'};
const titles = {reason:'Kezelésre érkezés indoka', history:'Kórtörténeti összefoglaló', referral:'Új beutaló', surgery:'Műtéti leírás szerkesztése'};
const discard = 'Elveted a nem mentett módosításokat?';
const input = 'form-input mt-1 min-h-[44px] text-base font-normal';
const label = 'block text-sm font-medium';
const emptySurgery = (): Surgery => ({
  id:crypto.randomUUID(), procedure:'', occurredOn:null, approximateDate:'', source:'', institution:'', indication:'',
});

function CurrentValue({chart,edit}:{chart:PatientChart; edit:ChartEdit}) {
  if (edit.kind==='reason') return <p>{chart.reason||'Még nincs rögzítve'}</p>;
  if (edit.kind==='history') return <p className="whitespace-pre-wrap">{chart.summary||'Még nincs rögzítve'}</p>;
  if (edit.kind==='referral') return <>{chart.referrals.map((r,i)=><p key={i}>{[r.day,r.doctor,r.institution,r.indication].filter(Boolean).join(' · ')}</p>)}</>;
  const id = edit.kind==='surgery' && edit.surgery?.id;
  return <>{chart.surgeries.filter(row=>!id||id===row.surgery.id).map(({surgery:s})=>
    <p key={s.id} className="whitespace-pre-wrap">{[s.occurredOn||s.approximateDate,s.procedure,s.source,s.institution,s.indication].filter(Boolean).join(' · ')}</p>)}</>;
}

export function ChartEditor({ edit, patient, chart, onClose, onSaved }: {
  edit: ChartEdit; patient: Patient; chart: PatientChart;
  onClose: () => void; onSaved: (result:ChartResult) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [dirty,setDirty] = useState(false);
  const [busy,setBusy] = useState(false);
  const saving = useRef(false);
  const protectDraft = dirty || busy;
  const [error,setError] = useState('');
  const [latest,setLatest] = useState<PatientChart|null>(null);
  const [expected,setExpected] = useState(chart.expected);
  const [requestKey,setKey] = useState(()=>crypto.randomUUID());
  const [reason,setReason] = useState(chart.reason ?? '');
  const [summary,setSummary] = useState(chart.summary ?? '');
  const [surgery,setSurgery] = useState(()=>edit.kind==='surgery' && edit.surgery || emptySurgery());
  const [date,setDate] = useState(surgery.occurredOn || surgery.approximateDate);
  const [referral,setReferral] = useState({day:'',doctor:'',institution:'',indication:''});
  const isNew = edit.kind==='surgery' && !edit.surgery;
  const url = `/api/patients/${chart.patientId}/chart`;

  useEffect(()=>{
    const openedFrom = document.activeElement;
    const element = dialog.current;
    element?.showModal?.();
    return ()=>{
      element?.close?.();
      if (openedFrom instanceof HTMLElement) openedFrom.focus({preventScroll:true});
    };
  },[]);
  useEffect(()=>{
    if (!protectDraft) return;
    // A native dialog makes prompts in the page behind it inert.
    const release = guardDraftHistory(async()=>!saving.current && window.confirm(discard));
    function warn(e:BeforeUnloadEvent){ e.preventDefault(); e.returnValue=''; }
    window.addEventListener('beforeunload', warn);
    return ()=>{ release(); window.removeEventListener('beforeunload', warn); };
  },[protectDraft]);
  function cancel() {
    if (!saving.current && (!dirty || window.confirm(discard))) onClose();
  }
  function markDirty() {
    setDirty(true);
    setKey(crypto.randomUUID());
    setError('');
  }
  function payload():unknown {
    const base = {requestKey,expected,kind:edit.kind};
    if (edit.kind==='surgery') return {...base,isNew,surgery:{...surgery,...parseSurgeryDate(date)}};
    if (edit.kind==='referral') return {...base,...referral};
    if (edit.kind==='history') return {...base,summary};
    return {...base,reason};
  }
  async function submit(event:FormEvent) {
    event.preventDefault();
    if (saving.current || latest || !dirty) return;
    setError('');
    try {
      const parsed = chartCommand.safeParse(payload());
      if (!parsed.success) throw new Error(parsed.error.issues.map(i=>i.message).join(' '));
      const command: ChartCommand = parsed.data;
      saving.current=true;
      setBusy(true);
      const response = await fetch(url,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify(command)});
      const result = await response.json();
      if (response.status===409) {
        const reload = await fetch(url,{cache:'no-store'});
        if (reload.ok) {
          const fresh: PatientChart = await reload.json();
          if (fresh.patientId===chart.patientId && fresh.expected!==expected) setLatest(fresh);
        }
      }
      if (!response.ok) throw new Error(result.error||'A mentés sikertelen.');
      if (result.chart?.patientId!==chart.patientId || result.patient?.id!==chart.patientId)
        throw new Error('A mentést nem sikerült ellenőrizni.');
      onSaved(result);
    } catch (e) {
      setError(e instanceof Error && !(e instanceof TypeError) ? e.message : 'A mentés sikertelen. Ellenőrizd a kapcsolatot és próbáld újra.');
    } finally { saving.current=false; setBusy(false); }
  }
  return <dialog ref={dialog} aria-labelledby="chart-edit-title"
    onCancel={event=>{event.preventDefault(); cancel();}}
    className="fixed inset-0 m-auto max-h-[92dvh] w-[calc(100%-1rem)] max-w-2xl overflow-y-auto overscroll-contain rounded-2xl border border-slate-200 bg-white p-0 text-slate-900 shadow-xl backdrop:bg-slate-950/50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100">
    <form onSubmit={submit} onChange={markDirty} className="min-w-0 [overflow-wrap:anywhere]">
      <header className="sticky top-0 z-10 flex items-start justify-between gap-2 border-b bg-white px-4 py-3 dark:border-slate-700 dark:bg-slate-900 sm:px-6">
        <div>
          <h2 className="text-lg font-semibold sm:text-xl" id="chart-edit-title">{isNew?'Műtét hozzáadása':titles[edit.kind]}</h2>
          <p className="mt-1 text-sm"><strong>{patient.nev}</strong> {patient.szuletesiDatum?.slice(0,10)}</p>
        </div>
        <button type="button" className="grid h-11 w-11 shrink-0 place-items-center rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800" disabled={busy} onClick={cancel} aria-label="Bezárás"><X size={20}/></button>
      </header>
      <fieldset disabled={busy} className="min-w-0 space-y-4 p-4 sm:p-6">
        {edit.kind==='reason' && <label className={label}>Eredeti indok
          <select className={input} value={reason} onChange={e=>setReason(e.target.value)} required>
            <option value="">Válassz indokot…</option>
            {REASON_VALUES.map(r=><option key={r} value={r}>{r}</option>)}
          </select>
        </label>}
        {edit.kind==='history' && <label className={label}>Anamnézis
          <textarea className={input} value={summary} onChange={e=>setSummary(e.target.value)} required rows={7} maxLength={10000}/>
        </label>}
        {edit.kind==='referral' && <>
          <label className={label}>A beutaló kelte<input type="date" className={input} required max={budapestToday()} value={referral.day} onChange={e=>setReferral({...referral,day:e.target.value})}/></label>
          <label className={label}>Beutaló orvos<input className={input} value={referral.doctor} maxLength={255} onChange={e=>setReferral({...referral,doctor:e.target.value})}/></label>
          <label className={label}>Intézmény<input className={input} value={referral.institution} maxLength={255} onChange={e=>setReferral({...referral,institution:e.target.value})}/></label>
          <label className={label}>Beutalás indokolása<textarea className={input} rows={4} maxLength={10000} required value={referral.indication} onChange={e=>setReferral({...referral,indication:e.target.value})}/></label>
        </>}
        {edit.kind==='surgery' && <>
          <label className={label}>Műtéti leírás
            <textarea className={input} required rows={5} maxLength={10000} value={surgery.procedure} onChange={e=>setSurgery({...surgery,procedure:e.target.value})}/>
          </label>
          <div className="grid min-w-0 gap-4 sm:grid-cols-2">
            <label className={label}>A műtét napja vagy időszaka
              <input className={input} value={date} placeholder="2024. 03. 12. vagy 2024" maxLength={200} onChange={e=>setDate(e.target.value)}/>
            </label>
            <label className={label}>Forrás
              <input className={input} required value={surgery.source} maxLength={1000} placeholder="Például zárójelentés" onChange={e=>setSurgery({...surgery,source:e.target.value})}/>
            </label>
          </div>
          <details>
            <summary className="min-h-[44px] cursor-pointer py-3 text-sm font-semibold">További adatok</summary>
            <label className={label}>Intézmény<input className={input} value={surgery.institution} maxLength={500} onChange={e=>setSurgery({...surgery,institution:e.target.value})}/></label>
            <label className={'mt-3 '+label}>Műtét indoka<textarea className={input} rows={2} maxLength={10000} value={surgery.indication} onChange={e=>setSurgery({...surgery,indication:e.target.value})}/></label>
          </details>
        </>}
        <p className="text-sm text-slate-600 dark:text-slate-300">A korábbi bejegyzések és a lezárt vizsgálatok változatlanul elérhetők maradnak.</p>
        {latest && <section className="space-y-3 rounded-xl bg-amber-50 p-4 text-sm text-amber-950 dark:bg-amber-950 dark:text-amber-100">
          <h3 className="font-semibold">Időközben mentett változat</h3>
          <CurrentValue chart={latest} edit={edit}/>
          <button type="button" className="btn-secondary" onClick={()=>{setExpected(latest.expected); setLatest(null); markDirty();}}>
            Összehasonlítottam, folytatom a szerkesztést
          </button>
        </section>}
        {error && <p role="alert" className="flex items-start gap-2 text-sm text-red-800 dark:text-red-200"><AlertCircle className="shrink-0" size={18}/>{error}</p>}
      </fieldset>
      <div className="flex flex-wrap justify-end gap-3 border-t px-4 py-4 dark:border-slate-700 sm:px-6">
        <button type="button" className="btn-secondary min-h-[44px]" disabled={busy} onClick={cancel}>Mégse</button>
        <button type="submit" className="btn-primary min-h-[44px]" disabled={!dirty||busy||!!latest}>{busy?'Mentés…':error&&!latest?'Újrapróbálás':'Mentés'}</button>
      </div>
    </form>
  </dialog>;
}
