'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { AlertCircle, FileText, X } from 'lucide-react';
import { episodeAnamnesisHref, episodeOverviewHref } from '@/lib/episode-overview';
import type { NeakSelection, NeakExportPlan } from '@/lib/neak-export';
import { logEvent } from '@/lib/event-logger';
import { NeakExportPreview } from './NeakExportPreview';

interface Props {
  patientId: string;
  episodeId?: string | null;
  clinicalReviewId?: string | null;
  standalone: boolean;
  onClose: () => void;
  onUpload?: () => void;
}

const field = 'form-input mt-1 min-h-11 w-full min-w-0 text-base';

export function NeakRequest({ patientId, episodeId, clinicalReviewId, standalone: formOnly, onClose, onUpload }: Props) {
  const [standalone, setStandalone] = useState(formOnly);
  const initial = { episodeId: episodeId || undefined, clinicalReviewId: clinicalReviewId || undefined };
  const [plan, setPlan] = useState<NeakExportPlan>();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');
  const [doctor, setDoctor] = useState('');
  const [stamp, setStamp] = useState('');
  const [preprinted, setPreprinted] = useState(false);
  const [useDoctor, setUseDoctor] = useState(false);
  const [outdated, setOutdated] = useState(false);
  const controller = useRef<AbortController>();
  const printing = useRef<HTMLDivElement>(null);
  const request = plan?.request;
  const chosen: NeakSelection = request?.selection ?? initial;
  const preview = request?.previews?.length;
  const review = episodeAnamnesisHref(patientId, chosen.episodeId, chosen.clinicalReviewId);
  const treatment = episodeOverviewHref(patientId, chosen.episodeId, 'plan');
  const filled = !useDoctor || (doctor.trim().length >= 2 && /^\d{1,20}$/.test(stamp));

  function invalidate() {
    setPlan(old => old?.request ? { ...old, request: { ...old.request, previews: undefined, verified: undefined } } : old);
  }

  async function send(action: 'check' | 'preview' | 'download', selection: NeakSelection, file?: number, only152 = standalone) {
    const endpoint = only152 ? 'generate-equity-request-pdf' : 'export-neak';
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    setPending(true);
    setMessage('');
    if (action !== 'download') invalidate();
    if (action === 'download') logEvent('neak_export_attempt', { patientId });
    try {
      const result = await fetch(`/api/patients/${patientId}/${endpoint}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store', signal: current.signal,
        body: JSON.stringify({ action, selection, file, verified: action === 'download' ? request?.verified : undefined }),
      });
      if (!result.ok) {
        const problem = await result.json().catch(() => ({}));
        throw new Error(problem.error || 'Az ellenőrzés nem sikerült.');
      }
      if (action === 'download') {
        const blob = await result.blob();
        if (!blob.size || current.signal.aborted) return;
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = file == null ? 'NEAK.zip' : request?.previews?.[standalone ? 0 : file]?.name ?? 'FNMT.152.K.pdf';
        document.body.appendChild(link);
        link.click();
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
        logEvent('neak_export_success', { patientId, status: result.status });
      } else {
        const data = await result.json() as NeakExportPlan;
        if (current.signal.aborted) return;
        if (action === 'check' && (!request || selection.episodeId !== chosen.episodeId || selection.clinicalReviewId !== chosen.clinicalReviewId)) {
          setDoctor(data.request?.suggestedDoctor ?? '');
          setStamp('');
          setUseDoctor(false);
        }
        setStandalone(only152);
        setPlan(data);
        setOutdated(false);
        if (action === 'preview') requestAnimationFrame(() => printing.current?.scrollIntoView?.({ block: 'start' }));
      }
    } catch (e) {
      if (current.signal.aborted) return;
      if (action === 'download') logEvent('neak_export_fail', { patientId });
      invalidate();
      setOutdated(true);
      setMessage(e instanceof Error ? e.message : 'Hiba történt a kérelem összeállításakor.');
    } finally {
      if (!current.signal.aborted) setPending(false);
    }
  }

  useEffect(() => {
    void send('check', initial);
    return () => controller.current?.abort();
    // Remounted on patient, episode, review and document changes by PatientDocuments.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const setSelection = (update: NeakSelection) => void send('check', { ...update, preprinted });
  const selectedIds = request?.selection.documentIds ?? [];
  const files = request?.available ?? [];
  const selectedReview = request?.reviews.find(r => r.id === chosen.clinicalReviewId);
  const version = request?.selection.planVersionId;
  const input = { ...chosen, preprinted, doctor: useDoctor ? { name: doctor.trim(), stamp } : undefined };
  return <section aria-label="NEAK-kérelem" className="my-4 min-w-0 bg-white text-sm dark:bg-slate-900 sm:rounded-xl sm:border sm:border-slate-200 sm:p-5 sm:dark:border-slate-700">
    <div className="flex items-center justify-between gap-2">
      <h4 className="text-lg font-semibold">{standalone ? 'Fogorvosi méltányossági kérelem · 152' : 'NEAK-kérelem'}</h4>
      <button type="button" onClick={onClose} className="min-h-11 min-w-11" aria-label="Kérelem bezárása"><X size={20} className="mx-auto"/></button>
    </div>
    {plan && request && <fieldset disabled={pending} className="min-w-0 space-y-4" onKeyDown={e => {
      if (e.key === 'Enter' && e.target instanceof HTMLInputElement) e.preventDefault();
    }}>
      {!formOnly && <label className="flex items-center gap-2 min-h-11">
        <input type="checkbox" className="h-5 w-5 shrink-0" checked={standalone}
          onChange={event => void send('check', chosen, undefined, event.target.checked)} />
        Csak a 152-es nyomtatványt kérem
      </label>}
      <div className="grid min-w-0 gap-3 lg:grid-cols-3">
        <label className="min-w-0 font-medium">Kezelés
          <select className={field} value={chosen.episodeId ?? ''} onChange={e => setSelection({ episodeId: e.target.value })}>
            <option value="" disabled>Válasszon kezelést</option>
            {request.episodes.map(e => <option key={e.id} value={e.id}>{e.title} · {e.day}{e.status === 'closed' ? ' · lezárt' : ''}</option>)}
          </select>
        </label>
        <label className="min-w-0 font-medium">Vizsgálat
          <select className={field} disabled={!request.reviews.length} value={chosen.clinicalReviewId ?? ''} onChange={e => setSelection({ episodeId: chosen.episodeId, clinicalReviewId: e.target.value })}>
            <option value="" disabled>Nincs vizsgálat</option>
            {request.reviews.map(r => <option key={r.id} value={r.id}>{r.effectiveOn} · {r.version}. változat</option>)}
          </select>
        </label>
        <label className="min-w-0 font-medium">Jóváhagyott terv
          <select className={field} disabled={!request.versions.length} value={version ?? ''} onChange={e => setSelection({ episodeId: chosen.episodeId, clinicalReviewId: chosen.clinicalReviewId, planVersionId: e.target.value })}>
            <option value="" disabled>{request.versions.length ? 'Válasszon tervet' : 'Nincs jóváhagyott terv'}</option>
            {request.versions.map(v => <option key={v.id} value={v.id}>{v.day} · {v.version}. változat{v.baseline !== selectedReview?.baseline ? ' · másik státusz' : ''}</option>)}
          </select>
        </label>
      </div>
      {(request.issues.length > 0 || (selectedReview && plan.missingFields.length > 0)) && <div className="rounded-lg bg-amber-50 p-3 text-amber-950 dark:bg-amber-950 dark:text-amber-100">
        {request.issues.map(issue => <p key={issue.message} className="mb-1">{issue.message}{' '}
          {issue.target === 'review' ? <Link className="underline" href={review}>Vizsgálat megnyitása</Link>
            : (issue.target === 'plan' || !request.episodes.length) && <Link className="underline" href={treatment}>Kezelés megnyitása</Link>}
        </p>)}
        {selectedReview && plan.missingFields.map(missing => <p key={missing.key}>{missing.label} hiányzik. <Link className="underline" href={review}>Adatfelülvizsgálat</Link></p>)}
      </div>}
      {version && <>
        {!standalone && <details open={!preview} className="rounded-lg border border-slate-200 p-3 dark:border-slate-700">
          <summary className="cursor-pointer font-semibold">Árajánlat és mellékletek ({selectedIds.length})</summary>
          <p className="my-2">Csak a kiválasztott kezeléshez tartozó iratokat jelölje meg. Az eredetiket külön is megnyithatja.</p>
          {files.map(doc => <div key={doc.id} className="flex flex-wrap items-center justify-between gap-x-3 border-t border-slate-200 dark:border-slate-700">
            <label className="flex min-h-11 min-w-0 flex-1 items-center gap-3 py-2">
              <input type="checkbox" className="h-5 w-5 shrink-0" checked={selectedIds.includes(doc.id)}
                onChange={e => setSelection({ ...chosen, documentIds: e.target.checked ? [...selectedIds, doc.id] : selectedIds.filter(id => id !== doc.id) })}/>
              <span className="min-w-0 [overflow-wrap:anywhere]">{doc.filename}<small className="block text-xs">{[doc.day, doc.quote && 'Árajánlat', doc.op && 'OP', doc.linked ? 'Kapcsolt irat' : 'Kézi választás'].filter(Boolean).join(' · ')}</small></span>
            </label>
            <a className="flex min-h-11 items-center underline" href={`/api/patients/${patientId}/documents/${doc.id}?inline=true`} target="_blank" rel="noopener noreferrer">Megnyitás</a>
          </div>)}
          {plan.missingDocRules.map(r => <p key={r.tag} className="my-1 font-semibold text-amber-800 dark:text-amber-200">{r.label} szükséges ({r.actualCount} / {r.minCount}).</p>)}
          {onUpload && <button type="button" onClick={onUpload} className="min-h-11 underline">Dokumentum feltöltése</button>}
        </details>}
        <label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={useDoctor} onChange={e => { invalidate(); setUseDoctor(e.target.checked); }}/>Az ellenőrzött orvosi adatok feltüntetése a 152-es lapon</label>
        {useDoctor && <div className="grid gap-3 sm:grid-cols-2">
          <label>Fogorvos neve<input className={field} value={doctor} maxLength={120} onChange={e => { invalidate(); setDoctor(e.target.value); }}/></label>
          <label>Pecsétszám<input className={field} inputMode="numeric" placeholder="Pecsétszám" value={stamp} maxLength={20} onChange={e => { invalidate(); setStamp(e.target.value); }}/></label>
        </div>}
        {!standalone && <label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={preprinted} onChange={e => { invalidate(); setPreprinted(e.target.checked); }}/>Előnyomott levélpapír használata a négy klinikai irathoz</label>}
        <div className="rounded-lg bg-amber-50 p-3 text-amber-950 dark:bg-amber-950 dark:text-amber-100">
          <h5 className="mb-1 flex items-center gap-2 font-semibold"><AlertCircle size={16}/> Ellenőrzés és kézi pótlás</h5>
          {plan.warnings.filter(w => !(useDoctor && w.startsWith('A fogorvos')) && !(standalone && w.startsWith('A páciensnyomtatvány'))).map(w => <p className="my-1 [overflow-wrap:anywhere]" key={w}>{w}</p>)}
          <Link className="inline-flex min-h-11 items-center underline" href={review}>Vizsgálati adatok ellenőrzése</Link>
        </div>
        {plan.limitErrors.map(e => <p key={e.code} role="alert">{e.message}</p>)}
        {!preview && <button type="button" disabled={!plan.isReady || !filled || outdated} className="btn-primary inline-flex min-h-11 items-center justify-center disabled:opacity-50" onClick={() => void send('preview', input)}>
          <FileText size={17} className="mr-2"/> Nyomtatási kép
        </button>}
      </>}
      {!!preview && <div ref={printing} className="scroll-mt-32">
        <NeakExportPreview files={request.previews!} standalone={standalone} onDownload={file => void send('download', input, file)} onEdit={invalidate}/>
      </div>}
    </fieldset>}
    {pending && <p role="status" className="mt-2">Iratok ellenőrzése…</p>}
    {message && <div role="alert" className="my-3 text-red-700 dark:text-red-300"><p>{message}</p>
      <button type="button" className="min-h-11 underline" onClick={() => setSelection(chosen)}>Újraellenőrzés</button>
    </div>}
  </section>;
}
