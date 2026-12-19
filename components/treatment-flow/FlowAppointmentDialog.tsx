'use client';

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AppointmentDateTime } from '@/components/appointments/AppointmentDateTime';
import { OutcomeCorrection } from '@/components/appointments/OutcomeCorrection';
import type { NotificationNoticeData } from '@/components/appointments/NotificationNotice';
import { PlannerDialog } from '@/components/visit-plan/planner/PlannerDialog';
import { dayKey, type PlannerSlot } from '@/components/visit-plan/planner/model';
import { useStaffUser } from '@/contexts/StaffUserContext';
import type { Appointment, AppointmentStatus, AppointmentType, Pool } from '@/hooks/useAppointmentBooking';
import { canCancelAppointment, canMoveAppointment, outcomePatch } from '@/lib/appointment-actions';
import { APPOINTMENT_TYPE_OPTIONS, getAppointmentTypeLabel } from '@/lib/appointment-constants';
import { appointmentDateLabel } from '@/lib/appointment-date-label';
import type { AuthUser } from '@/lib/auth';
import { toUserMessage } from '@/lib/extract-api-error';
import type { PatientEpisode } from '@/lib/types';
import '@/components/visit-plan/planner/planner.css';
import './appointments.css';

export type FlowOpening = PlannerSlot & { dentistUserId: string };
export type FlowAppointment = Appointment & { durationMinutes?: number | null; status?: string; patientName?: string | null };
export type AppointmentAction = { kind: 'book' } | { kind: 'move' | 'cancel' | 'status' | 'attempt'; row: FlowAppointment };
type Episode = Pick<PatientEpisode, 'id' | 'status' | 'patientId' | 'caseTitle' | 'chiefComplaint' | 'assignedProviderId' | 'assignedProviderName'>;

interface Props {
  patientId: string;
  patientName?: string | null;
  episode?: Episode;
  initialSlot?: FlowOpening;
  recallTaskId?: string;
  action: AppointmentAction;
  onClose: () => void;
  onSaved: (notice: NotificationNoticeData) => void;
}

export function canManageAppointments(user: AuthUser | null | undefined) {
  return !!user && !user.restrictedView && ['admin', 'beutalo_orvos', 'fogpótlástanász'].includes(user.role);
}

export function appointmentActions(row: FlowAppointment, user: AuthUser | null | undefined, now: number) {
  const valid = canManageAppointments(user) && !!row.rowVersion && !row.patientDeceased &&
    !row.recordedAt && row.approvalStatus !== 'rejected' && row.timePrecision !== 'day';
  const owns = valid && (user?.role !== 'fogpótlástanász' || (!!row.dentistEmail && user.email === row.dentistEmail));
  const open = { ...row, slotStatus: row.status };
  const status = valid && row.approvalStatus !== 'pending' && Date.parse(row.startTime) <= now;
  return {
    move: owns && canMoveAppointment(open, now),
    cancel: owns && canCancelAppointment(open, now),
    status,
    attempt: status && !!row.episodeId && !!(row.stepCode || row.workPhaseId) &&
      (!row.appointmentStatus || ['completed', 'no_show', 'unsuccessful'].includes(row.appointmentStatus)),
  };
}

function slotLabel(slot: FlowOpening) {
  return [appointmentDateLabel(slot), slot.dentistName || slot.dentistEmail, slot.durationMinutes && slot.durationMinutes + ' perc']
    .filter(Boolean).join(' · ');
}

const pools = { consult: 'Konzultáció', work: 'Kezelés', control: 'Kontroll' };
const types: Record<Pool, AppointmentType> = { consult: 'elso_konzultacio', work: 'munkafazis', control: 'kontroll' };
const titles = { book: 'Időpont foglalása', move: 'Időpont módosítása', cancel: 'Időpont törlése', status: 'Vizit eredménye', attempt: 'Sikertelen próba' };

