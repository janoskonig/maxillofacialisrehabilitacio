import { useState } from 'react';
import { ArrowDown, ArrowUp, LockKeyhole, Plus, Trash2 } from 'lucide-react';
import type { FlowPatient, FlowSnapshot, FlowStep } from '@/lib/treatment-flow/types';
import { PlannerDialog } from '../PlannerDialog';
import { appointmentInstant } from '../outcome';
import { providerCalendar } from '@/lib/treatment-flow/engine';

type Props = {
  data: FlowSnapshot;
  patient: FlowPatient;
  onClose: () => void;
  onApply: (next: FlowSnapshot) => void;
};

export function PlanEditor({ data, patient, onClose, onApply }: Props) {
  const [draft, setDraft] = useState(() => data.steps.filter(s => s.patient === patient.id));
  const [priority, changePriority] = useState(patient.priority);
  const fixed = (step: FlowStep) => step.completed || data.assignments.some(a => a.step === step.id);
  const patch = (id: string, values: Partial<FlowStep>) =>
    setDraft(rows => rows.map(s => s.id === id ? { ...s, ...values } : s));
  const move = (a: number, b: number) => {
    const next = [...draft];
    [next[a], next[b]] = [next[b], next[a]];
    setDraft(next);
  };
  return <PlannerDialog wide title="Kezelési terv modellezése" onClose={onClose}>
    <p>{patient.name} · Csak a szimuláció változik. A számítás a betöltött időpontokat használja.</p>
    <form className="tf-edit" onSubmit={event => {
      event.preventDefault();
      // The editor works with ordered, grouped visits. It never separates a merged phase.
      const visits = draft.map((s, i) => ({ ...s, name: s.name.trim(), deps: i ? [draft[i - 1].id] : [] }));
      onApply({ ...data, patients: data.patients.map(p => p === patient ? { ...p, priority } : p),
        steps: [...data.steps.filter(s => s.patient !== patient.id), ...visits] });
    }}>
      <label>Prioritás a szimulációban
        <select value={priority} onChange={e => changePriority(Number(e.target.value))}>
          <option value="1">Alap</option><option value="2">Közepes</option><option value="3">Magas</option>
        </select>
      </label>
      {draft.map((s, i) => <div key={s.id} className="tf-edit-row">
        <label>{i + 1}. alkalom<input required maxLength={180} value={s.name} disabled={fixed(s)}
          onChange={e => patch(s.id, { name: e.target.value })} /></label>
        <label>Perc<input type="number" min={1} max={1440} disabled={fixed(s)} value={s.minutes || ''}
          onChange={e => patch(s.id, { minutes: +e.target.value })} /></label>
        <label>Szünet (nap)<input type="number" min={0} max={3650} required value={s.gap} disabled={fixed(s) || i === 0}
          onChange={e => patch(s.id, { gap: +e.target.value })} /></label>
        {fixed(s) ? <span className="tf-lock"><LockKeyhole />Rögzített</span> : <div>
          <button type="button" className="tf-square" aria-label={i + 1 + '. alkalom előre'} disabled={!i || fixed(draft[i - 1])} onClick={() => move(i, i - 1)}><ArrowUp /></button>
          <button type="button" className="tf-square" aria-label={i + 1 + '. alkalom hátra'} disabled={!draft[i + 1] || fixed(draft[i + 1])} onClick={() => move(i, i + 1)}><ArrowDown /></button>
          <button type="button" className="tf-square" aria-label={i + 1 + '. alkalom kihagyása'} onClick={() => setDraft(draft.filter(v => v !== s))}><Trash2 /></button>
        </div>}
      </div>)}
      <button type="button" className="tf-btn" onClick={() => setDraft([...draft, {
        name: 'Új alkalom', id: 'step-' + crypto.randomUUID(), patient: patient.id, gap: 7, minutes: 30, deps: [], completed: false,
      }])}><Plus />Alkalom hozzáadása</button>
      <p>Az új alkalmakhoz a kiválasztott orvos összes betöltött szabad helyét vizsgáljuk. A rögzített alkalmak nem mozdulnak.</p>
      <div className="vp-dialog-actions">
        <button type="button" className="tf-btn" onClick={onClose}>Mégse</button>
        <button className="tf-btn tf-main" disabled={!draft.length || draft.some(s => !s.name.trim())}>Terv kipróbálása</button>
      </div>
    </form>
  </PlannerDialog>;
}

export function AddOpening({ data, patient, onClose, onApply, today }: Props & { today: string }) {
  const [error, setError] = useState('');
  return <PlannerDialog title="Próbaidőpont hozzáadása" onClose={onClose}>
    <p>{data.doctors.find(d => d.id === patient.doctor)?.name} · Az időpont csak ebben a szimulációban jelenik meg.</p>
    <form className="tf-edit" onSubmit={event => {
      event.preventDefault();
      const f = new FormData(event.currentTarget);
      const day = String(f.get('day')), time = String(f.get('clock')), minutes = Number(f.get('minutes'));
      const stamp = appointmentInstant(day, time);
      if (!stamp || Date.parse(stamp) <= Date.now()) return setError('Adj meg egy érvényes jövőbeli kezdést.');
      if (data.appointments.some(a => a.doctor === patient.doctor && a.day === day && a.time === time)) {
        return setError('Ezzel a kezdéssel már szerepel időpont a naptárban.');
      }
      if (!providerCalendar(data, patient.doctor).available({ day, time, minutes })) {
        return setError('Az időpont egy rögzített vagy kézzel kiválasztott időponttal ütközik.');
      }
      const id = 'trial-' + crypto.randomUUID();
      onApply({ ...data, appointments: [...data.appointments, { id, doctor: patient.doctor, day, time, minutes, patient: null, locked: false }],
        steps: data.steps.map(s => s.eligibleSlots && !s.completed && !s.blocked && data.patients.find(p => p.id === s.patient)?.doctor === patient.doctor ? { ...s, eligibleSlots: [...s.eligibleSlots, id] } : s) });
    }}>
      <label>Dátum<input type="date" name="day" required min={today} defaultValue={today} /></label>
      <label>Kezdés<input type="time" required name="clock" defaultValue="09:00" /></label>
      <label>Időtartam (perc)<input type="number" required name="minutes" min={1} max={720} defaultValue={60} /></label>
      {error && <p role="alert">{error}</p>}
      <div className="vp-dialog-actions"><button type="button" className="tf-btn" onClick={onClose}>Mégse</button>
        <button className="tf-btn tf-main">Hozzáadás a szimulációhoz</button></div>
    </form>
  </PlannerDialog>;
}
