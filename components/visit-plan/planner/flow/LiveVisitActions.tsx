import { useRef, useState } from 'react';
import { CalendarCheck, CalendarDays, Pencil, Layers } from 'lucide-react';
import Link from 'next/link';
import type { FlowAppointment, FlowPatient, FlowStep } from '@/lib/treatment-flow/types';
import { treatmentPlannerHref } from '@/lib/treatment-workspace';
import { PlannerDialog } from '../PlannerDialog';
import { dateLabel, type PlannerVisit } from '../model';

export type FlowTarget = { patientId: string; episodeId: string };

type Props = {
  target: FlowTarget;
  patient: FlowPatient;
  visit?: PlannerVisit;
  active?: FlowStep;
  hasUnassigned?: boolean;
  slot?: FlowAppointment;
  provider?: string;
  draftChanged: boolean;
  onEdit: () => void;
  onManage?: (id?: string) => void;
  onChanged: (message: string) => void;
};

/** A draft or a worker suggestion is never authority to book. Its visit, phase
 * and slot must all exist together in the last server snapshot. */
export function LiveVisitActions({ target, patient, visit, active, hasUnassigned, slot, provider, draftChanged, onEdit, onManage, onChanged }: Props) {
  const [dialog, setDialog] = useState<'prepare' | 'book'>();
  const [error, setError] = useState('');
  const [override, setOverride] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const item = visit?.item;
  const appointmentId = visit?.appointmentId ?? undefined;
  const historyUrl = treatmentPlannerHref(target.patientId, target.episodeId) + '&appointments=1' +
    (appointmentId ? '&statusAppointmentId=' + encodeURIComponent(appointmentId) : '');
  const action = appointmentId && visit?.status === 'booked' ? 'Áthelyezés vagy lemondás' : 'Időpontok kezelése';
  const canBook = !draftChanged && active && !active.completed && !active.blocked &&
    visit?.id === active.id && visit.status === 'open' && !visit.unavailable &&
    item && item.episodeId === target.episodeId && item.patientId === target.patientId &&
    item.workPhaseId && visit.phase?.id === item.workPhaseId && !item.bookedAppointmentId &&
    slot && slot.startTime && !slot.locked && !slot.patient && slot.doctor === patient.doctor &&
    active.eligibleSlots?.includes(slot.id);

  function close() {
    setDialog(undefined); setError(''); setOverride(false); setReason('');
  }
  async function submit() {
    if (running.current || !visit || !dialog || draftChanged) return;
    const prepare = dialog === 'prepare';
    if (prepare ? !visit.needsMerge : !canBook || !slot || !item) return;
    running.current = true;
    setBusy(true); setError('');
    try {
      const url = prepare ? '/api/episodes/' + encodeURIComponent(target.episodeId) +
        '/visits/' + encodeURIComponent(visit.id) + '/prepare-booking' : '/api/appointments';
      const response = await fetch(url, {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: prepare ? undefined : JSON.stringify({
          patientId: target.patientId, episodeId: target.episodeId,
          timeSlotId: slot!.id, expectedVisitId: visit.id, expectedAppointmentId: null,
          expectedSlot: { startTime: slot!.startTime, providerId: slot!.doctor, durationMinutes: slot!.durationInferred ? null : slot!.minutes },
          pool: item!.pool, stepCode: item!.stepCode, stepSeq: item!.stepSeq, workPhaseId: item!.workPhaseId,
          requiresPrecommit: item!.requiresPrecommit === true, createdVia: 'worklist',
          ...(override ? { overrideReason: reason.trim() } : {}),
        }),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok) {
        if (response.status === 409 && ['STEP_PREREQUISITE_NOT_MET', 'ONE_HARD_NEXT_VIOLATION'].includes(result?.code)) {
          setOverride(true);
        }
        setError(typeof result?.error === 'string' ? result.error : 'A mentés sikertelen. Ellenőrizd a friss adatokat.');
        return;
      }
      if (prepare ? !result?.primaryWorkPhaseId : !result?.appointment?.id) {
        setError('Nem érkezett visszaigazolás. Újabb próbálkozás előtt töltsd újra a tervet.');
        return;
      }
      close();
      onChanged(prepare ? 'Az alkalom munkafázisait összevontuk.' : 'Időpont lefoglalva · ' + patient.name + ' · ' + dateLabel(slot!.day, true) + ' ' + slot!.time);
    } catch {
      setError('A mentést nem sikerült ellenőrizni. Újabb próbálkozás előtt töltsd újra a tervet.');
    } finally { running.current = false; setBusy(false); }
  }
  return <div className="tf-live" role="group" aria-label="Kezelés és foglalás">
    <div className="tf-live-step">
      <strong>{active?.name || (hasUnassigned ? 'Kezelési alkalmak' : 'Új kezelési terv')}</strong>
      <span>{draftChanged ? 'Foglalás előtt mentsd az alkalmak módosításait.' :
        !active && hasUnassigned ? 'Új alkalom felvétele előtt ellenőrizd a korábbi bejegyzéseket.' :
        !active ? 'A terv szerkesztésével felveheted az első alkalmat.' :
        visit?.status === 'booked' || visit?.status === 'done' ? patient.name :
        visit?.unavailable || (slot ? (canBook ? dateLabel(slot.day, true) + ' · ' + slot.time + ' · ' + provider :
          'Ehhez az alkalomhoz válassz másik szabad időpontot.') : 'Válassz szabad időpontot a naptárból vagy a listából.')}</span>
    </div>
    {draftChanged && <button className="tf-btn tf-main" type="button" onClick={onEdit}><Pencil />Terv mentése</button>}
    {visit?.needsMerge && !draftChanged && <button type="button" className="tf-btn" onClick={() => setDialog('prepare')}><Layers />Összevonás</button>}
    {canBook && <button className="tf-btn tf-main" type="button" onClick={() => setDialog('book')}><CalendarCheck />Időpont foglalása</button>}
    {onManage ? appointmentId && <button className="tf-btn" type="button" onClick={() => onManage(appointmentId)}><CalendarDays />{action}</button> :
      <Link prefetch={false} href={historyUrl} className="tf-btn"><CalendarDays />{action}</Link>}
    {dialog && <PlannerDialog title={dialog === 'prepare' ? 'Munkafázisok összevonása' : 'Foglalás megerősítése'} busy={busy} onClose={close}>
      <form className="tf-edit" onSubmit={event => { event.preventDefault(); void submit(); }}>
        <strong>{patient.name} · {patient.type}</strong>
        <p>{visit?.title} · {visit?.phase?.label}</p>
        {dialog === 'prepare' ? <p>A nyitott munkafázisokat egy alkalomként mentjük. Az időpontot ezután választhatod ki.</p> :
          slot && <>
            <strong>{dateLabel(slot.day, true)} · {slot.time} · {slot.minutes} perc</strong>
            <p>{provider}</p>
            {active && active.minutes > slot.minutes && <p className="tf-warning">A tervezett {active.minutes} percből csak {slot.minutes} percet foglalsz le.</p>}
            <p>A foglalás bekerül a betegkartonba. A rendszer a beállítások szerint értesíti a beteget és az orvost.</p>
          </>}
        {error && <p role="alert" className="tf-warning">{error}</p>}
        {override && <label>Eltérés indoka (legalább 10 karakter)<input required minLength={10} maxLength={500}
          value={reason} onChange={event => setReason(event.target.value)} /></label>}
        <div className="vp-dialog-actions">
          <button type="button" className="tf-btn" disabled={busy} onClick={close}>Mégse</button>
          <button className="tf-btn tf-main" disabled={busy || (override && reason.trim().length < 10)}>
            {busy ? 'Mentés…' : dialog === 'prepare' ? 'Összevonás mentése' : override ? 'Foglalás indoklással' : 'Lefoglalom'}
          </button>
        </div>
      </form>
    </PlannerDialog>}
  </div>;
}
