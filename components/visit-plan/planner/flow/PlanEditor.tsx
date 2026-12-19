import { useState } from 'react';
import { ArrowDown, ArrowUp, LockKeyhole, Plus, Trash2 } from 'lucide-react';
import type { EpisodeTreatmentPlanRecord } from '@/lib/episode-treatment-plan';
import type { FlowPatient, FlowScope, FlowSnapshot, FlowStep } from '@/lib/treatment-flow/types';
import { PlannerDialog } from '../PlannerDialog';
import { appointmentInstant } from '../outcome';
import { providerCalendar } from '@/lib/treatment-flow/engine';

type Props = {
  data: FlowSnapshot;
  patient: FlowPatient;
  onClose: () => void;
  onApply: (next: FlowSnapshot) => void;
};

type VisitDraft = FlowStep & { pool?: 'work' | 'consult' | 'control' };
type EditorProps = Props & {
  preview?: boolean;
  canEditScope?: boolean;
  devices?: EpisodeTreatmentPlanRecord['devices'];
  persist?: {
    patientId: string;
    episodeId: string;
    revision?: string;
    baseline: FlowSnapshot;
    onSaved: () => void;
  };
};

function validTeeth(scope?: FlowScope) {
  if (!scope) return true;
  return new Set(scope.teeth).size === scope.teeth.length && scope.teeth.every(n =>
    /^[1-4][1-8]$/.test(n) && (scope.jaw === 'felso' ? +n < 30 : scope.jaw === 'also' ? +n > 30 : true));
}

function scopeChanges(before: FlowScope | undefined, after: FlowScope | undefined) {
  if (!after || after.readOnly) return {};
  const same = (a: string[], b: string[]) => [...a].sort().join(',') === [...b].sort().join(',');
  return {
    ...(!same(before?.teeth ?? [], after.teeth) && { teeth: after.teeth }),
    ...(after.prosthesisIds && (!before?.prosthesisIds || !same(before.prosthesisIds, after.prosthesisIds)) &&
      { prosthesisIds: after.prosthesisIds }),
  };
}

function VisitScope({ index, scope, devices, disabled, update }: {
  index: number; scope: FlowScope; devices?: EpisodeTreatmentPlanRecord['devices'];
  disabled: boolean; update: (value: FlowScope) => void;
}) {
  const [text, setText] = useState(scope.teeth.join(', '));
  const options = devices?.filter(p => p.assignable &&
    (!scope.jaw || scope.jaw === 'mindketto' || scope.jaw === p.jaw)) ?? [];
  const selected = scope.prosthesisIds;
  const unresolved = selected?.some(id => !options.some(p => p.id === id));
  return <fieldset className="tf-visit-scope" disabled={disabled}>
    <legend className="sr-only">{index}. alkalom részletei</legend>
    <label>Foghelyek
      <input aria-label={index + '. alkalom foghelyei'} placeholder="pl. 11, 12" value={text} maxLength={180}
        aria-invalid={!validTeeth(scope)}
        onChange={e => {
          const value = e.target.value;
          setText(value);
          update({ ...scope, teeth: value.split(/[,;\s]+/).filter(Boolean) });
        }}/>
    </label>
    {!validTeeth(scope) && <span role="alert">Adj meg különböző, kétjegyű fogszámokat a megfelelő állcsonton.</span>}
    {!!options.length && !unresolved && <div>
      <span>Kapcsolódó fogpótlás</span>
      <div className="flex flex-wrap gap-1">
        <button type="button" aria-pressed={selected?.length === 0} onClick={() => update({...scope, prosthesisIds: []})}>
          Közös lépés
        </button>
        {options.map(device => {
          const active = selected?.includes(device.id) ?? false;
          return <button type="button" key={device.id} aria-pressed={active} onClick={() => update({
            ...scope, prosthesisIds: active ? selected!.filter(id => id !== device.id) : [...(selected ?? []), device.id],
          })}>{device.label} · {device.jaw === 'felso' ? 'felső' : 'alsó'}</button>;
        })}
      </div>
    </div>}
    {unresolved && <span>A meglévő fogpótlás-kapcsolat megmarad.</span>}
  </fieldset>;
}

