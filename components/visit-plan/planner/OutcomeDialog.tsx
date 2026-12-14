import { useState, type FormEvent } from 'react';
import { Check, CheckCircle2, XCircle } from 'lucide-react';
import { UNSUCCESSFUL_REASON_TEMPLATES } from '@/lib/unsuccessful-attempt-templates';
import { dateLabel, dayKey, time, type PlannerVisit } from './model';
import { appointmentInstant, compatible, needsOutcome, type Documentation, type OutcomeInput, type OutcomeOptions, type PreviousAppointment } from './outcome';
import { PlannerDialog } from './PlannerDialog';

function label(a: PreviousAppointment) {
  return dateLabel(a.day, true) + (a.timePrecision === 'day' ? '' : ' · ' + time(a.startTime));
}

export function Attempts({ items }: { items: PreviousAppointment[] }) {
  if (!items.length) return null;
  return <section className="vp-attempts" aria-label="Dokumentált alkalmak">
    {items.map(a => <div data-failed={a.status === 'unsuccessful'} key={a.id}>
      {a.status === 'completed' ? <CheckCircle2 /> : <XCircle />}
      <div><strong>{a.status === 'completed' ? 'Sikeres' : 'Sikertelen próba'}</strong> · {label(a)}
        {a.unsuccessfulReason && <p>{a.unsuccessfulReason}</p>}
        {a.completionNotes && a.completionNotes !== a.unsuccessfulReason && <p>{a.completionNotes}</p>}
        {a.documented && a.recordedAt && <small>
          {a.source && a.source + ' · '}Rögzítve {dateLabel(a.recordedAt, true)} {time(a.recordedAt)}
          {a.clinicalMinutes && ' · ' + a.clinicalMinutes + ' perc'}
        </small>}
      </div>
    </div>)}
  </section>;
}

type Props = {
  visit: PlannerVisit;
  patientName: string;
  options?: OutcomeOptions;
  documentation: Documentation;
  onClose: () => void;
  onSave: (input: OutcomeInput) => Promise<void>;
  onRetry: () => void;
  loading: boolean;
};

