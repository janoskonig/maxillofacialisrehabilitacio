'use client';

import Link from 'next/link';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight, CalendarPlus, Pencil, Trash2, ClipboardList, RefreshCw } from 'lucide-react';
import { useStaffUser } from '@/contexts/StaffUserContext';
import { NotificationNotice, type NotificationNoticeData } from '@/components/appointments/NotificationNotice';
import { FlowAppointmentDialog, appointmentActions, canManageAppointments, type AppointmentAction, type FlowAppointment as Row } from './FlowAppointmentDialog';
import type { PatientEpisode } from '@/lib/types';
import { getAppointmentTypeLabel } from '@/lib/appointment-constants';
import { AppointmentDateTime } from '@/components/appointments/AppointmentDateTime';
import { getAppointmentStatusDisplay } from '@/lib/appointment-status-display';
import { groupPatientAppointments } from '@/lib/patient-appointment-groups';
import { treatmentPlannerHref } from '@/lib/treatment-workspace';
import { FlowBrand } from './FlowNav';
import './appointments.css';

interface Props {
  patientId: string;
  patientName?: string | null;
  hidePlannerLink?: boolean;
  episodeId: string | null;
  episodes: PatientEpisode[];
  canPlan: boolean;
  statusAppointmentId?: string | null;
  onStatusOpened?: () => void;
}

const filters = { all: 'Összes', upcoming: 'Közelgő', undocumented: 'Eredmény nélkül', history: 'Előzmények' };
type Filter = keyof typeof filters;
const pageSize = 8;

async function readAppointments(patientId: string, signal: AbortSignal): Promise<Row[]> {
  const rows = new Map<string, Row>();
  for (let page = 1; ; page++) {
    const query = new URLSearchParams({ patientId, page: String(page), limit: '100' });
    const res = await fetch('/api/appointments?' + query, { credentials: 'include', cache: 'no-store', signal });
    if (!res.ok) throw new Error();
    const data = await res.json();
    if (!Array.isArray(data?.appointments)) throw new Error();
    for (const row of data.appointments) {
      if (row.patientId === patientId && row.id) rows.set(row.id, row);
    }
    if (!data.appointments.length || !(data.pagination?.totalPages > page)) break;
    signal.throwIfAborted();
  }
  return Array.from(rows.values());
}

const approval = { pending: 'Válaszra vár', approved: 'Elfogadva', rejected: 'Elutasítva' };
function status(row: Row, now: number) {
  if (row.appointmentStatus || row.isLate) return getAppointmentStatusDisplay(row.appointmentStatus, row.isLate);
  if (row.approvalStatus === 'rejected') return { label: 'Elutasítva', tone: 'error' };
  if (Date.parse(row.startTime) < now) return { label: 'Eredmény nélkül', tone: 'warning' };
  if (row.approvalStatus === 'pending') return { label: 'Válaszra vár', tone: 'warning' };
  return { label: row.approvalStatus === 'approved' ? 'Elfogadva' : 'Foglalt', tone: 'primary' };
}

/** A change of chart or episode discards the previous selection and any in-flight read. */
export function FlowAppointments(props: Props) {
  if (!props.patientId) return null;
  return <AppointmentHistory key={JSON.stringify([props.patientId, props.episodeId])} {...props} />;
}

