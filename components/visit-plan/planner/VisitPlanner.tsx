'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  AlertTriangle, ArrowRight, CalendarCheck2, CalendarClock, CalendarDays, Check, CheckCircle2,
  ChevronDown, ChevronRight, Clock3, Flag, History, Link2, ListOrdered, Pencil, Printer, RotateCw, Stethoscope, X,
} from 'lucide-react';
import { useRemoteData } from '@/hooks/useRemoteData';
import { OutcomeDialog, Attempts } from './OutcomeDialog';
import { LinkAppointmentDialog } from './LinkAppointmentDialog';
import {
  needsOutcome, visitAttempts, unassignedAppointments, linkTargets, type LinkInput, type PreviousAppointment,
  type Documentation, type OutcomeOptions, type OutcomeInput,
} from './outcome';
import { usePlannerSlots, type SlotSource } from './usePlannerSlots';
import { SlotCalendar } from './SlotCalendar';
import { Scope, type DentalStatus } from './Scope';
import { PlannerDialog } from './PlannerDialog';
import { DurationDialog } from './DurationDialog';
import { VISIT_GAP_PRESETS_DAYS } from '@/lib/visit-plan-constants';
import {
  dateLabel, dateRange, outsideWindow, overlappingBooking, previewPlan, shorterThanPlanned, slotHours, slotLength, time,
  type PlannerSlot, type PlannerVisit,
} from './model';
import './planner.css';

export interface PlannerProps extends SlotSource {
  patientName: string;
  treatment: string;
  provider?: string | null;
  visits: PlannerVisit[];
  initialVisitId?: string;
  onPrepare?: (visit: PlannerVisit) => Promise<void>;
  onBook: (visit: PlannerVisit, slot: PlannerSlot) => Promise<'booked' | 'interrupted'>;
  onEdit: (visit: PlannerVisit) => void;
  onChangeGap?: (visit: PlannerVisit, days: number) => Promise<void>;
  onChangeDuration?: (visit: PlannerVisit, minutes: number) => Promise<void>;
  actions?: (visit: PlannerVisit) => ReactNode;
  dentalStatus?: DentalStatus;
  documentation?: Documentation;
  demo?: boolean;
}

const statusLabel = { booked: 'Lefoglalva', open: 'Tervezett', skipped: 'Kihagyva', done: 'Teljesült' };

function ScheduledVisits({ patientName, treatment, visits, onClose, demo }: Pick<PlannerProps, 'patientName' | 'treatment' | 'visits' | 'demo'> & { onClose: () => void }) {
  const booked = visits.filter(v => v.status === 'booked' && v.actual && !needsOutcome(v))
    .sort((a, b) => Date.parse(a.actual!) - Date.parse(b.actual!));
  return <PlannerDialog title="Időpontjaim" onClose={onClose} printable>
    <p className="vp-kicker">{demo ? 'MaxRehab · Mintaadatok' : 'MaxRehab'}</p>
    <h3>{patientName}</h3>
    <p>{treatment}</p>
    {booked.length > 0 ? <ol className="vp-handout">
      {booked.map(v => <li key={v.id}><CalendarCheck2 /><div><strong>{dateLabel(v.actual!, true)} · {time(v.actual!)}</strong><p>{v.title}</p></div></li>)}
    </ol> : <p className="vp-notice">Még nincs lefoglalt időpont.</p>}
    <p>A kártyán a kezeléshez lefoglalt időpontok szerepelnek.</p>
    <div className="vp-dialog-actions">
      <button type="button" className="vp-secondary" onClick={onClose}>Vissza</button>
      <button type="button" className="vp-primary" disabled={!booked.length} onClick={() => window.print()}><Printer />Nyomtatás</button>
    </div>
  </PlannerDialog>;
}