export function OutcomeDialog({ visit, patientName, options, documentation, onClose, onSave, onRetry, loading }: Props) {
  const [key] = useState(() => crypto.randomUUID());
  const due = needsOutcome(visit);
  const future = visit.status === 'booked' && !due;
  const [selected, setSelected] = useState(due ? visit.appointmentId : '');
  const [day, setDay] = useState('');
  const [clock, setClock] = useState('');
  const [minutes, setMinutes] = useState('');
  const [clinician, setClinician] = useState<string>();
  const [source, setSource] = useState(due ? 'Eredmény rögzítése a kezelési tervben' : 'Szóbeli egyeztetés');
  const [outcome, setOutcome] = useState<OutcomeInput['appointmentStatus']>();
  const [notes, setNotes] = useState('');
  const [extra, setExtra] = useState('');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const today = dayKey(new Date().toISOString());
  const choices = options?.appointments.filter(a => compatible(a, documentation.episodeId, visit)) ?? [];
  const existing = choices.find(a => a.id === selected);
  const clinicianId = existing?.clinicianId || clinician ||
    options?.clinicians.find(c => c.id === documentation.clinicianId)?.id ||
    (options?.clinicians.length === 1 ? options.clinicians[0].id : '');
  const occurredOn = existing?.day || day;
  const occurredAt = existing ? (existing.timePrecision === 'day' ? null : existing.startTime)
    : clock && day ? appointmentInstant(day, clock) : null;
  const dateError = !existing && clock && day && !occurredAt ? 'Ez az idő az óraátállítás miatt nem egyértelmű. Pontos idő nélkül a nap is rögzíthető.'
    : occurredOn > today || (occurredAt && Date.parse(occurredAt) > Date.now()) ? 'Csak már megtörtént alkalom rögzíthető.' : '';
  const invalid = !outcome || !occurredOn || !clinicianId || !!dateError ||
    (outcome === 'completed' ? !notes.trim() : reason.trim().length < 5);
  const failed = outcome === 'unsuccessful';
  const unavailable = !options || (!!(due || selected) && !existing) || !visit.phase;

  async function submit(e: FormEvent) {
    e.preventDefault();
    e.stopPropagation();
    if (saving || invalid || !outcome || !visit.phase || unavailable) return;
    setSaving(true);
    setError('');
    try {
      await onSave({
        requestKey: key, episodeId: documentation.episodeId, visitId: visit.id, workPhaseId: visit.phase.id,
        clinicianId, existingAppointmentId: existing?.id ?? null, expectedVersion: existing?.rowVersion,
        appointmentType: existing?.appointmentType || (visit.phase.pool === 'consult' ? 'elso_konzultacio' : visit.phase.pool === 'control' ? 'kontroll' : 'munkafazis'),
        occurredOn, occurredAt, precision: occurredAt ? 'exact' : 'day', clinicalMinutes: minutes ? Number(minutes) : null,
        source: existing ? 'Eredmény rögzítése a kezelési tervben' : source, appointmentStatus: outcome,
        notes: (failed ? extra : notes).trim(), ...(failed && { reason: reason.trim() }),
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Nem sikerült menteni az eredményt.');
      setSaving(false);
    }
  }

  return <PlannerDialog title={due ? 'Eredmény rögzítése' : 'Korábbi alkalom rögzítése'} busy={saving} onClose={onClose}>
    <p className="vp-kicker">{patientName} · {visit.title}</p>
    {visit.phase?.label && visit.title !== visit.phase.label && <p>{visit.phase.label}</p>}
    {loading ? <p role="status">Korábbi időpontok betöltése…</p> : unavailable ?
      <p className="vp-notice" role="alert">{!options ? 'Az időpontok nem tölthetők be.' : 'Ez az időpont már nem választható. Ellenőrizd az aktuális tervet.'}
        <button className="vp-gap" type="button" onClick={onRetry}>Frissítés</button></p> :
      <form className="vp-document" onSubmit={submit}>
        <fieldset disabled={saving}>
          {!due && choices.length > 0 && <label>Időpont
            <select value={selected ?? ''} onChange={e => { setSelected(e.target.value); setClinician(undefined); setError(''); }}>
              <option value="">Új, korábban nem rögzített alkalom</option>
              {choices.map(a => <option value={a.id} key={a.id}>{label(a)} · {options.clinicians.find(c => c.id === a.clinicianId)?.name}</option>)}
            </select>
          </label>}
          {existing ? <div className="vp-actual">{label(existing)}</div> : <>
            <div className="vp-inputs">
              <label>Ellátás napja<input type="date" required max={today} value={day} onChange={e => setDay(e.target.value)} /></label>
              <label>Kezdés, ha ismert<input type="time" value={clock} onChange={e => setClock(e.target.value)} /></label>
            </div>
            {day && choices.some(a => a.day === day) && <p className="vp-notice">Erre a napra van lezáratlan időpont. Ha ez ugyanaz az alkalom, válaszd ki fent.</p>}
          </>}
          {dateError && <p role="alert">{dateError}</p>}
          <div className="vp-inputs">
            <label>Ellátó orvos<select required value={clinicianId} disabled={!!existing?.clinicianId} onChange={e => setClinician(e.target.value)}>
              <option value="">Válassz orvost</option>
              {options.clinicians.map(c => <option value={c.id} key={c.id}>{c.name}</option>)}
            </select></label>
            <label>Időtartam (perc)<input type="number" placeholder="Ha ismert" min={1} max={1440} value={minutes} onChange={e => setMinutes(e.target.value)} /></label>
          </div>
          {!existing && <label>Forrás<select value={source} onChange={e => setSource(e.target.value)}>
            <option>Szóbeli egyeztetés</option><option>Korabeli karton</option><option>Rendelési napló</option><option>Orvosi visszaemlékezés</option>
          </select></label>}
          {future && <p className="vp-notice">Már van következő időpont. Korábbi sikertelen próbát rögzíthetsz, a foglalás megmarad.</p>}
          <div role="group" aria-label="Az alkalom eredménye" className="vp-decision">
            <button type="button" disabled={future} aria-pressed={outcome === 'completed'} onClick={() => setOutcome('completed')}><CheckCircle2 />Sikeres</button>
            <button type="button" aria-pressed={failed} onClick={() => setOutcome('unsuccessful')}><XCircle />Sikertelen</button>
          </div>
          {failed && <>
            <label>Miért nem sikerült?<textarea required minLength={5} maxLength={2000} rows={2} placeholder="Legalább 5 karakter" value={reason} onChange={e => setReason(e.target.value)} /></label>
            <div className="vp-reasons">{UNSUCCESSFUL_REASON_TEMPLATES.map((t, i) =>
              <button type="button" key={t} title={t} aria-pressed={t === reason} onClick={() => setReason(t)}>
                {['Lenyomat', 'Tolerancia', 'Anyaghiba', 'Labor', 'Időhiány'][i] ?? t}
              </button>)}</div>
          </>}
          {outcome && <label>{failed ? 'További megjegyzés (opcionális)' : 'Mi történt az alkalmon?'}
            <textarea required={!failed} rows={2} maxLength={10000} placeholder={failed ? 'Például a következő próba teendői' : 'Az elvégzett munka rövid leírása'} value={failed ? extra : notes} onChange={e => (failed ? setExtra : setNotes)(e.target.value)} />
          </label>}
          <p>{!outcome ? 'Válaszd ki az eredményt. A rögzítés idejét külön tároljuk.' :
            failed ? 'A próba és az indok megmarad. A lépés nyitva marad.' :
            'A lépés a megadott napon teljesültként kerül a tervbe.'} A beteg nem kap értesítést.</p>
          {error && <p role="alert">{error}</p>}
          <div className="vp-dialog-actions">
            <button className="vp-secondary" type="button" onClick={onClose}>Mégse</button>
            <button className="vp-primary" type="submit" disabled={saving || invalid}><Check />{saving ? 'Mentés…' : 'Eredmény mentése'}</button>
          </div>
        </fieldset>
      </form>}
  </PlannerDialog>;
}