function AppointmentHistory({ patientId, patientName, episodeId, episodes, canPlan, hidePlannerLink, statusAppointmentId, onStatusOpened }: Props) {
  const user = useStaffUser();
  const [action, setAction] = useState<AppointmentAction>();
  const [notice, setNotice] = useState<NotificationNoticeData | null>(null);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [request, setRequest] = useState(0);
  const [filter, setFilter] = useState<Filter>('all');
  const [currentOnly, setCurrentOnly] = useState(!!episodeId);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const [missing, setMissing] = useState(false);
  const focused = useRef<HTMLButtonElement>(null);
  const handled = useRef<string | null>(null);
  const prefix = useId();
  const episode = episodes.find(ep => ep.id === episodeId && ep.patientId === patientId);
  const targetEpisode = action && action.kind !== 'book'
    ? episodes.find(ep => ep.id === action.row.episodeId && ep.patientId === patientId) : episode;
  const writable = !!rows && !failed && canPlan && canManageAppointments(user) &&
    (!episodeId || episode?.status === 'open') && !rows.some(a => a.patientDeceased);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const controller = new AbortController();
    setFailed(false);
    readAppointments(patientId, controller.signal).then(result => {
      if (!controller.signal.aborted) { setRows(result); setNow(Date.now()); }
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [patientId, request]);

  useEffect(() => {
    function refresh(event: Event) {
      if ((event as CustomEvent).detail?.patientId !== patientId) return;
      setAction(undefined);
      setExpanded(null);
      setPage(0);
      setFilter('all');
      setMissing(false);
      setRows(null);
      setRequest(n => n + 1);
    }
    window.addEventListener('treatment-flow:changed', refresh);
    return () => window.removeEventListener('treatment-flow:changed', refresh);
  }, [patientId]);

  const groups = useMemo(() => groupPatientAppointments((rows ?? []).filter(a => !currentOnly || a.episodeId === episodeId), now),
    [rows, currentOnly, episodeId, now]);
  const all = useMemo(() => [...groups.upcoming, ...groups.undocumented, ...groups.history], [groups]);
  const shown = filter === 'all' ? all : groups[filter];

  // Incoming status links may refer to another episode or page of this patient's history.
  useEffect(() => {
    if (!statusAppointmentId) { handled.current = null; return; }
    if (!rows || statusAppointmentId === handled.current) return;
    const target = rows.find(row => row.id === statusAppointmentId);
    setMissing(!target);
    if (!target) { handled.current = statusAppointmentId; onStatusOpened?.(); return; }
    if (currentOnly && target.episodeId !== episodeId) { setCurrentOnly(false); return; }
    setFilter('all');
    setPage(Math.floor(all.indexOf(target) / pageSize));
    setExpanded(target.id);
    if (expanded === target.id && focused.current) {
      handled.current = statusAppointmentId;
      focused.current.focus({ preventScroll: true });
      focused.current.scrollIntoView({ block: 'center' });
      onStatusOpened?.();
    }
  }, [all, currentOnly, episodeId, expanded, onStatusOpened, rows, statusAppointmentId]);

  function reset() { setPage(0); setExpanded(null); setMissing(false); }
  return <section className="tf-history" aria-label="Beteg időpontjai">
    <div className="tf-history-head">
      {!hidePlannerLink && <FlowBrand />}
      <span className="font-semibold">Időpontok</span>
      {writable && <button className="tf-new-appointment" type="button" onClick={() => setAction({ kind: 'book' })}>
        <CalendarPlus aria-hidden />Időpont foglalása
      </button>}
      {!hidePlannerLink && canPlan && rows && episode?.status === 'open' && !rows.some(a => a.patientDeceased || (a.id === expanded && a.episodeId !== episode.id)) &&
        <Link prefetch={false} href={treatmentPlannerHref(patientId, episode.id)} title={episode.caseTitle || episode.chiefComplaint || undefined}>
          <CalendarDays aria-hidden />Kezeléstervező
        </Link>}
    </div>
    <NotificationNotice notice={notice} dismiss={() => setNotice(null)} />
    {action && writable && <FlowAppointmentDialog patientId={patientId} patientName={patientName} action={action} episode={targetEpisode}
      onClose={() => setAction(undefined)}
      onSaved={result => { setNotice(result); setAction(undefined); }} />}
    {failed ? <p role="alert">Az időpontok nem tölthetők be. <button type="button" onClick={() => setRequest(n => n + 1)}>Újrapróbálás</button></p>
      : !rows ? <p role="status">Időpontok betöltése…</p> : <>
        <div className="tf-history-bar">
          <div role="group" aria-label="Időpontok szűrése">
            {(Object.keys(filters) as Filter[]).map(key => (
              <button key={key} type="button" aria-pressed={key === filter} onClick={() => { reset(); setFilter(key); }}>
                {filters[key]} <span>{key === 'all' ? all.length : groups[key].length}</span>
              </button>
            ))}
          </div>
          <button type="button" className="tf-history-reload" aria-label="Időpontok frissítése"
            title="Időpontok frissítése" onClick={() => { reset(); setRows(null); setRequest(n => n + 1); }}><RefreshCw /></button>
          {episode && <select aria-label="Időpontok kezelései" value={currentOnly ? 'current' : 'all'}
            onChange={event => { reset(); setCurrentOnly(event.target.value === 'current'); }}>
            <option value="current">{episode.caseTitle || episode.chiefComplaint || 'Kiválasztott kezelés'}</option>
            <option value="all">Minden kezelés</option>
          </select>}
        </div>
        {missing && <p role="alert">A hivatkozott időpont nem található a beteg időpontjai között.</p>}
        {!shown.length && <p role="status">{rows.length ? 'A szűrésnek nincs megfelelő időpont.' : 'Még nincs rögzített időpont.'}</p>}
        {shown.slice(page * pageSize, (page + 1) * pageSize).map(row => {
          const selected = row.id === expanded;
          const owner = episodes.find(ep => ep.id === row.episodeId && ep.patientId === patientId);
          const controls = writable && (!row.episodeId || owner?.status === 'open') ? appointmentActions(row, user, now) : null;
          const title = row.stepLabel || getAppointmentTypeLabel(row.appointmentType) || 'Időpont';
          const badge = status(row, now);
          return <div key={row.id} className="tf-history-row">
            <button type="button" aria-expanded={selected} aria-controls={selected ? prefix + row.id : undefined}
              ref={selected ? focused : undefined} onClick={() => setExpanded(selected ? null : row.id)}>
              <span><AppointmentDateTime appointment={row} /></span><strong>{title}</strong>
              <span className="tf-history-badge" data-tone={badge.tone}>{badge.label}</span>
              <ChevronDown aria-hidden />
            </button>
            {selected && <div id={prefix + row.id}><dl>
              <div><dt>Kezelés</dt><dd>{owner?.caseTitle || owner?.chiefComplaint || (row.episodeId ? 'Korábbi kezelés' : 'Nincs kezeléshez rendelve')}</dd></div>
              {row.dentistEmail && <div><dt>Orvos</dt><dd>{row.dentistEmail}</dd></div>}
              {(row.cim || row.teremszam) && <div><dt>Helyszín</dt><dd>{[row.cim, row.teremszam].filter(Boolean).join(' · ')}</dd></div>}
              {!!row.durationMinutes && <div><dt>Időtartam</dt><dd>{row.durationMinutes} perc</dd></div>}
              {row.approvalStatus && <div><dt>Időpontajánlat</dt><dd>{approval[row.approvalStatus]}</dd></div>}
              {row.attemptFailedReason && <div><dt>Sikertelenség oka</dt><dd>{row.attemptFailedReason}</dd></div>}
              {row.completionNotes && <div><dt>Megjegyzés</dt><dd>{row.completionNotes}</dd></div>}
            </dl>
            {controls && (controls.move || controls.cancel || controls.status) && <div className="tf-history-actions">
              {controls.move && <button type="button" onClick={() => setAction({ kind: 'move', row })}>
                <Pencil aria-hidden />Időpont módosítása
              </button>}
              {controls.status && <button type="button" onClick={() => setAction({ kind: 'status', row })}>
                <ClipboardList aria-hidden />Státusz és megjegyzés
              </button>}
              {controls.attempt && <button type="button" onClick={() => setAction({ kind: 'attempt', row })}>
                {row.appointmentStatus === 'unsuccessful' ? 'Sikertelen jelölés visszavonása' : 'Sikertelen próba'}
              </button>}
              {controls.cancel && <button type="button" data-danger onClick={() => setAction({ kind: 'cancel', row })}>
                <Trash2 aria-hidden />Időpont törlése
              </button>}
            </div>}
            </div>}
          </div>;
        })}
        {shown.length > pageSize && <div className="tf-history-pages">
          <button type="button" disabled={!page} aria-label="Előző oldal" onClick={() => { setExpanded(null); setPage(page - 1); }}><ChevronLeft /></button>
          <span aria-live="polite">{page + 1} / {Math.ceil(shown.length / pageSize)}</span>
          <button type="button" disabled={(page + 1) * pageSize >= shown.length} aria-label="Következő oldal" onClick={() => { setExpanded(null); setPage(page + 1); }}><ChevronRight /></button>
        </div>}
      </>}
  </section>;
}
