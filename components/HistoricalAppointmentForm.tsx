'use client';
import { useEffect, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { CheckCircle2, Link2, XCircle } from 'lucide-react';
import { useRemoteData } from '@/hooks/useRemoteData';
import { budapestToday } from '@/lib/aftercare/model';
import { APPOINTMENT_TYPE_OPTIONS } from '@/lib/appointment-constants';
import { buildVisitGroups, mapVisitsResponse, mapWorkPhasesResponse, phaseScopeText } from './visit-plan/visit-plan-types';
import { plannerGroups, toPlannerVisit } from './visit-plan/planner/live';
import { dayKey, time } from './visit-plan/planner/model';
import { PlannerDialog } from './visit-plan/planner/PlannerDialog';
import { OutcomeDialog } from './visit-plan/planner/OutcomeDialog';
import { LinkAppointmentDialog } from './visit-plan/planner/LinkAppointmentDialog';
import {
  appointmentInstant, linkTargets, unassignedAppointments, type LinkInput,
  type OutcomeInput, type OutcomeOptions, type PreviousAppointment,
} from './visit-plan/planner/outcome';
import './visit-plan/planner/planner.css';

type Saved = (id: string, outcome?: OutcomeInput['appointmentStatus']) => void | Promise<void>;
type LinkAppointment = (input: LinkInput, appointment: PreviousAppointment) => Promise<void>;
type Props = {
  patientId: string;
  episodeId?: string | null;
  onSaved: Saved;
  onLinked?: Saved;
  onCancel: () => void;
};
type Options = OutcomeOptions & { episodes: { id: string; label: string; status: string }[] };
type GeneralInput = Omit<OutcomeInput, 'episodeId' | 'workPhaseId' | 'visitId'> & { episodeId: string | null };
type Plan = { workPhases: unknown[]; visits: unknown[] };

// Viewing a past attendance must not reconcile, move or create any appointments.
function useSteps(episodeId?: string) {
  const [plan, setPlan] = useState<Plan | null | undefined>();
  const [attempt, retry] = useState(0);
  useEffect(() => {
    if (!episodeId) return;
    const controller = new AbortController();
    setPlan(undefined);
    fetch('/api/episodes/' + encodeURIComponent(episodeId) + '/work-phases', {
      credentials: 'include', cache: 'no-store', signal: controller.signal, headers: { 'X-Plan-Read-Only': '1' },
    }).then(async r => {
      const result = await r.json();
      if (!r.ok || !Array.isArray(result.workPhases) || !Array.isArray(result.visits)) throw new Error();
      if (!controller.signal.aborted) setPlan(result);
    }).catch(() => { if (!controller.signal.aborted) setPlan(null); });
    return () => controller.abort();
  }, [episodeId, attempt]);

  const phases = mapWorkPhasesResponse(plan?.workPhases);
  const catalog = useRemoteData<{ items: { stepCode: string; labelHu: string }[] }>(
    phases.some(p => !p.customLabel && !p.treatmentLabel) ? '/api/step-catalog' : null,
  );
  const labels = new Map(catalog.data?.items?.map(item => [item.stepCode, item.labelHu]));
  const groups = plannerGroups(buildVisitGroups(phases, mapVisitsResponse(plan?.visits)).groups);
  const plannerVisits = groups.map(group => toPlannerVisit(group, p => {
    const name = p.customLabel || p.treatmentLabel || labels.get(p.stepCode) || p.stepCode?.replace(/_/g, ' ') || 'Munkafázis';
    return [name, phaseScopeText(p)].filter(Boolean).join(' · ');
  }, new Map(), {
    itemByWorkPhaseId: new Map(), rowStateFor: () => 'NEEDS_REVIEW', blockedItem: null, loading: false, convertAllBusy: false,
  }));
  const visits = plannerVisits.flatMap((visit, index) => {
    if (!groups[index].primaries.some(p => p.status === 'pending' || p.status === 'scheduled')) return [];
    if (visit.status !== 'open' && visit.status !== 'booked') return [];
    const label = [index + 1 + '. alkalom', visit.title, visit.title !== visit.phase?.label && visit.phase?.label,
      visit.actual && dayKey(visit.actual)].filter(Boolean).join(' · ');
    return [{ visit, label }];
  });
  return { visits, plannerVisits, plan, retry: () => retry(n => n + 1) };
}

export function HistoricalAppointmentForm(props: Props) {
  // One entry point is inside PatientForm. Keep the two forms and their
  // submit events separate, even when React bubbles through a portal.
  if (typeof document === 'undefined') return null;
  return createPortal(<div className="vp-root" onSubmit={event => event.stopPropagation()}>
    <HistoricalDialog key={props.patientId} {...props} />
  </div>, document.body);
}

const title = 'Korábbi megtörtént időpont felvétele';

function HistoricalDialog(props: Props) {
  const url = '/api/patients/' + encodeURIComponent(props.patientId) + '/historical-appointments';
  const records = useRemoteData<Options>(url);
  const options = records.data;
  const [chosen, setChosen] = useState<string>();
  const [saving, setSaving] = useState(false);
  const active = options?.episodes.filter(ep => ep.status === 'open') ?? [];
  const episode = options?.episodes.find(ep => ep.id === (chosen ?? props.episodeId ?? (active.length === 1 ? active[0].id : '')));

  async function submit(body: GeneralInput | OutcomeInput | LinkInput, appointment?: PreviousAppointment) {
    setSaving(true);
    try {
      const response = await fetch(appointment ? url + '/link' : url, {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok || !result?.appointmentId) throw new Error(result?.error || 'Az időpont nem rögzíthető.');
      if (appointment) {
        if (result.appointmentId !== appointment.id) throw new Error('Az időpont megváltozott. Frissítsd az adatokat.');
        const status = appointment.status === 'completed' || appointment.status === 'unsuccessful' ? appointment.status : undefined;
        await (props.onLinked ?? props.onSaved)(appointment.id, status);
      } else if ('appointmentStatus' in body) {
        await props.onSaved(result.appointmentId, body.appointmentStatus);
      }
    } finally { setSaving(false); }
  }
  if (!options) return <PlannerDialog title={title} onClose={props.onCancel}>
    {records.status === 'error'
      ? <p role="alert">Az időpontok nem tölthetők be. <button type="button" className="underline" onClick={records.retry}>Újrapróbálás</button></p>
      : <p role="status">Adatok betöltése…</p>}
  </PlannerDialog>;
  return <Entry key={episode?.id ?? ''} episode={episode} choose={setChosen} options={options} onSave={submit} onLink={submit}
    saving={saving} onClose={props.onCancel} reload={records.retry} />;
}

function Entry({ episode, choose, options, saving, onSave, onLink, onClose, reload }: {
  episode?: Options['episodes'][number]; choose: (value: string) => void; options: Options; saving: boolean;
  onSave: (body: GeneralInput | OutcomeInput) => Promise<void>; onLink: LinkAppointment; onClose: () => void; reload: () => void;
}) {
  const active = episode?.status === 'open';
  const { plan, visits, plannerVisits, retry } = useSteps(active ? episode.id : undefined);
  const [choice, setChoice] = useState('');
  const selected = visits.find(({ visit }) => visit.phase?.id === choice)?.visit;

  const linkable = active ? unassignedAppointments(options, episode.id)
    .filter(appointment => linkTargets(plannerVisits, appointment).length > 0) : [];

  if (active && choice === 'link') return <LinkAppointmentDialog episodeId={episode.id} patientName={episode.label || 'Aktív kezelés'}
    visits={plannerVisits} options={{ ...options, appointments: linkable }} onSave={onLink} onClose={() => setChoice('')} />;
  if (selected && episode) return <OutcomeDialog visit={selected} patientName={episode.label || 'Aktív kezelés'} options={options} loading={false}
    documentation={{ episodeId: episode.id, onSaved: () => {} }} onRetry={reload} onClose={() => setChoice('')} onSave={onSave} />;

  return <PlannerDialog title={title} onClose={onClose} busy={saving}>
    {options.episodes.length > 0 && <div className="vp-document">
      <fieldset disabled={saving}>
        <label>Epizód
          <select value={episode?.id ?? ''} onChange={e => choose(e.target.value)}>
            <option value="">Általános vizit / nincs kijelölt epizód</option>
            {options.episodes.map(ep => <option key={ep.id} value={ep.id}>{ep.label} ({ep.status === 'open' ? 'aktív' : ep.status === 'paused' ? 'szünetel' : 'lezárt'})</option>)}
          </select>
        </label>
        {active && <>
          {linkable.length > 0 && !choice && <button type="button" className="vp-primary" style={{ whiteSpace: 'normal' }} onClick={() => setChoice('link')}>
            <Link2 />Meglévő időpont hozzárendelése ({linkable.length})
          </button>}
          <label>Kezelési lépés
            <select value={choice} onChange={e => setChoice(e.target.value)}>
              <option value="">Válassz lépést vagy önálló vizitet</option>
              {visits.map(({ visit, label }) => <option key={visit.id} disabled={!visit.phase} value={visit.phase?.id ?? visit.id}>
                {label}{!visit.phase && ' · Előbb vond össze a munkafázisokat a tervben'}
              </option>)}
              <option value="general">Önálló vizit · lépés nélkül</option>
            </select>
          </label>
          {plan === undefined ? <p role="status">Kezelési lépések betöltése…</p> : plan === null
            ? <p role="alert">A kezelési terv nem tölthető be. <button type="button" className="underline" onClick={retry}>Újrapróbálás</button></p>
            : !visits.length && <p>Nincs nyitott lépés a kezelési tervben.</p>}
        </>}
      </fieldset>
    </div>}
    {(!active || choice === 'general') && <GeneralVisit episodeId={episode?.id ?? null} options={options} onSave={onSave} busy={saving} />}
  </PlannerDialog>;
}

function GeneralVisit({ episodeId, options, onSave, busy }: {
  episodeId: string | null; options: Options; busy: boolean; onSave: (body: GeneralInput) => Promise<void>;
}) {
  const [requestKey] = useState(() => crypto.randomUUID());
  const [date, setDate] = useState(budapestToday), [clock, setClock] = useState(''), [exact, setExact] = useState(false);
  const [clinician, setClinician] = useState(options.clinicians.length === 1 ? options.clinicians[0].id : '');
  const [type, setType] = useState('munkafazis'), [source, setSource] = useState('Korabeli karton');
  const [notes, setNotes] = useState(''), [minutes, setMinutes] = useState(''), [selected, setSelected] = useState('');
  const [outcome, setOutcome] = useState<OutcomeInput['appointmentStatus']>(), [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const choices = options.appointments.filter(a => a.day === date && !a.status && !a.documented &&
    a.unassigned !== false && !a.workPhaseId && !a.visitId && (!a.episodeId || a.episodeId === episodeId));
  const existing = choices.find(a => a.id === selected);
  const clinicianId = existing?.clinicianId || clinician;
  const occurredAt = existing ? (existing.timePrecision === 'day' ? null : existing.startTime)
    : exact && date && clock ? appointmentInstant(date, clock) : null;
  const dateError = !existing && exact && clock && date && !occurredAt ? 'Ez az idő az óraátállítás miatt nem egyértelmű. Pontos idő nélkül a nap is rögzíthető.'
    : date > budapestToday() || (occurredAt && Date.parse(occurredAt) > Date.now()) ? 'Csak már megtörtént alkalom rögzíthető.' : '';
  const failed = outcome === 'unsuccessful';
  const invalid = !outcome || (failed && reason.trim().length < 5) || !source.trim() || !date || !clinicianId ||
    !!dateError || (selected ? !existing : exact && !occurredAt);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (busy || invalid || !outcome) return;
    setError('');
    try {
      await onSave({
        requestKey, occurredOn: date, occurredAt, precision: occurredAt ? 'exact' : 'day', appointmentStatus: outcome,
        clinicianId, episodeId, appointmentType: existing?.appointmentType || type, clinicalMinutes: minutes ? Number(minutes) : null,
        source: source.trim(), notes: notes.trim(), existingAppointmentId: existing?.id ?? null, expectedVersion: existing?.rowVersion,
        ...(failed && { reason: reason.trim() }),
      });
    } catch (e) { setError((e as Error).message); }
  }

  return <form className="vp-document" onSubmit={save} aria-label="Önálló vizit">
    <fieldset disabled={busy}>
      <p>Az időpont bekerül a kartonba és a naptárba. A kezelési terv lépései változatlanok maradnak.</p>
      <div className="vp-inputs">
        <label>Mikor történt?<input required type="date" max={budapestToday()} value={date} onChange={e => { setDate(e.target.value); setSelected(''); }} /></label>
        <label>Ellátó orvos<select required value={clinicianId} disabled={!!existing?.clinicianId} onChange={e => setClinician(e.target.value)}>
          <option value="">Válassz orvost</option>{options.clinicians.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select></label>
      </div>
      {choices.length > 0 && <label>Már meglévő időponthoz kapcsolás<select value={selected} onChange={e => setSelected(e.target.value)}>
        <option value="">Új korábbi időpont létrehozása</option>
        {choices.map(a => <option key={a.id} value={a.id}>{a.day} · {a.timePrecision === 'day' ? 'Pontos idő nem ismert' : time(a.startTime)} · {options.clinicians.find(c => c.id === a.clinicianId)?.name}</option>)}
      </select></label>}
      {!existing && <label style={{ flexDirection: 'row', alignItems: 'center' }}>
        <input style={{ width: 'auto', minHeight: 0 }} type="checkbox" checked={exact} onChange={e => setExact(e.target.checked)} />
        A pontos óra és perc is ismert
      </label>}
      {!existing && exact && <label>Tényleges kezdés<input type="time" required value={clock} onChange={e => setClock(e.target.value)} /></label>}
      {dateError && <p className="text-red-700" role="alert">{dateError}</p>}
      <div className="vp-inputs">
        <label>Ellátás típusa<select disabled={!!existing?.appointmentType} value={existing?.appointmentType || type} onChange={e => setType(e.target.value)}>
          {APPOINTMENT_TYPE_OPTIONS.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
        </select></label>
        <label>Klinikai idő percben, ha ismert<input type="number" min={1} max={1440} value={minutes} onChange={e => setMinutes(e.target.value)} /></label>
      </div>
      <label>Dokumentálás forrása<input required maxLength={500} value={source} onChange={e => setSource(e.target.value)} /></label>
      <div role="group" aria-label="Az alkalom eredménye" className="vp-decision">
        <button type="button" aria-pressed={outcome === 'completed'} onClick={() => setOutcome('completed')}><CheckCircle2 />Sikeres</button>
        <button type="button" aria-pressed={failed} onClick={() => setOutcome('unsuccessful')}><XCircle />Sikertelen</button>
      </div>
      {failed && <label>Miért nem sikerült?<textarea required minLength={5} maxLength={2000} rows={2} placeholder="Legalább 5 karakter" value={reason} onChange={e => setReason(e.target.value)} /></label>}
      <label>Megjegyzés<textarea rows={2} maxLength={10000} value={notes} onChange={e => setNotes(e.target.value)} /></label>
      {error && <p role="alert" className="text-red-700">{error}</p>}
      <button type="submit" disabled={invalid || busy} className="vp-primary">{busy ? 'Mentés…' : 'Korábbi időpont mentése'}</button>
    </fieldset>
  </form>;
}
