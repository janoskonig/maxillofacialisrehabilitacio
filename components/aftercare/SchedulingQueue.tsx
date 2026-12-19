'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { CalendarDays, CalendarCheck, ListTree, RefreshCw, RotateCcw } from 'lucide-react';
import { DELAY_REASONS, NEXT_ACTIONS, budapestToday, slotSecured, type CareAppointment, type SchedulingRequest } from '@/lib/aftercare/model';
import { groupSchedulingRequests, type SchedulingGroup } from '@/lib/aftercare/scheduling-groups';
import { treatmentPlannerHref } from '@/lib/treatment-workspace';
import { CapacityForecastChart } from '@/components/charts/CapacityForecastChart';
import { appointmentDate, Field, inputClass, Options, panel, requestJson, shortDate } from './Fields';

type Draft = Pick<SchedulingRequest, 'appointmentId' | 'appointmentStart' | 'delayReason'>;

function original(request: SchedulingGroup): Draft {
  return {
    appointmentId: request.slotSecured ? request.appointmentId : null,
    appointmentStart: request.slotSecured ? request.appointmentStart : null,
    delayReason: request.delayReason,
  };
}

export function SchedulingQueue() {
  const [requests, setRequests] = useState<SchedulingRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState<'unsecured' | 'all' | 'secured'>('unsecured');
  const [active, setActive] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [exporting, setExporting] = useState(false);
  const [showReports, setShowReports] = useState(false);
  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const data = await requestJson<{ requests: SchedulingRequest[] }>('/api/aftercare/queue');
      setRequests(data.requests);
      setDrafts({});
      setActive(null);
    } catch (e) { setError((e as Error).message); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const today = budapestToday();
  const groups = groupSchedulingRequests(requests);
  const shown = groups.filter((r) => filter === 'all' || (filter === 'secured' ? r.slotSecured : !r.slotSecured));
  async function exportResearch() {
    setExporting(true); setError('');
    try {
      const data = await requestJson<unknown>('/api/aftercare/research-export', {});
      const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
      const a = document.createElement('a'); a.href = url; a.download = `prosthesis-workload-${today}.json`; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) { setError((e as Error).message); }
    finally { setExporting(false); }
  }
  return <div className="space-y-4 text-gray-900 dark:text-gray-100">
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-[#143c3c] p-4 text-white">
      <div className="max-w-xl">
        <h2 className="flex items-center gap-2 font-semibold"><CalendarCheck size={18} aria-hidden />Visszarendelések kezelése</h2>
        <p className="mt-1 text-sm text-teal-50">Kapcsold a beteg lefoglalt időpontját a visszarendeléshez, majd mentsd a módosítást.</p>
      </div>
      <Link prefetch={false} href="/calendar" className="inline-flex items-center gap-2 rounded-lg bg-[#e7f4ef] px-3 py-2 text-sm font-medium text-[#143c3c]">
        <CalendarDays size={16} aria-hidden />Naptár
      </Link>
    </div>
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div><p className="text-sm text-gray-500 dark:text-gray-400">{loading ? 'Betöltés…' : `${groups.filter((r) => !r.slotSecured).length} időpontra vár · ${groups.filter((r) => !r.slotSecured && r.dueOn < today).length} határidőn túl`}</p></div>
      <div className="flex items-end gap-2"><Field label="Mutasd"><select className={inputClass} value={filter} onChange={(e) => setFilter(e.target.value as typeof filter)}>
        <option value="unsecured">Időpontra vár</option><option value="secured">Időpontja van</option><option value="all">Minden kérés</option></select></Field>
        <button type="button" aria-label="Frissítés" className="btn-secondary" disabled={loading} onClick={load}><RefreshCw className="h-4 w-4" /></button>
      </div>
    </div>
    {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950 dark:text-red-200">{error}</p>}
    {!loading && <div className="divide-y divide-gray-200 rounded-lg border border-gray-200 bg-white dark:divide-gray-800 dark:border-gray-800 dark:bg-gray-900">
      {shown.map((r) => <section key={r.members.map((m) => `${m.id}:${m.version}`).join('|')} className="p-4">
        <div className="flex flex-wrap items-center justify-between gap-3"><div className="min-w-0 flex-1">
          <Link prefetch={false} href={`/patients/${r.patientId}/stages?episodeId=${r.episodeId}&view=aftercare#gondozas`} className="font-medium text-teal-800 hover:underline dark:text-teal-200">{r.patientName}</Link>
          <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">{r.source === 'delivery_review' ? 'Háromhavi kontroll' : r.nextAction.split(',').map((key) => NEXT_ACTIONS[key as keyof typeof NEXT_ACTIONS] || key).join(', ')} · {r.prosthesisLabels}</p>
          {r.slotSecured && <p className="mt-1 text-sm text-teal-700 dark:text-teal-300">{appointmentDate(r.appointmentStart)}</p>}
          {r.delayReason !== 'none' && <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">Késés: {DELAY_REASONS[r.delayReason]}</p>}
        </div>
          <p className={`text-sm ${!r.slotSecured && r.dueOn < today ? 'font-medium text-amber-800 dark:text-amber-300' : 'text-gray-600 dark:text-gray-300'}`}>{shortDate(r.dueOn)}</p>
          <button className="btn-secondary text-sm" aria-expanded={active === r.id} onClick={() => setActive(active === r.id ? null : r.id)}>{active === r.id ? 'Bezárás' : 'Időpont'}</button>
        </div>
        {r.slotSecured && ['completed', 'unsuccessful'].includes(r.appointmentStatus ?? '') && <p className="mt-2 text-xs text-amber-800 dark:text-amber-300">Megjelent; a {r.source === 'delivery_review' ? 'követés' : 'vizit'} dokumentációja még nem teljes.</p>}
        {drafts[r.id] && <p role="status" className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-200">
          Tervezet · {drafts[r.id].appointmentId ? appointmentDate(drafts[r.id].appointmentStart) : 'Nincs kapcsolt időpont'} · {DELAY_REASONS[drafts[r.id].delayReason]}
        </p>}
        {active === r.id && <QueueEditor onSaved={load} request={r} draft={drafts[r.id]} onChange={(value) => setDrafts(prev => {
          const next = { ...prev };
          if (value) next[r.id] = value;
          else delete next[r.id];
          return next;
        })} />}
      </section>)}
      {!shown.length && <p className="p-4 text-sm text-gray-500 dark:text-gray-400">Nincs ilyen visszarendelés.</p>}
    </div>}
    <details className="text-sm" onToggle={(e) => setShowReports(e.currentTarget.open)}><summary className="cursor-pointer text-gray-500 dark:text-gray-400">Összesítések és kutatási export</summary>
      {showReports && <div className="mt-3 space-y-4">
        <p>A rendszer naplózza a kutatási exportot. A fájl csak a rögzített adatokat tartalmazza.</p>
        <button className="btn-secondary" disabled={exporting} onClick={exportResearch}>{exporting ? 'Exportálás…' : 'Kutatási export'}</button>
        <div className={panel}><CapacityForecastChart /></div></div>}
    </details>
  </div>;
}

function QueueEditor({ request, draft, onChange, onSaved }: {
  onSaved: () => Promise<void>;
  request: SchedulingGroup;
  draft?: Draft;
  onChange: (value: Draft | null) => void;
}) {
  const [appointments, setAppointments] = useState<CareAppointment[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const baseline = original(request);
  const value = draft ?? baseline;
  const episodes = Array.from(new Set(request.members.map(member => member.episodeId)));
  // A grouped appointment must be later than every request it would cover.
  const requestedOn = request.members.reduce((last, m) => m.requestedOn > last ? m.requestedOn : last, request.requestedOn);
  useEffect(() => {
    let cancelled = false;
    requestJson<{ appointments: CareAppointment[] }>(`/api/patients/${request.patientId}/aftercare`)
      .then(data => {
        if (cancelled) return;
        setAppointments(data.appointments.filter(a => slotSecured(a.appointmentStatus, a.id) && a.occurredOn > requestedOn
          && (request.source !== 'delivery_review' || a.occurredOn >= request.dueOn)));
      })
      .catch(e => { if (!cancelled) setError(e.message); });
    return () => { cancelled = true; };
  }, [request.patientId, requestedOn, request.dueOn, request.source]);

  async function save() {
    if (busy || !draft) return;
    setBusy(true); setError('');
    let updated = 0;
    try {
      for (const member of request.members) {
        await requestJson('/api/aftercare/queue/' + member.id, {
          appointmentId: value.appointmentId, delayReason: value.delayReason, expectedVersion: member.version,
        }, 'PATCH');
        updated++;
      }
      await onSaved();
    } catch (e) {
      setError((updated ? updated + ' visszarendelés mentve. A többihez frissítsd a listát. ' : '') + (e as Error).message);
    } finally { setBusy(false); }
  }
  function update(changes: Partial<Draft>) {
    const next = { ...value, ...changes };
    onChange(next.appointmentId === baseline.appointmentId && next.delayReason === baseline.delayReason ? null : next);
  }

  return <div className="mt-3 space-y-3 rounded-xl border border-[#d9e5e1] bg-[#e7f4ef] p-3 dark:border-teal-900 dark:bg-teal-950/50">
    <p className="text-sm">A kapcsolat megszüntetésekor a lefoglalt időpont megmarad a naptárban.</p>
    <div className="grid gap-3 sm:grid-cols-2">
      <Field label="Időpont a beteghez">
        <select className={inputClass} disabled={!appointments || busy} value={value.appointmentId ?? ''}
          onChange={event => {
            const appointment = appointments?.find(a => a.id === event.target.value);
            update({ appointmentId: appointment?.id ?? null, appointmentStart: appointment?.startTime ?? null });
          }}>
          <option value="">Nincs kapcsolt időpont</option>
          {value.appointmentId && !appointments?.some(a => a.id === value.appointmentId) &&
            <option disabled value={value.appointmentId}>{appointmentDate(value.appointmentStart)}</option>}
          {appointments?.map(a => <option key={a.id} value={a.id}>{appointmentDate(a.startTime)} · {a.clinician}</option>)}
        </select>
      </Field>
      <Field label="Késés oka">
        <select className={inputClass} disabled={busy} value={value.delayReason}
          onChange={event => update({ delayReason: event.target.value as Draft['delayReason'] })}>
          <Options options={DELAY_REASONS} />
        </select>
      </Field>
    </div>
    {error ? <p role="alert" className="text-sm text-red-800 dark:text-red-200">{error}</p>
      : !appointments ? <p className="text-sm">Időpontok betöltése…</p>
      : !appointments.length && <p className="text-sm">Nincs a kéréshez kapcsolható időpont.</p>}
    <div className="flex flex-wrap items-center gap-3 text-sm">
      <button type="button" className="btn-primary" disabled={busy || !appointments || !draft} onClick={save}>{busy ? 'Mentés…' : 'Mentés'}</button>
      {episodes.map((episode, index) => <Link key={episode} prefetch={false} href={treatmentPlannerHref(request.patientId, episode) + (episode ? '&' : '?') + 'appointments=1'}
        className="inline-flex items-center gap-2 rounded-lg bg-[#08766b] px-3 py-2 font-medium text-white hover:bg-teal-800">
        <ListTree size={16} aria-hidden />Treatment Flow{episodes.length > 1 && ` · ${index + 1}. kezelés`}
      </Link>)}
      {draft && <button type="button" className="inline-flex items-center gap-1 font-medium text-teal-900 dark:text-teal-200" disabled={busy} onClick={() => onChange(null)}>
        <RotateCcw size={15} aria-hidden />Visszaállítás
      </button>}
    </div>
  </div>;
}