function SlotChoices({ pool, providerId, selected, onSelect }: {
  pool: Pool; providerId?: string | null; selected?: FlowOpening; onSelect: (slot?: FlowOpening) => void;
}) {
  const today = dayKey(new Date().toISOString());
  const [from, setFrom] = useState(today);
  const [slots, setSlots] = useState<FlowOpening[]>([]);
  const [after, setAfter] = useState<FlowOpening>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [loading, setLoading] = useState(true);
  const [more, setMore] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ pool, windowStart: from || today, limit: '50', paged: '1', readOnly: '1' });
    if (providerId) params.set('providerId', providerId);
    if (after) { params.set('afterStart', after.startTime); params.set('afterId', after.id); }
    setLoading(true);
    setError('');
    async function read() {
      const res = await fetch('/api/worklists/slots-for-booking?' + params, {
        credentials: 'include', cache: 'no-store', signal: controller.signal,
      });
      if (!res.ok) throw new Error(await toUserMessage(res, 'A szabad időpontok nem tölthetők be.'));
      const data = await res.json();
      controller.signal.throwIfAborted();
      if (!Array.isArray(data.slots)) throw new Error('A szabad időpontok nem tölthetők be.');
      const current = data.slots.filter((slot: FlowOpening) => slot.id && slot.dentistUserId &&
        (!providerId || slot.dentistUserId === providerId) && Date.parse(slot.startTime) > Date.now());
      setSlots(prev => after ? [...prev, ...current] : current);
      setMore(data.slots.length === 50 && current.length > 0);
    }
    read().catch(e => {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'Sikertelen betöltés.');
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [pool, providerId, from, after, retry, today]);

  return <>
    <label>Keresés ettől a naptól<input type="date" min={today} value={from} onChange={event => {
      setFrom(event.target.value); setAfter(undefined); setSlots([]); onSelect();
    }} /></label>
    <label>Szabad időpont<select value={selected?.id ?? ''} disabled={!slots.length}
      onChange={e => onSelect(slots.find(slot => slot.id === e.target.value))}>
      <option value="">Válasszon időpontot…</option>
      {slots.map(slot => <option key={slot.id} value={slot.id}>{slotLabel(slot)}</option>)}
    </select></label>
    {loading ? <p role="status">Szabad időpontok betöltése…</p>
      : error ? <p role="alert">{error} <button type="button" className="underline" onClick={() => setRetry(n => n + 1)}>Újra</button></p>
      : more ? <button type="button" className="vp-secondary" onClick={() => setAfter(slots.at(-1))}>További időpontok</button>
      : !slots.length && <p role="status">Nincs elérhető időpont. Válasszon másik napot vagy idősávtípust.</p>}
  </>;
}

export function FlowAppointmentDialog(props: Props) {
  // A stale selection must never turn into a write on a different patient.
  const key = [props.patientId, props.episode?.id, props.action.kind, props.recallTaskId,
    props.action.kind === 'book' ? props.initialSlot?.id : props.action.row.id].join('/');
  return <Editor key={key} {...props} />;
}

