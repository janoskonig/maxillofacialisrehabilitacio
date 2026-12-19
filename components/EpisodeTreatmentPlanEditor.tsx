'use client';

import { useCallback, useEffect, useState } from 'react';
import { useToast } from '@/contexts/ToastContext';
import Link from 'next/link';
import { ClipboardCheck, FileText } from 'lucide-react';
import { EpisodePlanVisual } from '@/components/prosthesis-lifecycle/EpisodePlanVisual';
import { EpisodeFinancingPanel } from '@/components/prosthesis-lifecycle/EpisodeFinancingPanel';
import { budapestToday } from '@/lib/aftercare/model';
import { clinicalDay } from '@/lib/prosthesis-lifecycle/model';
import { MAX_EPISODE_TREATMENT_PLAN_LENGTH, PLAN_TREATMENT_LABELS, getUnassignedLegacyPlan, type EpisodeTreatmentPlanRecord } from '@/lib/episode-treatment-plan';

interface Props {
  episodeId: string;
  canEdit: boolean;
  onStateChange?: (state: { dirty: boolean; saving: boolean }) => void;
  onRecordChange?: (plan: EpisodeTreatmentPlanRecord) => void;
  unified?: boolean;
  planVisible?: boolean;
  flowSection?: 'clinical' | 'financing';
  onClose?: () => void;
  repair?: { plan: string; baseline_state_id?: string; prosthesis_id: string };
  children?: React.ReactNode;
}

function ConflictClinicalSummary({plan}:{plan:EpisodeTreatmentPlanRecord}){
  const clinical=plan.clinicalPlan;
  const baseline=plan.states?.find(state=>state.id===clinical?.baselineStateId);
  return <div className="mt-2 space-y-1">
    <p>Kiindulási státusz · {baseline?[baseline.occurred_on,baseline.note||baseline.source].filter(Boolean).join(' · '):clinical?.baselineStateId?'Korábbi vizsgálat':'Nincs kiválasztva'}</p>
    <p>Fogankénti beavatkozások · {clinical?.treatments?.map(t=>t.toothNumber+' – '+(PLAN_TREATMENT_LABELS[t.treatmentCode]||t.treatmentCode)).join(', ')||'Nincs megadva'}</p>
  </div>;
}