// Updates are sparse. In particular, an auto-generated visit title is never
// written to its label just because another visit was added or moved.
function planChanges(before: FlowStep[], draft: VisitDraft[]) {
  const prior = new Map(before.map(s => [s.id, s]));
  const remaining = new Set(draft.map(s => s.id));
  const removed = before.filter(s => !remaining.has(s.id));
  let changed = !!removed.length;
  const rows = draft.map((step, index) => {
    const old = prior.get(step.id);
    if (!old) {
      changed = true;
      return { id: null, ...scopeChanges(undefined, step.scope), name: step.name.trim(), gap: step.gap, minutes: step.minutes, pool: step.pool ?? 'work' };
    }
    const patch = {
      ...scopeChanges(old.scope, step.scope),
      ...(old.name.trim() !== step.name.trim() && { name: step.name.trim() }),
      ...(old.gap !== step.gap && { gap: step.gap }),
      ...(old.minutes !== step.minutes && { minutes: step.minutes }),
    };
    if (Object.keys(patch).length || before[index]?.id !== step.id) changed = true;
    return { id: step.id, ...patch };
  });
  return { rows, removed, changed };
}

export function PlanEditor({ data, devices, canEditScope, patient, onClose, onApply, persist, preview = !persist }: EditorProps) {
  const [draft, setDraft] = useState<VisitDraft[]>(() => data.steps.filter(s => s.patient === patient.id));
  const [priority, changePriority] = useState(patient.priority);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmRemoval, setConfirmRemoval] = useState(false);
  const [stale, setStale] = useState(false);
  const prior = (persist?.baseline ?? data).steps.filter(s => s.patient === patient.id);
  const { rows, removed, changed } = planChanges(prior, draft);
  const fixed = (step: FlowStep) => step.completed || step.planLocked || data.assignments.some(a => a.step === step.id);
  const patch = (id: string, values: Partial<VisitDraft>) =>
    setDraft(steps => steps.map(s => s.id === id ? { ...s, ...values } : s));
  const move = (a: number, b: number) => {
    const next = [...draft];
    [next[a], next[b]] = [next[b], next[a]];
    setDraft(next);
  };
  const invalid = draft.some(s => !s.name.trim() || (!s.scope?.readOnly && !fixed(s) &&
    scopeChanges(prior.find(row => row.id === s.id)?.scope, s.scope).teeth && !validTeeth(s.scope)));
  const canSave = !!persist?.revision && !busy && !stale && changed && !invalid &&
    rows.every(r => r.minutes == null || r.minutes > 0) && (!removed.length || confirmRemoval);

  async function save() {
    if (!persist || !canSave) return;
    setBusy(true);
    setError('');
    try {
      const response = await fetch('/api/episodes/' + encodeURIComponent(persist.episodeId) + '/visits/plan', {
        method: 'PATCH', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ patientId: persist.patientId, revision: persist.revision, rows, remove: removed.map(s => s.id) }),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok || !result?.saved) {
        if (response.status === 409 && result?.code === 'STALE_PLAN') setStale(true);
        setError(typeof result?.error === 'string' ? result.error : 'A mentés nem sikerült. Ellenőrizd a tervet.');
        setBusy(false);
        return;
      }
    } catch {
      setError('Nem érkezett visszaigazolás. Újabb mentés előtt ellenőrizd a tervet.');
      setBusy(false);
      return;
    }
    persist.onSaved();
  }

  return <PlannerDialog wide title={persist ? 'Kezelési terv szerkesztése' : 'Kezelési terv modellezése'} onClose={onClose} busy={busy}>
    <p>{patient.name} · {persist ? patient.type : 'Csak a szimuláció változik. A számítás a betöltött időpontokat használja.'}</p>
    {persist && <p className="mt-2 text-sm">A mentés a kezelés alkalmait frissíti. Az időpontokat külön kell lefoglalni.
      {preview && ' Mentés után az új terv töltődik be, a próbaidőpontok és a többi vázlat elvész.'}
    </p>}
    <form className="tf-edit" onSubmit={event => {
      event.preventDefault();
      if (busy || invalid) return;
      if (!preview) { void save(); return; }
      const visits = draft.map((s, i) => ({ ...s, name: s.name.trim(), deps: i ? [draft[i - 1].id] : [] }));
      onApply({ ...data, patients: data.patients.map(p => p === patient ? { ...p, priority } : p),
        steps: [...data.steps.filter(s => s.patient !== patient.id), ...visits] });
    }}>
      {preview && <label>Prioritás a szimulációban
        <select disabled={busy} value={priority} onChange={e => changePriority(Number(e.target.value))}>
          <option value="1">Alap</option><option value="2">Közepes</option><option value="3">Magas</option>
        </select>
      </label>}
      {draft.map((s, i) => <div key={s.id} className="tf-edit-row">
        <label>{i + 1}. alkalom<input required maxLength={200} value={s.name} disabled={busy || fixed(s)}
          onChange={e => patch(s.id, { name: e.target.value })} /></label>
        <label>Perc<input type="number" min={1} max={1440} disabled={busy || fixed(s)} value={s.minutes || ''}
          required={!!persist && !prior.some(v => v.id === s.id && !v.minutes)}
          onChange={e => patch(s.id, { minutes: +e.target.value })} /></label>
        <label>Szünet (nap)<input type="number" min={0} max={3650} required value={s.gap} disabled={busy || fixed(s) || i === 0}
          onChange={e => patch(s.id, { gap: +e.target.value })} /></label>
        {fixed(s) ? <span className="tf-lock"><LockKeyhole />Rögzített</span> : <div>
          <button type="button" className="tf-square" aria-label={i + 1 + '. alkalom előre'} disabled={busy || !i || !!fixed(draft[i - 1])} onClick={() => move(i, i - 1)}><ArrowUp /></button>
          <button type="button" className="tf-square" aria-label={i + 1 + '. alkalom hátra'} disabled={busy || !draft[i + 1] || !!fixed(draft[i + 1])} onClick={() => move(i, i + 1)}><ArrowDown /></button>
          <button disabled={busy || s.keepGroup} type="button" className="tf-square" aria-label={i + 1 + (persist ? '. alkalom törlése' : '. alkalom kihagyása')}
            title={s.keepGroup ? 'Összevont munkafázisok' : undefined}
            onClick={() => { setConfirmRemoval(false); setDraft(draft.filter(v => v !== s)); }}><Trash2 /></button>
        </div>}
        {persist && canEditScope && !fixed(s) && !s.keepGroup && !s.scope?.readOnly && (s.scope || !prior.some(v => v.id === s.id)) &&
          <VisitScope index={i+1} scope={s.scope ?? {teeth: []}} devices={devices} disabled={busy}
            update={scope => patch(s.id, { scope })} />}
        {persist && !prior.some(v => v.id === s.id) && <label className="col-span-full">Az alkalom típusa
          <select disabled={busy || fixed(s)} value={s.pool ?? 'work'} onChange={e => patch(s.id, { pool: e.target.value as VisitDraft['pool'] })}>
            <option value="work">Kezelés</option><option value="consult">Konzultáció</option><option value="control">Kontroll</option>
          </select>
        </label>}
      </div>)}
      <button type="button" disabled={busy} className="tf-btn" onClick={() => setDraft([...draft, {
        name: 'Új alkalom', id: 'step-' + crypto.randomUUID(), patient: patient.id, gap: draft.length ? 7 : 0, minutes: 30, deps: [], completed: false,
      }])}><Plus />Alkalom hozzáadása</button>
      {preview && <p>Az új alkalmakhoz a kiválasztott orvos összes betöltött szabad helyét vizsgáljuk. A rögzített alkalmak nem mozdulnak.</p>}
      {persist && !!removed.length && <label className="rounded border border-amber-400 p-2"><span>
        <input type="checkbox" disabled={busy} checked={confirmRemoval} onChange={e => setConfirmRemoval(e.target.checked)} />{' '}
        Törlöm a következő alkalmakat a mentett tervből · {removed.map(s => s.name).join(', ')}
      </span></label>}
      {error && <p role="alert" className="text-red-700 dark:text-red-300">{error}</p>}
      <div className="vp-dialog-actions">
        <button type="button" disabled={busy} className="tf-btn" onClick={onClose}>Mégse</button>
        {preview && <button className={persist ? 'tf-btn' : 'tf-btn tf-main'} disabled={busy || !draft.length || invalid}>Terv kipróbálása</button>}
        {persist && <button className="tf-btn tf-main" type={preview ? 'button' : 'submit'} disabled={!canSave}
          onClick={preview ? e => { if (e.currentTarget.form?.reportValidity()) void save(); } : undefined}>
          {busy ? 'Mentés…' : 'Terv mentése'}
        </button>}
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