function Editor({ patientId, patientName, episode, action, initialSlot, recallTaskId, onSaved, onClose }: Props) {
  const user = useStaffUser();
  const row = action.kind === 'book' ? undefined : action.row;
  const chooseTime = action.kind === 'book' || action.kind === 'move';
  const purpose = initialSlot?.slotPurpose;
  const recall = action.kind === 'book' && !!recallTaskId;
  const fixedPool = recall ? 'control' : purpose === 'consult' || purpose === 'work' || purpose === 'control' ? purpose : undefined;
  const [pool, setPool] = useState<Pool>(fixedPool ?? (row?.isRecallLinked ? 'control' : row?.pool ??
    (row?.appointmentType === 'kontroll' || row?.appointmentType === 'recall' ? 'control' : episode ? 'work' : 'consult')));
  const [slot, setSlot] = useState(initialSlot);
  const [type, setType] = useState<AppointmentType | null>(recall ? 'recall' : row ? row.appointmentType ?? null : types[pool]);
  const [status, setStatus] = useState<AppointmentStatus | null>(row?.appointmentStatus ?? null);
  const [notes, setNotes] = useState(row?.completionNotes ?? '');
  const [late, setLate] = useState(!!row?.isLate);
  const [reason, setReason] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const pending = useRef(false);
  const correction = action.kind === 'status' && row?.appointmentStatus === 'completed' && status !== 'completed';
  const undo = row?.appointmentStatus === 'unsuccessful';
  const patch = row && outcomePatch(row, {
    appointmentStatus: status, completionNotes: notes, appointmentType: type, isLate: late, correctionReason: reason,
  });
  const typeOnly = action.kind === 'move' && !slot && type !== (row?.appointmentType ?? null);
  const invalid = (chooseTime && !slot && !typeOnly) || (action.kind === 'attempt' && reason.trim().length < 5) ||
    (action.kind === 'status' && (!patch || !Object.keys(patch).length ||
      (status === 'completed' && !notes.trim()) || (correction && !reason)));

  function allowed() {
    if (recallTaskId !== undefined && (!recall || !episode?.id || pool !== 'control' || type !== 'recall')) return false;
    return !!patientId && canManageAppointments(user) && (!episode || (episode.status === 'open' && episode.patientId === patientId)) &&
      (action.kind === 'book' || (action.row.patientId === patientId && (action.row.episodeId ?? null) === (episode?.id ?? null)
        && appointmentActions(action.row, user, Date.now())[action.kind]));
  }

  const slotError = !chooseTime ? '' : action.kind === 'book' && pool === 'work' && !episode ? 'Munkafázishoz válasszon aktív kezelést.'
    : recall && slot?.slotPurpose && !['control','flexible'].includes(slot.slotPurpose) ? 'Visszarendeléshez kontrollidőpontot válasszon.'
    : slot && (!slot.dentistUserId || !slot.id || !(Date.parse(slot.startTime) > Date.now())) ? 'Az időpont már nem választható.'
    : slot && episode?.assignedProviderId && episode.assignedProviderId !== slot.dentistUserId ? 'Az időpont másik orvoshoz tartozik.'
    : '';

  async function save() {
    if (pending.current || unconfirmed || invalid || !allowed() || slotError) return;
    if (chooseTime && !confirming) { setConfirming(true); return; }
    let method = 'PATCH';
    let url = '/api/appointments' + (row ? '/' + encodeURIComponent(row.id) : '');
    let payload: object | undefined;
    let result: string;
    if (action.kind === 'cancel') {
      method = 'DELETE';
      result = 'Időpont törölve, a foglalás felszabadult.';
    } else if (action.kind === 'attempt') {
      url += '/attempt-outcome';
      payload = { action: undo ? 'revert' : 'mark_unsuccessful', reason: reason.trim(), expectedVersion: row?.rowVersion };
      result = undo ? 'A sikertelen jelölés visszavonva.' : 'Sikertelen próba rögzítve.';
    } else if (action.kind === 'status' || typeOnly) {
      url += '/status';
      payload = { ...patch, expectedVersion: row?.rowVersion };
      result = typeOnly ? 'Az időpont típusa módosítva.' : 'A vizit adatai mentve.';
    } else {
      if (!slot || !(Date.parse(slot.startTime) > Date.now())) { setError('Válasszon jövőbeli időpontot.'); return; }
      method = row ? 'PUT' : 'POST';
      const expectedSlot = { startTime: slot.startTime, providerId: slot.dentistUserId, durationMinutes: slot.durationMinutes ?? null };
      payload = { timeSlotId: slot.id, expectedSlot,
        ...(recall && { recallTaskId }),
        ...(!row && { patientId, episodeId: episode?.id ?? null, pool, createdVia: 'worklist' }),
        ...(!row || type !== (row.appointmentType ?? null) ? { appointmentType: type } : {}) };
      result = row ? 'Időpont módosítva.' : 'Időpont lefoglalva.';
    }
    pending.current = true;
    setSaving(true);
    setError('');
    try {
      const response = await fetch(url, {
        method, credentials: 'include',
        headers: {
          ...(payload && { 'Content-Type': 'application/json' }),
          ...(row && (method === 'PUT' || method === 'DELETE') && { 'If-Match': '"' + row.rowVersion + '"' }),
        },
        body: payload ? JSON.stringify(payload) : undefined,
      });
      if (!response.ok) {
        setError(await toUserMessage(response, 'A művelet nem sikerült.'));
        return;
      }
      const data = await response.json();
      if (!data || typeof data !== 'object') throw new Error();
      const detail = { patientId, episodeId: episode?.id ?? null };
      window.dispatchEvent(new CustomEvent('treatment-flow:changed', { detail }));
      const warning = data.stageTransition?.skipped && data.stageTransition.message;
      onSaved({ patientId, result: warning ? result + ' ' + warning : result, notifications: data.notifications });
    } catch {
      setUnconfirmed(true);
      setError('A mentés eredménye nem ismert. Új próbálkozás előtt frissítse az időpontokat.');
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  const title = action.kind === 'attempt' && undo ? 'Sikertelen jelölés visszavonása' : titles[action.kind];
  const submit = action.kind === 'cancel' ? 'Foglalás törlése' : !chooseTime ? 'Mentés'
    : !confirming ? 'Ellenőrzés' : typeOnly ? 'Típus módosítása' : row ? 'Áthelyezés megerősítése' : 'Lefoglalom';

  // This dialog may be opened from a patient form. Never submit the parent form.
  return createPortal(<div className="vp-root tf-appointment-dialog">
    <PlannerDialog title={title} busy={saving} onClose={onClose}>
      <fieldset className="tf-appointment-fields" disabled={saving || unconfirmed}>
        <strong>{[patientName || row?.patientName, episode ? episode.caseTitle || episode.chiefComplaint || 'Aktív kezelés'
          : 'Kezeléshez nem kapcsolódó időpont'].filter(Boolean).join(' · ')}</strong>
        {row && <p><AppointmentDateTime appointment={row} label={action.kind === 'move' ? 'Jelenlegi időpont' : undefined} />{row.stepLabel && ' · ' + row.stepLabel}</p>}
        {!allowed() ? <p role="alert">Ez a művelet már nem érhető el. Ellenőrizze a kezelés és az időpont állapotát.</p> : <>
          {action.kind === 'cancel' && <p>Biztosan törli a foglalást? Az idősáv ismét foglalható lesz. A rendszer értesítést küldhet az érintetteknek.</p>}
          {action.kind === 'attempt' && <label>Indok (legalább 5 karakter)
            <textarea required minLength={5} value={reason} onChange={e => setReason(e.target.value)} />
          </label>}
          {action.kind === 'status' && <>
            <label>Státusz<select value={status ?? ''} disabled={undo} onChange={e => setStatus((e.target.value || null) as AppointmentStatus | null)}>
              <option value="" disabled={row?.appointmentStatus === 'completed'}>Eredmény nélkül</option>
              <option value="completed">Sikeresen teljesült</option>
              <option value="no_show">Nem jelent meg</option>
              <option value="cancelled_by_patient">Beteg lemondta</option>
              <option value="cancelled_by_doctor">Orvos lemondta</option>
              {undo && <option value="unsuccessful">Sikertelen próba</option>}
            </select></label>
            {correction && <OutcomeCorrection reason={reason} onChange={setReason} releaseSlot={status !== 'no_show'} />}
            {status && <label>{status === 'completed' ? 'Mi történt? (kötelező)' : 'Megjegyzés'}
              <textarea value={notes} onChange={e => setNotes(e.target.value)} />
            </label>}
            <label className="tf-late"><input type="checkbox" checked={late} onChange={e => setLate(e.target.checked)} />Késés</label>
          </>}
          {chooseTime && !confirming && <>
            {episode?.assignedProviderName && <p>Kezelőorvos · {episode.assignedProviderName}</p>}
            {action.kind === 'book' && !fixedPool && <label>Idősávtípus<select value={pool} onChange={e => {
              const next = e.target.value as Pool;
              setPool(next); setType(types[next]); setSlot(initialSlot); setError('');
            }}>
              {Object.entries(pools).filter(([id]) => id !== 'work' || episode).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select></label>}
            {!initialSlot && <SlotChoices key={pool} pool={pool} providerId={episode?.assignedProviderId} selected={slot} onSelect={setSlot} />}
          </>}
          {(chooseTime || action.kind === 'status') && !confirming && <label>Időpont típusa
            <select value={type ?? ''} disabled={recall || row?.isRecallLinked} onChange={e => setType((e.target.value || null) as AppointmentType | null)}>
              <option value="">Nincs megadva</option>
              {APPOINTMENT_TYPE_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </label>}
          {slot && chooseTime && <div className="tf-book-summary">
            <strong>{row ? 'Új időpont' : 'Kiválasztott időpont'}</strong>
            <div>{slotLabel(slot)}</div>
            {type && <div>{getAppointmentTypeLabel(type)}</div>}
          </div>}
          {typeOnly && <p>Az időpont változatlan marad. Új típus · {getAppointmentTypeLabel(type) || 'Nincs megadva'}</p>}
          {confirming && !typeOnly && <p>A rendszer a mentés után értesítést küldhet az érintetteknek.</p>}
          {(slotError || error) && <p role="alert">{slotError || error}</p>}
        </>}
      </fieldset>
      <div className="vp-dialog-actions">
        <button type="button" className="vp-secondary" disabled={saving} onClick={onClose}>Mégse</button>
        {confirming && !unconfirmed && <button type="button" disabled={saving} className="vp-secondary" onClick={() => {
          setConfirming(false); setError(''); setSlot(initialSlot);
        }}>Vissza</button>}
        {allowed() && <button key={submit} type="button" className="vp-primary" data-danger={action.kind === 'cancel'}
          disabled={invalid || saving || unconfirmed || !!slotError} onClick={save}>{saving ? 'Mentés…' : submit}</button>}
      </div>
    </PlannerDialog>
  </div>, document.body);
}
