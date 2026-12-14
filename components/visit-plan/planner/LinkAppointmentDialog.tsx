import { useState, type FormEvent } from 'react';
import { CheckCircle2, Circle, Link2 } from 'lucide-react';
import { APPOINTMENT_TYPE_LABELS, type AppointmentType } from '@/lib/appointment-constants';
import { dateLabel, time, type PlannerVisit } from './model';
import { linkTargets, unassignedAppointments, type LinkInput, type OutcomeOptions, type PreviousAppointment } from './outcome';
import { PlannerDialog } from './PlannerDialog';

type Props = {
  patientName: string;
  episodeId: string;
  visits: PlannerVisit[];
  options: OutcomeOptions;
  initialVisitId?: string;
  onClose: () => void;
  onSave: (input: LinkInput, appointment: PreviousAppointment) => Promise<void>;
};

function dateOf(a: PreviousAppointment) {
  return dateLabel(a.day, true) + (a.timePrecision === 'day' ? '' : ' · ' + time(a.startTime));
}

export function LinkAppointmentDialog({ patientName, episodeId, visits, options, initialVisitId, onClose, onSave }: Props) {
  const appointments = unassignedAppointments(options, episodeId);
  const [picked, setPicked] = useState(appointments.length === 1 ? appointments[0].id : '');
  const [target, setTarget] = useState(initialVisitId || '');
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const provider = (a: PreviousAppointment) =>
    options.clinicians.find(c => c.id === a.clinicianId)?.name || a.dentistEmail;
  const subtitle = (a: PreviousAppointment) => [provider(a), APPOINTMENT_TYPE_LABELS[a.appointmentType as AppointmentType],
    a.clinicalMinutes && a.clinicalMinutes + ' perc'].filter(Boolean).join(' · ');
  const visible = appointments.filter(a => [a.day, dateOf(a), subtitle(a)].join(' ').toLocaleLowerCase('hu')
    .includes(search.trim().toLocaleLowerCase('hu')));
  const current = visible.find(a => a.id === picked);
  const targets = current ? linkTargets(visits, current) : [];
  const visit = targets.find(v => v.id === target);
  const completed = current?.status === 'completed';
  const failed = current?.status === 'unsuccessful';

  async function submit(event: FormEvent) {
    event.preventDefault();
    event.stopPropagation();
    if (busy || !current?.linkVersion || !visit?.phase) return;
    setBusy(true);
    setError('');
    try {
      await onSave({ episodeId, visitId: visit.id, workPhaseId: visit.phase.id,
        existingAppointmentId: current.id, expectedVersion: current.linkVersion }, current);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'A hozzárendelés nem sikerült.');
      setBusy(false);
    }
  }

  return <PlannerDialog title="Meglévő időpont hozzárendelése" onClose={onClose} busy={busy}>
    <p className="vp-kicker">{patientName}</p>
    <p>Válaszd ki a korábbi időpontot és a hozzá tartozó kezelési lépést.</p>
    <form className="vp-document vp-link-form" onSubmit={submit}>
      <fieldset disabled={busy}>
        {appointments.length > 5 && <input type="search" value={search} aria-label="Időpont keresése"
          placeholder="Dátum, időpont vagy orvos neve" onChange={e => { setSearch(e.target.value); setPicked(''); setError(''); }} />}
        <div className="vp-link-list" role="group" aria-label="Kezelési lépés nélküli időpontok">
          {visible.map(a => <button type="button" key={a.id} aria-pressed={a.id === picked}
            onClick={() => { setPicked(a.id); setError(''); }}>
            {a.id === picked ? <CheckCircle2 /> : <Circle />}
            <span>{dateOf(a)}<small>{subtitle(a)}</small></span>
            <b data-status={a.status}>{a.status === 'completed' ? 'Sikeres' : a.status === 'unsuccessful' ? 'Sikertelen' : 'Lezárandó'}</b>
          </button>)}
          {!visible.length && <p>Nincs megfelelő időpont.</p>}
        </div>
        {current && (current.unsuccessfulReason || current.completionNotes) && <div className="vp-link-notes">
          {current.unsuccessfulReason && <p><strong>Indok</strong> · {current.unsuccessfulReason}</p>}
          {current.completionNotes && current.completionNotes !== current.unsuccessfulReason && <p>{current.completionNotes}</p>}
        </div>}
        <label>Kezelési lépés
          <select required disabled={!targets.length} value={visit?.id ?? ''} onChange={e => { setTarget(e.target.value); setError(''); }}>
            <option value="">{current ? 'Válassz kezelési lépést' : 'Előbb válassz időpontot'}</option>
            {targets.map(v => <option key={v.id} value={v.id}>
              {visits.indexOf(v) + 1}. {v.title}{v.phase?.label && v.phase.label !== v.title && ' · ' + v.phase.label}
              {v.status === 'booked' && v.actual && ' · Foglalva ' + dateLabel(v.actual)}
            </option>)}
          </select>
        </label>
        {current && !targets.length && <p className="vp-notice" role="status">Nincs elérhető nyitott lépés. Ellenőrizd a tervet és a foglalásokat.</p>}
        {visit && <div className="vp-link-summary" aria-live="polite">
          <strong><Link2 />{visit.title}</strong>
          {visit.phase?.label && visit.phase.label !== visit.title && <p>{visit.phase.label}</p>}
          <p>{completed ? 'A meglévő sikeres eredmény lezárja a lépést az ellátás napjával.'
            : failed ? 'A sikertelen próba megmarad, a lépés nyitva marad.' + (visit.status === 'booked' ? ' A későbbi foglalás változatlan.' : '')
            : 'A lépés lezárandó lesz. Az eredményt a hozzárendelés után rögzítheted.'}</p>
        </div>}
        {error && <p role="alert" className="vp-notice">{error}</p>}
        <p>Az eredeti időpont és a dokumentáció megmarad. A beteg nem kap értesítést.</p>
        <div className="vp-dialog-actions">
          <button type="button" className="vp-secondary" onClick={onClose}>Mégse</button>
          <button type="submit" className="vp-primary" disabled={busy || !visit}><Link2 />{busy ? 'Mentés…' : 'Hozzárendelés'}</button>
        </div>
      </fieldset>
    </form>
  </PlannerDialog>;
}
