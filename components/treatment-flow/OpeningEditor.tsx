'use client';

import { useRef, useState, type FormEvent } from 'react';
import { Save, Trash2 } from 'lucide-react';
import { useRemoteData } from '@/hooks/useRemoteData';
import { clinicTime, clinicDateKey } from '@/lib/datetime';
import type { CalendarSlot } from '@/lib/calendar-view';
import type { AuthUser } from '@/lib/auth';
import { appointmentInstant } from '@/components/visit-plan/planner/outcome';
import { PlannerDialog } from '@/components/visit-plan/planner/PlannerDialog';
import '@/components/visit-plan/planner/planner.css';

export const purposes: Record<string, string> = {
  consult: 'Konzultáció', work: 'Munkafázis', control: 'Kontroll', flexible: 'Rugalmas',
};

export type OpeningAction =
  | { kind: 'create'; day: string; doctor?: string }
  | { kind: 'edit'; slot: CalendarSlot; minutes: number; pool: string }
  | { kind: 'delete'; slot: CalendarSlot };

export function OpeningEditor({ action, user, onClose, onSaved }: {
  action: OpeningAction; user: AuthUser; onClose: () => void;
  onSaved: (message: string, slot?: Pick<CalendarSlot, 'id' | 'startTime'>) => void;
}) {
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const slot = action.kind === 'create' ? undefined : action.slot;
  const deleting = action.kind === 'delete';
  const selectDoctor = action.kind === 'create' && user.role === 'admin';
  const { data, status, retry } = useRemoteData<{ doctors: { id: string; name: string; email: string }[] }>(
    selectDoctor ? '/api/users/doctors?forSlotPicker=1' : null,
  );
  const today = clinicDateKey(new Date());
  const day = action.kind === 'create' ? (action.day < today ? today : action.day) : clinicDateKey(new Date(action.slot.startTime));
  const title = deleting ? 'Időablak törlése' : slot ? 'Időablak módosítása' : 'Új időablak';

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    let body;
    if (!deleting) {
      const values = new FormData(event.currentTarget);
      const startTime = appointmentInstant(String(values.get('day')), String(values.get('time')));
      if (!startTime || Date.parse(startTime) <= Date.now()) {
        setError('Érvényes, jövőbeli kezdést adj meg budapesti idő szerint.');
        return;
      }
      body = JSON.stringify({
        startTime, durationMinutes: Number(values.get('duration')), slotPurpose: values.get('purpose'),
        cim: values.get('address'), teremszam: values.get('room'),
        userId: selectDoctor ? values.get('provider') : undefined, expectedVersion: slot?.version,
      });
    }
    const query = deleting && slot?.version ? '?' + new URLSearchParams({ expectedVersion: slot.version }) : '';
    pending.current = true;
    setError(''); setBusy(true);
    try {
      const response = await fetch('/api/time-slots' + (slot ? '/' + encodeURIComponent(slot.id) : '') + query, {
        method: deleting ? 'DELETE' : slot ? 'PUT' : 'POST',
        credentials: 'include', headers: body ? { 'Content-Type': 'application/json' } : undefined, body,
      });
      const result = await response.json();
      if (!response.ok) {
        setError(result.error || 'Az időablak mentése nem sikerült.');
        return;
      }
      if (deleting ? !result.success : !result.timeSlot?.id || !result.timeSlot.startTime) throw new Error();
      onSaved(deleting ? 'Az időablak törölve.' : 'Az időablak mentve.', result.timeSlot);
    } catch {
      setError('A mentést nem sikerült ellenőrizni. Újabb próbálkozás előtt frissítsd a listát.');
    } finally {
      pending.current = false; setBusy(false);
    }
  }

  return <div className="vp-root">
    <PlannerDialog title={title} onClose={onClose} busy={busy}>
      <form className="cf-edit" onSubmit={submit}>
        <fieldset disabled={busy}>
          {slot && <strong>{slot.dentistName || slot.dentistEmail} · {day} · {clinicTime(slot.startTime)}</strong>}
          {action.kind === 'delete' ? <p>Biztosan törlöd ezt a szabad időablakot? A törlés nem vonható vissza.</p> : <>
            {selectDoctor ? status === 'loading' ? <p role="status">Orvosok betöltése…</p>
              : !data?.doctors?.length ? <p role="alert">Nem található orvos. <button type="button" className="underline" onClick={retry}>Újra</button></p>
              : <label>Rendelő orvos
                <select required className="cf-control" name="provider" defaultValue={action.kind === 'create' ? action.doctor || '' : ''}>
                  <option value="">Válassz orvost…</option>
                  {data.doctors.map(d => <option key={d.id} value={d.id}>{d.name || d.email}</option>)}
                </select>
              </label> : !slot && <strong>{user.name || user.email}</strong>}
            <div className="cf-edit-pair">
              <label>Dátum<input className="cf-control" type="date" name="day" required min={today} defaultValue={day} /></label>
              <label>Kezdés (Budapest)<input className="cf-control" type="time" name="time" required defaultValue={slot ? clinicTime(slot.startTime) : ''} /></label>
            </div>
            <div className="cf-edit-pair">
              <label>Időtartam (perc)<input className="cf-control" type="number" name="duration" required min={1} max={1440}
                defaultValue={action.kind === 'edit' ? action.minutes : 30} /></label>
              <label>Cél<select className="cf-control" name="purpose" defaultValue={action.kind === 'edit' ? action.pool : 'flexible'}>
                {Object.entries(purposes).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select></label>
            </div>
            <label>Rendelő címe<input className="cf-control" name="address" maxLength={255} defaultValue={slot?.cim ?? '1088 Budapest, Szentkirályi utca 47'} /></label>
            <label>Terem<input className="cf-control" name="room" maxLength={50} defaultValue={slot?.teremszam || ''} /></label>
          </>}
        </fieldset>
        {error && <p role="alert" className="cf-draft">{error}</p>}
        <div className="cf-group justify-end">
          <button type="button" className="cf-control" onClick={onClose} disabled={busy}>Mégse</button>
          <button type="submit" className={'cf-control ' + (deleting ? 'cf-delete' : 'cf-primary')}
            disabled={busy || (selectDoctor && !data?.doctors?.length)}>
            {deleting ? <Trash2 /> : <Save />}{busy ? 'Folyamatban…' : deleting ? 'Törlés megerősítése' : 'Időablak mentése'}
          </button>
        </div>
      </form>
    </PlannerDialog>
  </div>;
}