export function EpisodeTreatmentPlanEditor({ episodeId, canEdit, onStateChange, onRecordChange, unified=false, planVisible=true, flowSection, onClose, repair, children }: Props) {
  const { showToast, confirm } = useToast();
  const [plan, setPlan] = useState<EpisodeTreatmentPlanRecord | null>(null);
  const [draft, setDraft] = useState({ upper: '', lower: '', common: '' });
  const [financeOpen, setFinanceOpen] = useState(false);

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [section,setSection]=useState<'plan'|'financing'>('plan');
  const [financingState,setFinancingState]=useState({dirty:false,saving:false});
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [blockingConflict,setBlockingConflict]=useState<EpisodeTreatmentPlanRecord|null>(null);
  const [details,setDetails]=useState({baselineStateId:null as string|null,treatments:[] as Array<{toothNumber:number;treatmentCode:string}>,occurredOn:budapestToday(),source:'Klinikai dokumentáció'});
  const [detailsBase,setDetailsBase]=useState(details);
  const [approved,setApproved]=useState(false);
  const [requestKey,setRequestKey]=useState(()=>crypto.randomUUID());
  // A device-free plan can start as one common draft. Once a jaw is known, the
  // original text remains available for explicit review and assignment.
  const common = unified && !!plan && !plan.jaw && !plan.devices?.length && !plan.prosthesisId && !plan.treatmentPlanUpper && !plan.treatmentPlanLower;
  const editing = canEdit && planVisible;
  const dirty = plan !== null && (draft.common.trim() !== (plan.treatmentPlan ?? '').trim() || draft.upper.trim() !== (plan.treatmentPlanUpper ?? '').trim() || draft.lower.trim() !== (plan.treatmentPlanLower ?? '').trim() || JSON.stringify(details)!==JSON.stringify(detailsBase) || approved);
  const legacy = plan&&!plan.sharedPlan ? getUnassignedLegacyPlan(plan) : null;
  // One jaw needs only one narrative unless there is already shared content.
  const sharedEditable = unified && !common && (plan?.sharedPlan || !plan?.treatmentPlan) &&
    (!flowSection || !plan?.jaw || !!plan?.treatmentPlan);
  const jaws=([{jaw:'upper',code:'felso',label:'Felső állcsont kezelési terve'},{jaw:'lower',code:'also',label:'Alsó állcsont kezelési terve'}] as const).filter(j=>!plan?.jaw||plan.jaw===j.code);
  const changed=()=>{setRequestKey(crypto.randomUUID());setApproved(false);};
  const repairText=repair?.plan, repairDevice=repair?.prosthesis_id, repairBaseline=repair?.baseline_state_id;
  const reset = useCallback((next:EpisodeTreatmentPlanRecord, includeRepair=false) => {
    // The source is immutable. A repair can seed an empty draft only for its
    // own device. Never restore cleared content or overwrite an existing version.
    const seed=includeRepair && !!repairText && !!repairDevice && next.prosthesisId===repairDevice && next.jaw && !next.clinicalPlan &&
      !next.treatmentPlanUpper && !next.treatmentPlanLower && !next.treatmentPlan;
    setDraft({common:next.treatmentPlan??'', upper:next.treatmentPlanUpper??(seed&&next.jaw==='felso'?repairText??'':''),
      lower:next.treatmentPlanLower??(seed&&next.jaw==='also'?repairText??'':'')});
    const values={baselineStateId:next.clinicalPlan?.baselineStateId??(!next.clinicalPlan && repairDevice && next.prosthesisId===repairDevice && next.states?.some(s=>s.id===repairBaseline)?repairBaseline??null:null),treatments:next.clinicalPlan?.treatments??[],occurredOn:budapestToday(),source:'Klinikai dokumentáció'};
    setDetails(values);setDetailsBase(values);setApproved(false);setRequestKey(crypto.randomUUID());
  }, [repairBaseline,repairDevice,repairText]);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/episodes/${episodeId}/treatment-plan`, { credentials: 'include', signal });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Nem sikerült betölteni a kezelési tervet.');
      if (signal?.aborted) return;
      setPlan(data.plan);
      reset(data.plan);
      setConflict(false);
    } catch (e) {
      if (!signal?.aborted) setError(e instanceof Error ? e.message : 'Betöltési hiba.');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [episodeId, reset]);

  useEffect(() => {
    if (plan && editing && !dirty && !conflict && repairText && !plan.clinicalPlan && !plan.treatmentPlan &&
        !plan.treatmentPlanUpper && !plan.treatmentPlanLower) reset(plan,true);
  }, [plan,editing,dirty,conflict,repairText,reset]);
  useEffect(()=>{const sync=()=>{setFinanceOpen(window.location.hash==='#finanszirozas');setSection(window.location.hash==='#finanszirozas'?'financing':'plan');};sync();window.addEventListener('hashchange',sync);return()=>window.removeEventListener('hashchange',sync);},[]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);
  useEffect(()=>{if(plan)onRecordChange?.(plan);},[plan,onRecordChange]);
  const loadedPlanEpisodeId=plan?.episodeId;
  useEffect(()=>{if(loading||!loadedPlanEpisodeId)return;const id=window.location.hash.slice(1);if(id==='kezelesi-terv'||id==='finanszirozas')requestAnimationFrame(()=>document.getElementById(id)?.scrollIntoView?.({block:'start'}));},[loading,loadedPlanEpisodeId]);
  useEffect(() => { onStateChange?.({ dirty:dirty||financingState.dirty, saving:saving||financingState.saving }); }, [dirty, saving, financingState, onStateChange]);
  useEffect(() => () => onStateChange?.({ dirty: false, saving: false }), [onStateChange]);
  useEffect(() => {
    if (unified||(!dirty&&!financingState.dirty)) return;
    const guard = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, [dirty,financingState.dirty,unified]);

  const save = async () => {
    if (blockingConflict || !plan || !canEdit || (!dirty&&!plan.requiresDeviceReview) || saving) return;
    if(unified&&!approved&&!conflict&&(((common||sharedEditable)&&plan.treatmentPlan?.trim()&&!draft.common.trim())||
      (!common&&((plan.treatmentPlanUpper?.trim()&&!draft.upper.trim())||(plan.treatmentPlanLower?.trim()&&!draft.lower.trim()))))){
      if(!await confirm('Az egyik korábbi tervleírás most üres. Elmented így az új változatot? A korábbi változat megmarad.'))return;
    }
    if(!clinicalDay.safeParse(details.occurredOn).success||details.occurredOn>budapestToday()){setError('A terv tényleges napját add meg: érvényes, mai vagy korábbi dátum szükséges.');return;}
    if(!details.source.trim()){setError('Add meg a terv dokumentálásának forrását, például saját kezelési terv vagy korabeli karton.');return;}
    if(details.treatments.some(t=>!Number.isInteger(t.toothNumber)||!/^[1-4][1-8]$/.test(String(t.toothNumber)))){setError('Ellenőrizd a kézzel megadott fogszámokat. A fogív érvényes, kétjegyű fogszámai használhatók.');return;}
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(`/api/episodes/${episodeId}/treatment-plan`, {
        method: 'PATCH', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(common ? {treatmentPlan: draft.common.trim() || null} : {
            ...(sharedEditable&&draft.common.trim()!==(plan.treatmentPlan??'').trim()?{sharedNarrative:draft.common.trim()||null}:{}),
            treatmentPlanUpper: draft.upper.trim() || null, treatmentPlanLower: draft.lower.trim() || null,
          }),
          expectedVersion: plan.version, clinical: {...details,approved,requestKey},
        }),
      });
      const data = await res.json();
      if (res.status === 409 && data.code === 'TREATMENT_PLAN_CONFLICT') {
        const latest=data.plan as EpisodeTreatmentPlanRecord;
        const nowCommon=unified&&!latest.jaw&&!latest.devices?.length&&!latest.prosthesisId&&!latest.treatmentPlanUpper&&!latest.treatmentPlanLower;
        const deviceIds=(p:EpisodeTreatmentPlanRecord)=>JSON.stringify([p.prosthesisId,...(p.devices??[]).map(d=>d.id).sort()]);
        if(common!==nowCommon||plan.jaw!==latest.jaw||deviceIds(plan)!==deviceIds(latest)){
          // Do not hide a typed jaw or overwrite a concurrent common-to-jaw conversion.
          setBlockingConflict(latest);
          setError('A tervhez tartozó állcsontok közben megváltoztak. A szöveged itt maradt. Ellenőrizd a friss változatot az újratöltés előtt.');
          return;
        }
        // A baseline and its tooth-level plan form one clinical unit. Never
        // silently combine one clinician's baseline with another's treatments.
        const fresh={baselineStateId:latest.clinicalPlan?.baselineStateId??null,treatments:latest.clinicalPlan?.treatments??[]};
        const clinicalKey=(value:typeof fresh)=>JSON.stringify([value.baselineStateId,value.treatments.map(t=>[t.toothNumber,t.treatmentCode])]);
        const mineChanged=clinicalKey(details)!==clinicalKey(detailsBase);
        const theirsChanged=clinicalKey(fresh)!==clinicalKey(detailsBase);
        if(mineChanged&&theirsChanged&&clinicalKey(details)!==clinicalKey(fresh)){
          setBlockingConflict(latest);
          setApproved(false);
          setError('Mindketten módosítottátok a kiindulási státuszt vagy a fogankénti beavatkozásokat. A piszkozatod megmaradt. Ellenőrizd a friss változatot, majd töltsd újra a tervet.');
          return;
        }
        if(theirsChanged){
          setDetails(current=>({...current,...fresh}));
          setDetailsBase(current=>({...current,...fresh}));
        }
        // Keep my edited narratives; accept the latest text for untouched jaws.
        const reconcile=(local:string,previous:string|null,incoming:string|null)=>
          local.trim()===(previous??'').trim()?incoming??'':local;
        setDraft({
          common:reconcile(draft.common,plan.treatmentPlan,latest.treatmentPlan),
          upper:reconcile(draft.upper,plan.treatmentPlanUpper,latest.treatmentPlanUpper),
          lower:reconcile(draft.lower,plan.treatmentPlanLower,latest.treatmentPlanLower),
        });
        setPlan(latest);
        setConflict(true);
        setApproved(false);setRequestKey(crypto.randomUUID());
        setError('A kezelési tervet közben más módosította. A saját változtatásaid megmaradtak. Mentés előtt ellenőrizd a friss szöveget, a státuszt és a beavatkozásokat.');
        return;
      }
      if (!res.ok) throw new Error(data.error || 'Nem sikerült menteni a kezelési tervet.');
      setPlan(data.plan);
      reset(data.plan);
      setConflict(false);
      showToast('Kezelési terv mentve.', 'success');
      if(unified)onClose?.();else if(!plan.financing?.current.event)setSection('financing');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Mentési hiba.');
    } finally { setSaving(false); }
  };


  const currentApproval=plan?.clinicalPlan?.approved && !plan.requiresDeviceReview && !dirty;
  const approvedVersion=plan?.history?.find(v=>v.approved);
  const missingDevice=!(plan?.devices?.length||plan?.prosthesisId);
  const finance=plan&&!loading&&<EpisodeFinancingPanel key={episodeId} plan={plan} canEdit={canEdit}
    disabled={saving} planUnsaved={dirty||!!plan.requiresDeviceReview} onStateChange={setFinancingState}
    onChanged={financing=>setPlan(p=>p?{...p,financing}:p)}/>;
  const cancel=async()=>{
    if(unified && dirty && !await confirm('Elveted a terv még nem mentett módosításait?'))return;
    if(blockingConflict){setPlan(blockingConflict);reset(blockingConflict);setBlockingConflict(null);}else if(plan)reset(plan);
    setConflict(false);setError(null);onClose?.();
  };

  if (flowSection === 'financing') {
    if (loading) return <p role="status">Finanszírozás betöltése…</p>;
    if (!plan) return <p role="alert">{error} <button type="button" className="underline" onClick={()=>load()}>Újrapróbálás</button></p>;
    return <section className="card">{finance}</section>;
  }

  return (<>
    <section aria-label="Kezelési terv" className="min-w-0 break-words rounded-xl border border-slate-200 bg-white p-3 sm:p-5 dark:border-slate-700 dark:bg-slate-900">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-lg font-semibold">{plan?.prosthesisLabel||'Kezelési terv'}</h3>
        {plan&&<span className={currentApproval?'inline-flex items-center gap-2 rounded-full bg-teal-50 px-3 py-1 text-sm font-medium text-teal-800 dark:bg-teal-950 dark:text-teal-200':'inline-flex items-center gap-2 rounded-full bg-amber-50 px-3 py-1 text-sm font-medium text-amber-900 dark:bg-amber-950 dark:text-amber-200'}>
          {currentApproval?<ClipboardCheck className="h-4 w-4"/>:<FileText className="h-4 w-4"/>}
          {currentApproval?'Jóváhagyva · '+plan.clinicalPlan?.occurredOn:dirty?'Nem mentett módosítások':plan.requiresDeviceReview?'Ellenőrizendő':'Piszkozat'}
        </span>}
      </div>
      {plan?.requiresDeviceReview&&<p className="mb-3 rounded-xl bg-amber-50 p-3 text-sm text-amber-900">A fogpótlások köre megváltozott. Ellenőrizd a tervet és a finanszírozást. A korábbi jóváhagyás az előző készülékekre szólt.</p>}
      {approvedVersion && !currentApproval && <details className="mb-2 text-sm"><summary className="cursor-pointer font-medium py-3">Jóváhagyott változat · {approvedVersion.occurredOn}</summary>
        <p className="whitespace-pre-wrap">{approvedVersion.description}</p></details>}
      {!unified&&plan&&!loading&&<>
        <div role="group" aria-label="Terv és finanszírozás" className="my-4 grid grid-cols-2 gap-2">
          <button type="button" aria-pressed={section==='plan'} disabled={financingState.dirty||financingState.saving} onClick={()=>setSection('plan')} className={`rounded-xl border p-3 text-left text-sm disabled:opacity-50 ${section==='plan'?'border-blue-600 bg-blue-50 dark:bg-blue-950':'border-slate-200 dark:border-slate-700'}`}><span className="font-semibold">1. Kezelési terv</span><span className="mt-1 block text-xs text-slate-500">{dirty?'Módosítások mentésre várnak':plan.clinicalPlan?.approved?'Klinikailag jóváhagyott':plan.clinicalPlan?'Mentett tervezet':'Kitöltendő'}</span></button>
          <button type="button" aria-pressed={section==='financing'} disabled={dirty||saving||plan.requiresDeviceReview} onClick={()=>setSection('financing')} className={`rounded-xl border p-3 text-left text-sm disabled:opacity-50 ${section==='financing'?'border-blue-600 bg-blue-50 dark:bg-blue-950':'border-slate-200 dark:border-slate-700'}`}><span className="font-semibold">2. Finanszírozás</span><span className="mt-1 block text-xs text-slate-500">{plan.financing?.current.requiresReview?'A terv változása miatt ellenőrizendő':plan.financing?.current.event?'Rögzítve':'Még nincs megadva'}</span></button>
        </div>
        {dirty&&<p className="mb-3 text-xs text-slate-500">Előbb mentsd a tervet; utána annak finanszírozását töltheted ki.</p>}
        {financingState.dirty&&<p className="mb-3 text-xs text-slate-500">A finanszírozásnál a Mentés vagy a Mégse gombbal fejezd be a kitöltést, mielőtt visszatérsz a tervhez.</p>}
      </>}

      <div hidden={!unified&&section!=='plan'}>
      {loading ? <p role="status">Kezelési terv betöltése…</p> : plan ? (
        editing ? <>
          {common ? <label className="block text-sm font-semibold">Tervezett ellátás
            <textarea rows={4} maxLength={MAX_EPISODE_TREATMENT_PLAN_LENGTH} disabled={saving}
              className="mt-2 block w-full rounded-lg border border-slate-300 p-3 text-base font-normal leading-relaxed dark:border-slate-700 dark:bg-slate-950"
              value={draft.common} onChange={e=>{changed();setDraft({...draft,common:e.target.value});}}/>
          </label> : <div className="grid gap-3">
            {sharedEditable&&<label className="block text-sm font-semibold">Közös kezelési terv
              <textarea rows={3} maxLength={MAX_EPISODE_TREATMENT_PLAN_LENGTH} disabled={saving}
                className="mt-2 block w-full rounded-lg border p-3 text-base font-normal dark:bg-slate-950"
                value={draft.common} onChange={e=>{changed();setDraft({...draft,common:e.target.value});}}/>
              <span className="font-normal text-slate-500">A rövid közös terv önmagában is elég. Az állcsontok részleteit külön is megadhatod.</span>
            </label>}
            {jaws.map(({ jaw, label }) => (
              <div key={jaw}>
                <label htmlFor={`treatment-plan-${episodeId}-${jaw}`} className="block mb-2 text-sm font-semibold">{label}</label>
                <textarea id={`treatment-plan-${episodeId}-${jaw}`} value={draft[jaw]} onChange={(e) => {changed();setDraft((current) => ({ ...current, [jaw]: e.target.value }));}} disabled={saving}
                  rows={4} maxLength={MAX_EPISODE_TREATMENT_PLAN_LENGTH}
                  placeholder="Tervezett ellátás, érintett fogak, választott megoldás és indoklás…"
                  className="w-full rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-950 p-3 text-base leading-relaxed text-gray-900 dark:text-gray-100" />
              </div>
            ))}
          </div>}
      {!common && legacy && <div className="mt-3 rounded border border-amber-200 dark:border-amber-700 p-3 text-sm">
        <p className="font-semibold">Korábban rögzített közös terv</p>
        <p className="mt-1">A korábbi szöveg megmaradt. Az állcsont szerinti besorolását Ön adhatja meg.</p>
        <p className="mt-2 whitespace-pre-wrap break-words">{legacy}</p>
        {editing && <div className="mt-2 flex flex-wrap gap-3">
          {jaws.map(j=><button key={j.jaw} type="button" disabled={saving||draft[j.jaw].includes(legacy)} onClick={()=>{changed();setDraft(current=>({...current,[j.jaw]:[current[j.jaw],legacy].filter(Boolean).join('\n\n')}));}} className="underline">{j.jaw==='upper'?'Hozzáadás a felső tervhez':'Hozzáadás az alsó tervhez'}</button>)}
        </div>}
      </div>}
      {plan?.legacyClinicalDescription&&<div className="mt-3 rounded border border-amber-300 p-3 text-sm"><p className="font-semibold">Korábbi külön tervváltozat · összevezetést igényel</p><p className="mt-1 whitespace-pre-wrap">{plan.legacyClinicalDescription}</p><p className="mt-1">A korábbi szöveg megmaradt. Mentés előtt ellenőrizze, mely részei tartoznak az aktuális tervhez.</p>{editing&&common&&<button type="button" className="min-h-11 underline" disabled={saving||draft.common.includes(plan.legacyClinicalDescription)} onClick={()=>{changed();setDraft(d=>({...d,common:[d.common,plan.legacyClinicalDescription].filter(Boolean).join('\n\n')}));}}>Korábbi leírás hozzáadása a piszkozathoz</button>}
        {editing&&!common&&jaws.map(j=><button key={j.jaw} type="button" className="mr-3 mt-2 underline" disabled={saving||draft[j.jaw].includes(plan.legacyClinicalDescription!)} onClick={()=>{changed();setDraft(d=>({...d,[j.jaw]:[d[j.jaw],plan.legacyClinicalDescription].filter(Boolean).join('\n\n')}));}}>{j.jaw==='upper'?'Korábbi leírás hozzáadása a felső tervhez':'Korábbi leírás hozzáadása az alsó tervhez'}</button>)}</div>}

          <details className="mt-2 border-b border-slate-200 dark:border-slate-700" open={!unified||!!flowSection}>
            <summary className="cursor-pointer py-3 text-sm font-medium">Fogábra és fogankénti részletek{details.treatments.length>0&&' ('+details.treatments.length+')'}</summary>
          <EpisodePlanVisual key={episodeId} plan={plan} baselineStateId={details.baselineStateId} treatments={details.treatments} disabled={saving} onChange={treatments=>{changed();setDetails(d=>({...d,treatments}));}}/>
          <details className="mt-4 rounded border p-3" open={!unified}>
            <summary className="cursor-pointer font-medium">Fogszámok és beavatkozások javítása</summary>
            <p className="mt-2 text-sm text-gray-600 dark:text-gray-400">A szöveg önmagában is menthető tervezetként. Grafikus célállapothoz és jóváhagyáshoz dokumentált kiindulási státusz szükséges. A tényleges fogazati státuszt a terv mentése nem módosítja.</p>
            <fieldset className="min-w-0 mt-3 space-y-2"><legend className="text-sm font-medium">Beavatkozások végrehajtási sorrendben</legend>{details.treatments.map((t,i)=><div className="flex flex-wrap gap-2" key={i}>
              <input aria-label={`${i+1}. beavatkozás fogszáma`} type="number" className="w-24 rounded border p-2 dark:bg-gray-900" disabled={saving} value={t.toothNumber} onChange={e=>{changed();setDetails(d=>({...d,treatments:d.treatments.map((x,j)=>i===j?{...x,toothNumber:Number(e.target.value)}:x)}));}}/>
              <select aria-label={`${i+1}. beavatkozás`} className="min-w-0 max-w-full rounded border p-2 dark:bg-gray-900" disabled={saving} value={t.treatmentCode} onChange={e=>{changed();setDetails(d=>({...d,treatments:d.treatments.map((x,j)=>i===j?{...x,treatmentCode:e.target.value}:x)}));}}>{!PLAN_TREATMENT_LABELS[t.treatmentCode]&&<option value={t.treatmentCode}>{t.treatmentCode}</option>}{Object.entries(PLAN_TREATMENT_LABELS).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select>
              <button type="button" className="text-sm underline" disabled={saving} onClick={()=>{changed();setDetails(d=>({...d,treatments:d.treatments.filter((_,j)=>i!==j)}));}}>Eltávolítás</button>
            </div>)}<button type="button" className="text-sm underline" disabled={saving} onClick={()=>{changed();setDetails(d=>({...d,treatments:[...d.treatments,{toothNumber:plan.jaw==='also'?31:11,treatmentCode:'huzas'}]}));}}>Beavatkozás hozzáadása</button></fieldset>

          </details>

          </details>
          <details className="border-b border-slate-200 dark:border-slate-700" open={!unified}>
            <summary className="cursor-pointer py-3 text-sm font-medium">Dátum és forrás</summary>
            <div className="mt-3 grid gap-3 sm:grid-cols-2"><label className="text-sm">Terv dátuma<input type="date" max={budapestToday()} className="mt-1 block w-full rounded border p-2 dark:bg-gray-900" value={details.occurredOn} disabled={saving} onChange={e=>{changed();setDetails(d=>({...d,occurredOn:e.target.value}));}}/></label><label className="text-sm">Dokumentálás forrása<input className="mt-1 block w-full rounded border p-2 dark:bg-gray-900" maxLength={500} value={details.source} disabled={saving} onChange={e=>{changed();setDetails(d=>({...d,source:e.target.value}));}}/></label></div>
          <p className="mt-2 text-xs text-slate-500">A terv készítésének tényleges napját add meg. A mostani rögzítés idejét a rendszer külön megőrzi.</p>

          </details>
          <details className="border-b border-slate-200 pb-1 dark:border-slate-700" open={!unified||!!flowSection||plan.requiresDeviceReview}>
            <summary className="cursor-pointer py-3 text-sm font-medium">Kiindulási státusz és klinikai terv jóváhagyása</summary>
            <label className="block text-sm font-medium">Ellátás előtti dokumentált státusz<select className="mt-2 block w-full rounded-lg border border-slate-200 bg-white p-2.5 text-sm dark:border-slate-700 dark:bg-slate-900" disabled={saving} value={details.baselineStateId??''} onChange={e=>{changed();setDetails(d=>({...d,baselineStateId:e.target.value||null}));}}><option value="">Válassz kiindulási státuszt · nélküle szöveges tervezet menthető</option>{plan.states?.map(s=><option key={s.id} value={s.id}>{s.occurred_on} · {s.note||s.source}</option>)}</select></label>
            {!plan.states?.length&&plan.patientId&&!unified&&<Link className="mt-2 block text-xs underline" href={`/patients/${plan.patientId}/prostheses`}>Kiindulási vizsgálat rögzítése</Link>}

            {missingDevice&&<p className="mt-2 text-sm text-amber-800 dark:text-amber-300">A jóváhagyáshoz először vedd fel a fogpótlást.</p>}
            <label className="flex min-h-11 items-center gap-2 text-sm">
              <input type="checkbox" className="h-5 w-5 shrink-0" disabled={saving||missingDevice||!details.baselineStateId}
                checked={approved} onChange={e=>{setRequestKey(crypto.randomUUID());setApproved(e.target.checked);}}/>
              Ezt a tervváltozatot jóváhagyom
            </label>
            <p className="mb-3 text-sm text-slate-600 dark:text-slate-300">A módosított tervhez új jóváhagyás kell. A korábbi változatok megmaradnak.</p>
          </details>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <span className="mr-auto text-sm text-slate-600 dark:text-slate-300" role="status">{unified?'A mentés a foglalásokat nem módosítja.':dirty?'Mentésre vár':(plan.treatmentPlanUpper || plan.treatmentPlanLower) ? 'Mentett kezelési terv' : 'Nincs még rögzített kezelési terv'}</span>
            {(dirty||onClose)&&<button type="button" disabled={saving} onClick={cancel} className="min-h-11 px-2 text-sm underline">{unified?'Mégse':'Módosítások elvetése'}</button>}
            <button type="button" onClick={save} disabled={!!blockingConflict||(!dirty&&!plan.requiresDeviceReview)||saving||financingState.saving} className="btn-primary min-h-11 text-sm disabled:opacity-50">
              {saving?'Mentés…':conflict?'Áttekintett terv mentése':!unified?'Kezelési terv mentése':approved?'Klinikai terv jóváhagyása':'Piszkozat mentése'}
            </button>
          </div>
        </> : <>
          {common ? <p className="whitespace-pre-wrap">{plan.treatmentPlan||'Még nincs rögzített terv.'}</p> :
          <div className="space-y-3">
            {plan.sharedPlan&&plan.treatmentPlan&&<p className="whitespace-pre-wrap">{plan.treatmentPlan}</p>}
            {jaws.filter(j=>!plan.sharedPlan||(j.jaw==='upper'?plan.treatmentPlanUpper:plan.treatmentPlanLower)).map(j=><div key={j.jaw}>{jaws.length>1&&<p className="font-medium">{j.label}</p>}
            <p className="whitespace-pre-wrap leading-relaxed">{(j.jaw==='upper'?plan.treatmentPlanUpper:plan.treatmentPlanLower)||
              (!plan.clinicalPlan&&repair?.prosthesis_id===plan.prosthesisId&&repair?.plan)||'Még nincs rögzített terv.'}</p>
          </div>)}</div>}
          {!common&&legacy&&<details className="mt-2"><summary className="cursor-pointer py-3 text-sm font-medium">Korábban rögzített közös terv</summary><p className="whitespace-pre-wrap">{legacy}</p></details>}
          {plan.legacyClinicalDescription&&<details><summary className="cursor-pointer py-3 text-sm font-medium">Korábbi külön leírás</summary><p className="whitespace-pre-wrap">{plan.legacyClinicalDescription}</p></details>}
          <details className="mt-2"><summary className="cursor-pointer py-3 text-sm font-medium">Kiindulási státusz és fogábra</summary>
            <EpisodePlanVisual plan={plan} baselineStateId={plan.clinicalPlan?.baselineStateId??null} treatments={plan.clinicalPlan?.treatments??[]}/>
          </details>
        </>
      ) : <button type="button" onClick={()=>load()} className="min-h-11 text-sm underline">Újrapróbálás</button>}
      </div>
      {repair?.plan&&<details className="text-sm"><summary className="cursor-pointer py-3 font-medium">Javítás indításakor rögzített terv</summary><p className="whitespace-pre-wrap">{repair.plan}</p>
        {editing&&plan?.jaw&&plan.prosthesisId===repair.prosthesis_id&&jaws.map(j=><button key={j.jaw} type="button" disabled={saving||draft[j.jaw].includes(repair.plan)}
          className="min-h-11 underline disabled:opacity-50" onClick={()=>{changed();setDraft(d=>({...d,[j.jaw]:[d[j.jaw],repair.plan].filter(Boolean).join('\n\n')}));}}>
          A javítási leírás hozzáadása a piszkozathoz
        </button>)}</details>}
      {!!plan?.history?.length&&<details className="text-sm"><summary className="cursor-pointer font-medium py-3">Tervváltozatok és jóváhagyások</summary>{plan.history.map(v=><article key={v.id} className="mt-3 border-t pt-2"><strong>{v.version}. változat · {v.approved?'jóváhagyott':'tervezet'} · {v.occurredOn}</strong><p className="whitespace-pre-wrap">{v.description||'Üres szöveges tervezet'}</p><p className="text-xs">Forrás: {v.source} · rögzítette: {v.recorder}, {new Date(v.recordedAt).toLocaleString('hu-HU')}</p>{v.previousNarratives&&<details className="mt-2"><summary className="cursor-pointer">Az összevezetés előtt rögzített szövegek</summary>{Object.entries(v.previousNarratives).map(([key,value])=>value&&<p className="mt-1 whitespace-pre-wrap" key={key}><strong>{key==='treatmentPlanUpper'?'Felső':key==='treatmentPlanLower'?'Alsó':'Korábbi közös terv'}:</strong> {value}</p>)}</details>}</article>)}</details>}
      {error && <p role="alert" className="mt-3 text-sm text-red-700 dark:text-red-300">{error}</p>}
      {blockingConflict&&<div className="mt-3 space-y-2 rounded-xl border p-3 text-sm">
        <h4 className="font-semibold">A szerveren mentett friss változat</h4>
        <p className="whitespace-pre-wrap">{[blockingConflict.treatmentPlan,blockingConflict.treatmentPlanUpper,blockingConflict.treatmentPlanLower].filter(Boolean).join('\n\n')}</p>
        <ConflictClinicalSummary plan={blockingConflict}/>
        <button type="button" onClick={cancel} className="min-h-11 underline">Saját piszkozat elvetése és újratöltés</button>
      </div>}
      {conflict && plan && <div className="mt-3 rounded border border-amber-200 dark:border-amber-700 p-3 text-sm">
        <p className="font-semibold">A szerveren mentett friss változat</p>
        <ConflictClinicalSummary plan={plan}/>
        {plan.treatmentPlan&&<p className="whitespace-pre-wrap">{plan.treatmentPlan}</p>}
        <p className="mt-2 font-semibold">Felső állcsont</p><p className="whitespace-pre-wrap break-words">{plan.treatmentPlanUpper || 'Nincs rögzített felső kezelési terv.'}</p>
        <p className="mt-2 font-semibold">Alsó állcsont</p><p className="whitespace-pre-wrap break-words">{plan.treatmentPlanLower || 'Nincs rögzített alsó kezelési terv.'}</p>
      </div>}

    </section>
    {children}
    {!flowSection && (unified ? <details open={financeOpen} onToggle={e=>setFinanceOpen(e.currentTarget.open)} className="rounded-xl border bg-white p-3 dark:border-slate-700 dark:bg-slate-900">
      <summary className="cursor-pointer py-3 font-medium">Árajánlat és finanszírozás{financingState.dirty?' · mentésre vár':plan?.financing?.current.requiresReview?' · korábbi tervhez tartozik':''}</summary>
      {finance}
    </details> : <div hidden={section!=='financing'}>{finance}</div>)}
  </>);
}

/** Historical episodes load their saved plan only when expanded. */
export function EpisodeTreatmentPlanDisclosure({ episodeId, canEdit }: Props) {
  const [open, setOpen] = useState(false);
  return <div className="w-full mt-2">
    <button type="button" onClick={() => setOpen(true)} disabled={open} aria-expanded={open} className="text-sm text-medical-primary underline">Kezelési tervek megtekintése</button>
    {open && <div className="mt-2"><EpisodeTreatmentPlanEditor episodeId={episodeId} canEdit={canEdit} /></div>}
  </div>;
}