export function VisitPlanner({ patientName, treatment, visits, provider, initialVisitId, loadSlots, loadMoreSlots, onBook, onEdit, onPrepare, onChangeGap, onChangeDuration, actions, dentalStatus, documentation, demo }: PlannerProps) {
  const [picked, setPicked] = useState(initialVisitId ?? '');
  const [notice, setNotice] = useState<{ error: boolean; message: string } | null>(null);
  const [review, setReview] = useState<{ visit: PlannerVisit; slot: PlannerSlot } | null>(null);
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [print, setPrint] = useState(false);
  const [gapEdit, setGapEdit] = useState<{ visit: PlannerVisit; value: string } | null>(null);
  const [recording, setRecording] = useState<PlannerVisit | null>(null);
  const [linking, setLinking] = useState(false);
  const historyUrl = documentation?.patientId ? '/api/patients/' + encodeURIComponent(documentation.patientId) + '/historical-appointments' : null;
  const records = useRemoteData<OutcomeOptions>(historyUrl);
  const options = documentation?.sample ?? (Array.isArray(records.data?.appointments) && Array.isArray(records.data?.clinicians) ? records.data : undefined);
  const listRef = useRef<HTMLOListElement>(null);
  const active = visits.find(v => v.id === picked) ?? visits.find(needsOutcome) ?? visits.find(v => v.status === 'open' && !v.unavailable)
    ?? visits.find(v => v.status === 'open' || v.status === 'booked') ?? visits[visits.length - 1];
  const index = visits.indexOf(active);
  const count = visits.filter(v => v.status !== 'skipped').length;
  const done = visits.filter(v => v.status === 'done').length;

  useEffect(() => {
    const list = listRef.current;
    const row = list?.querySelector<HTMLElement>('[aria-pressed=true]')?.parentElement;
    if (list && row && list.clientHeight > 0 && (row.offsetTop < list.scrollTop || row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight)) {
      list.scrollTop = row.offsetTop - list.clientHeight / 3;
    }
  }, [active.id, expanded]);

  const { available, current, slots, selected, loadMore, reload, selectSlot, dates, includeShorter, changeSearch, selectionChanged } =
    usePlannerSlots(visits, index, { loadSlots, loadMoreSlots });
  const canAdjustDuration = !!onChangeDuration && active.status === 'open' && !!active.minutes;
  const shorter = selected && shorterThanPlanned(selected, active);
  const noSlots = !includeShorter && active.minutes
    ? `Nincs legalább ${active.minutes} perces szabad időpont${active.item?.assignedProviderId ? ' a kijelölt orvosnál' : ''}.`
    : 'Nincs megfelelő szabad időpont.';
  const overlap = selected && overlappingBooking(visits, active, selected);
  const preview = previewPlan(visits, index, selected);
  const past = needsOutcome(active);
  const moving = active.status === 'booked' && !past;
  const canRecord = documentation && active.phase && (active.status === 'open' || active.status === 'booked');
  const attempts = visitAttempts(options, active);
  const unassigned = documentation ? unassignedAppointments(options, documentation.episodeId)
    .filter(a => linkTargets(visits, a).length > 0) : [];
  const warning = selected && outsideWindow(selected, active);
  const doctor = selected?.dentistName || selected?.dentistEmail || provider;
  const isStale = review && (review.visit !== active || review.slot !== selected);
  const last = visits.filter(v => v.status !== 'skipped').pop();
  const conflict = preview.conflict && `A következő foglalásig nem marad meg a tervezett szünet. A fix időpont változatlan marad (${preview.conflict.title}, ${dateLabel(preview.conflict.actual!)}).`;
  const previous = visits.slice(0, index).reverse().find(v => v.status !== 'skipped');

  async function link(input: LinkInput, appointment: PreviousAppointment) {
    const target = visits.find(v => v.id === input.visitId);
    if (!documentation || !target || target.phase?.id !== input.workPhaseId || input.episodeId !== documentation.episodeId) {
      throw new Error('A terv megváltozott. Ellenőrizd a kiválasztott lépést.');
    }
    if (historyUrl) {
      const result = await fetch(historyUrl + '/link', {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
      });
      const data = await result.json().catch(() => null);
      if (!result.ok || data?.appointmentId !== appointment.id) throw new Error(data?.error || 'A hozzárendelés nem sikerült.');
      records.retry();
    }
    setPicked(target.id);
    setLinking(false);
    setNotice({ error: false, message: target.title + ' · Időpont hozzárendelve. ' +
      (appointment.status === 'completed' ? 'A lépés teljesült.' : appointment.status === 'unsuccessful'
        ? 'A sikertelen próba megmaradt.' : 'Most rögzítheted az eredményt.') });
    documentation.onLinked?.(input, appointment);
  }

  async function record(input: OutcomeInput) {
    if (!documentation || !recording || active.id !== recording.id || active.phase?.id !== input.workPhaseId ||
        active.appointmentId !== recording.appointmentId || active.status !== recording.status) {
      throw new Error('Az alkalom közben megváltozott. Ellenőrizd a tervet.');
    }
    if (historyUrl) {
      const result = await fetch(historyUrl, {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
      });
      const data = await result.json().catch(() => null);
      if (!result.ok || !data?.appointmentId) throw new Error(data?.error || 'A mentés nem sikerült. Próbáld újra.');
      records.retry();
    }
    setPicked(active.id);
    setRecording(null);
    const message = input.appointmentStatus === 'completed' ? 'Sikeres · A lépés lezárva.'
      : moving ? 'Sikertelen próba rögzítve. A következő foglalás megmaradt.' : 'Sikertelen próba rögzítve. Választhatsz új időpontot.';
    setNotice({ error: false, message: active.title + ' · ' + message });
    documentation.onSaved(input);
  }

  const confirmBooking = async () => {
    if (!review || isStale || busy || overlap || shorter) return;
    setBusy(true);
    setNotice(null);
    try {
      const result = await onBook(review.visit, review.slot);
      if (result === 'booked') {
        setNotice({ error: false, message: `${active.title} · ${dateLabel(review.slot.startTime)} ${time(review.slot.startTime)} – ${moving ? 'áthelyezve' : 'lefoglalva'}.` });
        const next = visits.find((v, i) => i > index && v.status === 'open' && !v.unavailable);
        setPicked(next?.id ?? active.id);
      }
    } catch (error) {
      setNotice({ error: true, message: error instanceof Error ? error.message : 'Nem sikerült a foglalás. Ellenőrizd az időpontokat.' });
    } finally {
      setReview(null);
      reload();
      setBusy(false);
    }
  };

  return <section className="vp-root" aria-label="Kezelési terv és időpontok">
    <div className="vp-patient">
      <div className="vp-identity">
        <span className="vp-avatar" aria-hidden="true">{patientName.split(/\s+/).slice(0, 2).map(s => s[0]).join('')}</span>
        <div><h2>{patientName}</h2><p>{treatment}</p></div>
      </div>
      <Scope visit={active} status={dentalStatus} patientName={patientName} />
      {count > 0 && <div className="vp-progress">
        <div><span>Teljesült</span><strong>{done} / {count} alkalom</strong></div>
        <div className="vp-track">{visits.filter(v => v.status !== 'skipped').map(v => <i key={v.id} data-status={v.status} />)}</div>
      </div>}
      <button type="button" className="vp-secondary" onClick={() => setPrint(true)}><Printer />Időpontkártya</button>
    </div>
    {notice && <div className="vp-result" data-error={notice.error} role={notice.error ? 'alert' : 'status'}>
      {notice.error ? <AlertTriangle /> : <CheckCircle2 />}{notice.message}
      <button type="button" className="vp-icon" aria-label="Üzenet bezárása" onClick={() => setNotice(null)}><X /></button>
    </div>}
    {unassigned.length > 0 && <div className="vp-unassigned">
      <span><CalendarClock />{unassigned.length} korábbi időpont kezelési lépés nélkül</span>
      <button type="button" className="vp-secondary" onClick={() => setLinking(true)}>
        <Link2 />Meglévő időpont hozzárendelése
      </button>
    </div>}
    <div className="vp-columns">
      <div className="vp-plan vp-panel">
        <div className="vp-panel-head">
          <h3><ListOrdered />Kezelési terv</h3>
          <button className="vp-secondary" type="button" onClick={() => onEdit(active)}><Pencil />Szerkesztés</button>
        </div>
        <button type="button" className="vp-expand" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          <span>{index + 1}. alkalom · {active.title}</span><ChevronDown />
        </button>
        <ol className="vp-visits" ref={listRef} data-expanded={expanded}>
          {visits.map((visit, i) => {
            const focused = visit.id === active.id;
            const estimate = preview.estimates.get(visit.id);
            const booked = visit.status === 'booked';
            const pending = needsOutcome(visit);
            const open = visit.status === 'open';
            const retry = open && visitAttempts(options, visit).some(a => a.status === 'unsuccessful');
            const label = visit.actual ? dateLabel(visit.actual) + (booked ? ' ' + time(visit.actual) : '')
              : focused && selected ? dateLabel(selected.startTime) + ' ' + time(selected.startTime)
              : estimate ? dateLabel(estimate) : visit.start && visit.end ? dateRange(visit.start, visit.end) : null;
            return <li key={visit.id} data-status={visit.status}>
              <button type="button" aria-pressed={focused} className="vp-row" onClick={() => { setPicked(visit.id); setExpanded(false); }}>
                <span className="vp-dot">{visit.status === 'done' ? <Check strokeWidth={2.6} /> : booked ? <CalendarCheck2 /> : i + 1}</span>
                <span className="vp-row-info"><strong>{visit.title}</strong>
                  <span>{[visit.minutes && visit.minutes + ' perc', label].filter(Boolean).join(' · ')}</span>
                </span>
                {pending || retry ? <span className="vp-pending">{pending ? 'Lezárandó' : 'Ismétlés'}</span> : focused && open ? <span className="vp-current">{selected && 'Előnézet'}<ChevronRight /></span> : <span className="vp-badge">{estimate ? 'Becsült' : statusLabel[visit.status]}</span>}
              </button>
            </li>;
          })}
        </ol>
        <div className="vp-forecast" aria-live="polite">
          <Flag />
          <div>
            <span>{last?.actual && !(last === active && selected) ? 'Utolsó alkalom' : 'Becsült befejezés'}</span>
            <strong>{preview.finish ? new Date(preview.finish).toLocaleDateString('hu-HU', { timeZone: 'Europe/Budapest', year: 'numeric', month: 'long', day: 'numeric' })
              : last?.start && last.end ? dateRange(last.start, last.end) : 'Még nincs dátum'}</strong>
          </div>
          {preview.shift !== 0 && <b data-later={preview.shift > 0} title="Eltérés az eredeti dátumhoz képest, az alkalmak közti várakozással számolva">{preview.shift > 0 ? '+' : ''}{preview.shift} nap</b>}
        </div>
      </div>
      <div className="vp-panel vp-schedule">
        <div className="vp-panel-head">
          <div>
            <h3><CalendarDays />{past ? 'Eredményre vár' : active.status === 'done' ? 'Teljesült alkalom' : moving ? 'Átfoglalás' : 'Időponttervező'}</h3>
            <p><span>{active.title}{active.minutes ? ' · ' + active.minutes + ' perc' : ''}</span>
              {onChangeGap && previous && active.status === 'open' && available &&
                <button type="button" className="vp-gap" onClick={() => setGapEdit({ visit: active, value: String(active.gap) })}>
                  {active.gap === 0 ? 'Az előző alkalom napján' : active.gap + ' nap szünet'} <Pencil />
                </button>}
            </p>
          </div>
          <div className="vp-window">
            {active.start && active.end && available && <>
              <span>Tervezett időablak</span><strong>{dateRange(active.start, active.end)}</strong>
            </>}
            {canRecord && !past && <button type="button" className="vp-gap vp-retro" onClick={() => setRecording(active)}>
              <History />{moving ? 'Korábbi próba' : 'Korábbi alkalom rögzítése'}
            </button>}
          </div>
        </div>
        {records.status === 'error' && <p className="vp-notice" role="alert">Az előző próbák nem tölthetők be. <button className="vp-gap" type="button" onClick={records.retry}>Újrapróbálás</button></p>}
        <Attempts items={attempts} />
        {moving && active.actual && <div className="vp-notice">Jelenlegi időpont · {dateLabel(active.actual, true)} {time(active.actual)}</div>}
        {available && active.start && <div className="vp-search" role="group" aria-label="Időpontkeresés">
          <label>Keresés ettől
            <input type="date" min={dates.min} value={dates.day} onChange={event => {
              const { value, validity } = event.currentTarget;
              if (value && validity.valid) changeSearch(value, includeShorter);
            }} />
          </label>
          {dates.day > dates.min && <button className="vp-gap" type="button"
            onClick={() => changeSearch(dates.min, includeShorter)}>Legkorábbi időpont</button>}
          {dates.day !== dates.planned && <button className="vp-gap" type="button"
            onClick={() => changeSearch(dates.planned, includeShorter)}>Terv szerinti dátum</button>}
          {canAdjustDuration && <label className="vp-show-shorter">
            <input type="checkbox" checked={includeShorter} onChange={event => changeSearch(dates.day, event.currentTarget.checked)} />
            Rövidebb időpontok is
          </label>}
        </div>}
        {past ? <div className="vp-empty vp-awaiting">
          <CalendarClock />
          <strong>{active.actual && <>{dateLabel(active.actual, true)} · {time(active.actual)}</>}</strong>
          <p>Az időpont elmúlt. A kezelés eredményét még nem rögzítették.</p>
          {canRecord ? <button type="button" className="vp-primary" onClick={() => setRecording(active)}>Eredmény rögzítése <ArrowRight /></button>
            : <button type="button" className="vp-secondary" onClick={() => onEdit(active)}>Kezelési lépés ellenőrzése</button>}
        </div> : available && current && selected ? <>
          <SlotCalendar key={active.id} visit={active} slots={slots} selected={selected} onSelect={selectSlot}
            onLoadMore={loadMore} loadingMore={current.loadingMore} moreError={current.moreError} />
          {selectionChanged && <p className="vp-notice" role="status">A korábban kiválasztott időpont nincs a betöltött találatok között. Ellenőrizd az új időpontot.</p>}
          {warning && <p className="vp-notice" role="status">A kiválasztott időpont a tervezett időablakon kívül esik.</p>}
          {shorter && <p className="vp-notice" role="status">Ez az időpont {selected.durationMinutes} perces. A tervezett {active.minutes} perces alkalom csak az időtartam módosítása után foglalható ide.</p>}
          {overlap ? <p className="vp-notice" role="alert">Ütközés egy lefoglalt időponttal · {overlap.title}, {dateLabel(overlap.actual!)} {time(overlap.actual!)}. Válassz másik időpontot.</p>
            : conflict && <p className="vp-notice" role="status">{conflict}</p>}
          <div className="vp-selection">
            <div className="vp-slot-summary" aria-live="polite">
              <CalendarClock />
              <div><strong>{dateLabel(selected.startTime)} · {slotHours(selected, active)}</strong>
                <p>{doctor && <><Stethoscope />{doctor}</>}<Clock3 />{slotLength(selected, active)} perc</p>
              </div>
            </div>
            <button type="button" className="vp-primary" disabled={!!overlap || busy || (!!shorter && !canAdjustDuration)}
              onClick={() => setReview({ visit: active, slot: selected })}>
              {shorter ? 'Időtartam módosítása' : moving ? 'Időpont áthelyezése' : 'Időpont foglalása'}<ArrowRight />
            </button>
          </div>
        </> : <div className="vp-empty">
          {active.status === 'done' ? <CheckCircle2 /> : <CalendarClock />}
          <strong>{!available ? active.unavailable || statusLabel[active.status] : !current ? 'Szabad időpontok keresése…'
            : current.error || noSlots}</strong>
          {active.actual && !moving && <p>{dateLabel(active.actual, true)}</p>}
          {available && current && <button type="button" className="vp-secondary" onClick={reload}><RotateCw />Frissítés</button>}
          {active.needsMerge && onPrepare && <button type="button" className="vp-primary" disabled={busy}
            onClick={async () => {
              setBusy(true);
              setPicked(active.id);
              try { await onPrepare(active); }
              catch { setNotice({ error: true, message: 'A fázisokat nem sikerült összevonni.' }); }
              finally { setBusy(false); }
            }}>Fázisok összevonása</button>}
          {!available && active.status === 'open' && <button type="button" className="vp-secondary" onClick={() => onEdit(active)}>Terv szerkesztése</button>}
        </div>}
      </div>
    </div>
    {actions?.(active)}
    {linking && documentation && options && <LinkAppointmentDialog patientName={patientName} options={{ ...options, appointments: unassigned }}
      episodeId={documentation.episodeId} visits={visits} initialVisitId={active.id} onSave={link}
      onClose={() => { setLinking(false); if (historyUrl) records.retry(); }} />}
    {recording && documentation && <OutcomeDialog visit={recording} patientName={patientName}
      options={options} documentation={documentation} loading={!!historyUrl && records.status === 'loading'}
      onRetry={records.retry} onClose={() => setRecording(null)} onSave={record} />}
    {review && (shorterThanPlanned(review.slot, review.visit) ? <DurationDialog
      visit={review.visit} slot={review.slot} stale={!!isStale || !canAdjustDuration || !!overlap}
      onClose={() => setReview(null)}
      onSave={async () => {
        if (!onChangeDuration || !review.slot.durationMinutes || isStale) return;
        // Keep this visit selected while the worklist temporarily marks all rows unavailable.
        setPicked(review.visit.id);
        await onChangeDuration(review.visit, review.slot.durationMinutes);
        changeSearch(dates.day, false, review.slot.id);
      }}
    /> : <PlannerDialog title={review.visit.status === 'booked' ? 'Átfoglalás megerősítése' : 'Foglalás megerősítése'} busy={busy} onClose={() => setReview(null)}>
      <p className="vp-kicker">{demo ? 'Mintaadatok · próba' : treatment}</p>
      <h3>{patientName}</h3>
      <p>{review.visit.title} · {slotLength(review.slot, review.visit)} perc</p>
      <div className="vp-check-date">
        {review.visit.status === 'booked' && review.visit.actual && <s>{dateLabel(review.visit.actual, true)} · {time(review.visit.actual)}</s>}
        <strong>{dateLabel(review.slot.startTime, true)}</strong>
        <strong>{slotHours(review.slot, review.visit)}</strong>
        <p>{review.slot.dentistName || review.slot.dentistEmail || provider}</p>
      </div>
      {isStale && !busy ? <p role="alert" className="vp-notice">A terv megváltozott. Válassz újra időpontot.</p> : <>
        {warning && <p className="vp-notice">Az időpont kívül esik a tervezett időablakon.</p>}
        {conflict && <p className="vp-notice">{conflict}</p>}
        <p>{moving ? 'A korábbi foglalás helyére ez az időpont kerül.' : 'Csak ezt az egy időpontot foglalod le.'} A többi időpont változatlan marad.</p>
      </>}
      <div className="vp-dialog-actions">
        <button type="button" className="vp-secondary" disabled={busy} onClick={() => setReview(null)}>Mégse</button>
        <button type="button" className="vp-primary" disabled={busy || !!isStale} onClick={confirmBooking}><Check />{busy ? 'Mentés…' : moving ? 'Áthelyezem' : 'Lefoglalom'}</button>
      </div>
    </PlannerDialog>)}
    {gapEdit && onChangeGap && <PlannerDialog title="Két alkalom közötti szünet" busy={busy} onClose={() => setGapEdit(null)}>
      <h3>{previous?.title} → {gapEdit.visit.title}</h3>
      <form onSubmit={async e => {
        e.preventDefault();
        if (busy || gapEdit.visit !== active) return;
        setPicked(gapEdit.visit.id);
        setBusy(true);
        setNotice(null);
        try {
          await onChangeGap(gapEdit.visit, Number(gapEdit.value));
        } catch {
          setNotice({ error: true, message: 'A szünet módosítása sikertelen.' });
        } finally {
          setBusy(false);
          setGapEdit(null);
        }
      }}>
        <div className="vp-gap-options">
          {VISIT_GAP_PRESETS_DAYS.map(n => <button key={n} type="button" className="vp-secondary" aria-pressed={String(n) === gapEdit.value}
            onClick={() => setGapEdit({ ...gapEdit, value: String(n) })}>{n} nap</button>)}
        </div>
        <label className="vp-gap-field">Várakozás napokban
          <input required type="number" step={1} min={0} max={demo ? 365 : undefined} value={gapEdit.value} onChange={e => setGapEdit({ ...gapEdit, value: e.target.value })} />
        </label>
        <p>Mentés után a tervező újraszámolja a várható dátumokat. A lefoglalt időpontok változatlanok maradnak.</p>
        {gapEdit.visit !== active && !busy && <p role="alert" className="vp-notice">A terv megváltozott. Nyisd meg újra a szünet beállításait.</p>}
        <div className="vp-dialog-actions">
          <button type="button" className="vp-secondary" disabled={busy} onClick={() => setGapEdit(null)}>Mégse</button>
          <button type="submit" className="vp-primary" disabled={busy || gapEdit.visit !== active || Number(gapEdit.value) === active.gap}>Szünet mentése</button>
        </div>
      </form>
    </PlannerDialog>}
    {print && <ScheduledVisits {...{ visits, patientName, treatment, demo }} onClose={() => setPrint(false)} />}
  </section>;
}
