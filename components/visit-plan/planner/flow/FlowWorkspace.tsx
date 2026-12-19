'use client';

import { useUnsavedNavigation } from '@/hooks/useUnsavedNavigation';
import { useEffect, useMemo, useState } from 'react';
import { CalendarDays, Check, ChevronRight, AlertCircle, FlaskConical, ListTree, Lock, Pencil, Plus, RotateCcw, SlidersHorizontal, X } from 'lucide-react';
import type { FlowSnapshot, Weights } from '@/lib/treatment-flow/types';
import { createSimulationEngine, providerCalendar, PROFILES } from '@/lib/treatment-flow/engine';
import { dateLabel, dayKey, monday, time, type PlannerVisit } from '../model';
import { Scope, type DentalStatus } from '../Scope';
import { Alternatives, profiles } from './Alternatives';
import { Panel, Openings, Timeline, Week, WeekControls, type Cell, type TimelineRow } from './Views';
import { useSimulation } from './useSimulation';
import { LiveVisitActions, type FlowTarget } from './LiveVisitActions';
import { UnassignedWorkList } from './UnassignedWorkList';
import type { UnassignedWork } from './clinic';
import { useRemoteData } from '@/hooks/useRemoteData';
import type { EpisodeTreatmentPlanRecord } from '@/lib/episode-treatment-plan';
import { AddOpening, PlanEditor } from './PlanEditor';
import '../planner.css';
import './flow.css';

export type FlowData = Context & { planRevisions?: Record<string, string>; snapshot: FlowSnapshot; today: string; warnings: string[]; unassigned?: UnassignedWork };
type Context = {
  canEditScope?: boolean;
  devices?: EpisodeTreatmentPlanRecord['devices'];
  targets?: FlowTarget[];
  slotId?: string;
  onManage?: (id?: string) => void;
  initialVisitId?: string; visits?: PlannerVisit[]; dentalStatus?: DentalStatus };
type View = 'saved' | 'proposal' | 'manual';

export function FlowLoader({ load, ...context }: Context & { load: (signal: AbortSignal) => Promise<FlowData> }) {
  const [revision, retry] = useState(0);
  const [notice, setNotice] = useState('');
  const targets = context.targets;
  useEffect(() => {
    function refresh(event: Event) {
      const detail = (event as CustomEvent<FlowTarget>).detail;
      if (detail && targets?.some(t => t.patientId === detail.patientId)) retry(n => n + 1);
    }
    window.addEventListener('treatment-flow:changed', refresh);
    return () => window.removeEventListener('treatment-flow:changed', refresh);
  }, [targets]);
  const [state, update] = useState<{ load: typeof load; value?: FlowData; loadedAt?: string; error?: string }>();
  useEffect(() => {
    const controller = new AbortController();
    update(undefined);
    load(controller.signal).then(value => {
      if (!controller.signal.aborted) update({ load, value, loadedAt: new Date().toISOString() });
    }).catch(error => {
      if (!controller.signal.aborted) update({ load, error: error instanceof Error ? error.message : 'Sikertelen betöltés.' });
    });
    return () => controller.abort();
  }, [load, revision]);
  const feedback = notice && <p className="tf-confirmed" role="status">{notice}</p>;
  if (!state || state.load !== load) return <>{feedback} <p role="status" className="tf-note">A kezelési terv és a szabad időpontok betöltése…</p></>;
  if (!state.value) return <>{feedback}<div role="alert" className="tf-note">{state.error} <button type="button" className="underline" onClick={() => retry(n => n + 1)}>Újrapróbálás</button></div></>;
  return <>{feedback}<FlowWorkspace key={revision} source={state.value} visits={state.value.visits} initialVisitId={state.value.initialVisitId}
    slotId={state.value.slotId} loadedAt={state.loadedAt} {...context} onChanged={(target, message) => {
      setNotice(message);
      window.dispatchEvent(new CustomEvent('treatment-flow:changed', { detail: target }));
    }} onRefresh={() => { setNotice(''); retry(n => n + 1); }} /></>;
}

export function FlowWorkspace({ source, devices, canEditScope, initialVisitId, dentalStatus, visits, loadedAt, onRefresh, targets, slotId, onManage, onChanged }: Context & {
  onChanged?: (target: FlowTarget, message: string) => void;
  source: FlowData; loadedAt?: string; onRefresh?: () => void;
}) {
  const { snapshot, today, warnings } = source;
  const [view, setView] = useState<View>('saved');
  const [draft, setDraft] = useState(snapshot);
  const saved = view === 'saved';
  const proposing = view === 'proposal';
  const draftLegend = saved ? undefined : proposing ? 'Javaslat' : 'Kézi terv';
  // Keep the entire saved snapshot separate, including visit edits and trial slots.
  const data = saved ? snapshot : draft;
  const [patientId, setPatient] = useState(data.patients[0].id);
  const [individual, setIndividual] = useState(false);
  const [stepId, setStep] = useState(initialVisitId);
  const [weekStart, setWeek] = useState('');
  const [opening, setOpening] = useState<string | undefined>(slotId);
  const [dialog, showDialog] = useState<'plan' | 'opening'>();
  const [weights, setWeights] = useState<Weights>(PROFILES.balanced);
  const [option, setOption] = useState('');
  const [lab, showLab] = useState(false);
  const [filter, setFilter] = useState(false);
  const [message, setMessage] = useState('');
  const patient = data.patients.find(p => p.id === patientId)!;
  const multiple = data.patients.length > 1;
  const scope = individual ? patientId : undefined;
  // Inspecting a slot must not discard the current plan or restart the optimizer.
  const context = useMemo(() => ({ snapshot: data, today, scope: scope ? [scope] : undefined }), [data, today, scope]);
  const query = useMemo(() => ({ ...context, weights }), [context, weights]);
  const rankQuery = useMemo(() => opening ? { ...context, opening } : undefined, [context, opening]);
  const response = useSimulation(proposing ? query : undefined);
  const candidates = useSimulation(saved ? undefined : rankQuery);
  const result = response && 'result' in response ? response.result : undefined;
  const chosen = result?.frontier.find(r => r.key === option) ?? result?.recommended ?? undefined;
  const assigned = chosen?.as ?? data.assignments;
  const steps = data.steps.filter(s => s.patient === patientId);
  const fixed = (id: string) => snapshot.assignments.some(x => x.step === id);
  const manual = (id: string) => !fixed(id) && data.assignments.some(x => x.step === id);
  const dates = new Map(data.appointments.map(a => [a.id, a]));
  const stepsById = new Map(data.steps.map(s => [s.id, s]));
  const byVisit = new Map(assigned.map(x => [x.step, dates.get(x.appointment)]));
  const bySlot = new Map(assigned.map(x => [x.appointment, stepsById.get(x.step)]));
  const forStep = (id: string) => byVisit.get(id);
  const nextBooking = saved ? steps.find(s => (forStep(s.id)?.day ?? '') >= today) : undefined;
  const active = steps.find(s => s.id === stepId) ?? nextBooking ?? steps.find(s => !s.completed && !fixed(s.id)) ?? steps.at(-1);
  const doctorName = (id: string) => data.doctors.find(d => d.id === id)?.name;
  const { slots, free } = useMemo(() => providerCalendar(data, patient.doctor), [data, patient.doctor]);
  const slot = free.find(a => a.id === opening);
  const ranking = candidates && 'ranking' in candidates ? candidates.ranking : [];
  const cell = (id: string): Cell => {
    const a = dates.get(id)!;
    const s = bySlot.get(id);
    const who = data.patients.find(p => p.id === s?.patient);
    const title = s?.name || (a.locked ? 'Foglalt' : id.startsWith('trial-') ? 'Próbaidőpont' : 'Szabad');
    return { ...a, title, detail: multiple ? who?.name : undefined, kind: a.locked ? 'fixed' : s ? 'draft' : 'free',
      description: [dateLabel(a.day, true), a.time, a.minutes + ' perc', title, who?.name].filter(Boolean).join(' · ') };
  };
  const cells = slots.map(a => cell(a.id));
  const openings = free.filter(a => !filter || (active && !active.completed && !fixed(active.id)
    && !active.blocked && (!active.eligibleSlots || active.eligibleSlots.includes(a.id))))
    .map(a => ({ ...cell(a.id), detail: doctorName(a.doctor) }));
  const selected = slot ?? (active && forStep(active.id));
  const weeks = Array.from(new Set(slots.map(a => monday(a.day))));
  const week = weekStart || monday(selected?.day ?? free[0]?.day ?? today);
  const prev = weeks.filter(w => w < week).at(-1);
  const next = weeks.find(w => w > week);
  const rows: TimelineRow[] = (multiple ? data.patients : steps).map(row => {
    const entries = multiple ? data.steps.filter(s => s.patient === row.id) : [data.steps.find(s => s.id === row.id)!];
    const v = visits?.find(visit => visit.id === row.id);
    return {
      id: row.id, label: row.name,
      window: v?.start && v.end ? [dayKey(v.start), dayKey(v.end)] : undefined,
      markers: entries.flatMap(s => {
        const day = s.completedAt ?? forStep(s.id)?.day;
        return day ? [{ day, label: s.name, kind: s.completed ? 'done' as const : fixed(s.id) ? 'fixed' as const : 'draft' as const }] : [];
      }),
    };
  });

  function pick(id: string, step?: string) {
    setPatient(id); setStep(step); setOpening(undefined); setWeek(''); setMessage(''); setFilter(false);
    if (individual && patientId !== id) setOption('');
  }
  function inspect(id: string) {
    const a = dates.get(id)!;
    if (a.locked || data.assignments.some(x => x.appointment === id)) {
      const s = bySlot.get(id);
      if (s) pick(s.patient, s.id);
    } else {
      setOpening(id); setWeek(monday(a.day)); setMessage('');
    }
  }
  function apply(next: FlowSnapshot) {
    setDraft(next); setOption(''); setOpening(undefined); setWeek('');
    showDialog(undefined); setMessage('');
  }
  function switchView(next: View) {
    if (view === next) return;
    setView(next); setOpening(undefined); setWeek(''); setMessage(''); setFilter(false); showLab(false);
  }
  function change(w: Weights) {
    setWeights(w); setOption(''); setWeek('');
  }
  function reset() {
    apply(snapshot); pick(snapshot.patients[0].id, initialVisitId);
    setIndividual(false); change(PROFILES.balanced); switchView('saved');
  }
  function removePin(id: string) {
    // Drop any later manual choices for this case that depend on the released visit.
    const dependents = new Set([id]);
    for (const step of steps) if (step.deps.some(dep => dependents.has(dep))) dependents.add(step.id);
    apply({ ...data, assignments: data.assignments.filter(x => fixed(x.step) || !dependents.has(x.step)) });
  }
  const metrics = chosen?.m;
  const complete = metrics && metrics.total === metrics.complete;
  const trial = draft !== snapshot;
  useUnsavedNavigation({
    dirty: trial,
    message: 'A kézi terv nem mentett módosításai elvesznek. Kilépsz a tervezőből?',
  });
  const invalid = response && 'error' in response;
  const preset = (Object.keys(profiles) as (keyof typeof profiles)[]).find(k => PROFILES[k].every((v, i) => v === weights[i]));
  const focusVisit = visits?.find(v => v.id === active?.id);
  const target = targets?.find(t => t.episodeId === patient.id) ??
    (patient.id === 'patient' && targets?.length === 1 ? targets[0] : undefined);
  const version = target && source.planRevisions?.[target.episodeId];
  const writable = !!(target && version && onChanged);
  const groupPlan = useRemoteData<{plan: EpisodeTreatmentPlanRecord}>(
    !dentalStatus && dialog === 'plan' && writable && target ? '/api/episodes/' + encodeURIComponent(target.episodeId) + '/treatment-plan' : null,
  );
  const targetPlan = groupPlan.data?.plan;
  const options = devices ?? (targetPlan && targetPlan.episodeId === target?.episodeId && targetPlan.patientId === target.patientId
    ? targetPlan.devices : undefined);
  const baseline = snapshot.steps.filter(s => s.patient === patient.id);
  const draftChanged = !saved && (steps.length !== baseline.length || steps.some((s, index) => {
    const original = baseline[index];
    return !original || original.id !== s.id || original.minutes !== s.minutes || original.gap !== s.gap || original.name !== s.name ||
      JSON.stringify(original.scope) !== JSON.stringify(s.scope);
  }));
  function savedUpdate(message: string) {
    showDialog(undefined);
    if (target) onChanged?.(target, message);
  }
  const short = data.steps.filter(s => {
    const a = forStep(s.id);
    return a && !fixed(s.id) && s.minutes > a.minutes;
  });
  const late = steps.filter(s => {
    const end = visits?.find(v => v.id === s.id)?.end;
    const a = forStep(s.id);
    return end && a && !fixed(s.id) && a.day > dayKey(end);
  });
  return <section className="vp-root tf" aria-label="Treatment Flow">
    <div className="tf-head">
      <div className="tf-status" data-saved={saved}>
        {saved ? <span>{writable ? <><Check />Mentett adatok</> : <><Lock />Csak olvasható</>}</span> : <span><FlaskConical />Vázlat</span>}
        <small>{writable ? (saved ? 'Treatment Flow' : 'A javaslat külön foglalható.') : 'Nincs mentés vagy foglalás.'}</small>
      </div>
      <div className="tf-summary" role="status">
        {saved && source.unassigned && !data.steps.length ? 'A rögzített tételekhez még nincs kezelési alkalom rendelve.' : saved ? <>
          {multiple && <span><b>{data.patients.length}</b> beteg</span>}
          <span><b>{data.steps.filter(s => s.completed).length}</b> teljesült</span>
          <span><b>{assigned.length}</b> foglalt</span>
          <span><b>{data.steps.filter(s => !s.completed && !fixed(s.id)).length}</b> időpont nélkül</span>
        </> : !proposing ? 'Kézi vázlat' : !response ? 'Számítás…' : invalid ? 'A terv ellenőrzést igényel' : <>
          {result?.baseline.m.total === 0 ? 'Nincs ütemezendő alkalom' :
            <span><b>{result?.maxCoverage} / {result?.baseline.m.total}</b> teljes terv</span>}
          {metrics && <>{complete && <span><b>{Math.round(metrics.avgSpan)} nap</b> átlagos kezelési idő</span>}
            <span><b>{Math.round(metrics.efficiency)}%</b> kihasználtság</span></>}
        </>}
      </div>
      {!saved && <button type="button" className="tf-btn" onClick={reset}><RotateCcw />Alaphelyzet</button>}
      {saved && loadedAt && <small>Betöltve · <time dateTime={loadedAt}>{dateLabel(loadedAt)} {time(loadedAt)}</time></small>}
      {onRefresh && <button className="tf-link" type="button" onClick={onRefresh}>Újratöltés</button>}
    </div>

    <div className="tf-tools">
      <div className="tf-toggle">
        <button type="button" aria-pressed={saved} onClick={() => switchView('saved')}>Mentett terv</button>
        <button type="button" aria-pressed={proposing} onClick={() => switchView('proposal')}>Javaslat</button>
        <button type="button" aria-pressed={view === 'manual'} onClick={() => switchView('manual')}>Kézi terv</button>
      </div>
      {!saved && multiple && <select aria-label="Szimuláció hatóköre" value={individual ? 'one' : 'all'}
        onChange={e => { setIndividual(e.target.value === 'one'); setOption(''); }}>
        <option value="all">Összes beteg ({data.patients.length})</option><option value="one">Csak ez a beteg</option>
      </select>}
      <span className="tf-grow">{saved ? 'A kezelés rögzített alkalmai és a szabad időpontok' :
        trial ? 'Módosított vázlat' : 'Rögzített foglalások védve'}</span>
      {proposing && <>
        <select aria-label="Optimalizálási cél" value={preset ?? ''} onChange={e => change(PROFILES[e.target.value as keyof typeof profiles])}>
          {!preset && <option value="" disabled>Egyéni súlyok</option>}
          {Object.entries(profiles).map(([v, label]) => <option key={v} value={v}>{label}</option>)}
        </select>
        <button className="tf-btn tf-main" type="button" aria-expanded={lab} onClick={() => showLab(!lab)}>
          <SlidersHorizontal />Tervváltozatok{result ? ' (' + result.frontier.length + ')' : ''}</button>
      </>}
    </div>
    {source.unassigned && <UnassignedWorkList work={source.unassigned} onManage={onManage} />}
    {writable && <LiveVisitActions key={JSON.stringify([target.episodeId, active?.id, selected?.id])}
      hasUnassigned={!!source.unassigned}
      patient={patient} target={target} visit={focusVisit} active={active} slot={selected}
      provider={doctorName(patient.doctor)} onManage={onManage} onChanged={savedUpdate}
      draftChanged={draftChanged} onEdit={() => showDialog('plan')} />}
    {opening && !slot && <p className="tf-note" role="alert">A megadott idősáv nem érhető el ennél a kezelésnél. Válassz másik szabad időpontot.</p>}
    {invalid && <p className="tf-note" role="alert">{response.error}</p>}
    {short.length > 0 && <details className="tf-warning">
      <summary><AlertCircle />{short.length} alkalom hosszabb a kijelölt idősávnál</summary>
      <p>Az ütközésvizsgálat csak az idősáv idejével számol.</p>
      {short.map(s => {
        const a = forStep(s.id)!;
        const name = data.patients.find(p => p.id === s.patient)?.name;
        return <p key={s.id}>{multiple && name + ' · '}{s.name} · {dateLabel(a.day)} {a.time} · {s.minutes} perc a {a.minutes} perces helyen</p>;
      })}
    </details>}
    {result && result.maxCoverage < result.baseline.m.total && <p className="tf-note" role="status">
      {result.maxCoverage ? 'Nem minden kezelés ütemezhető végig.' : 'Nem találtunk teljes ütemezést.'} A rögzített időpontok változatlanok. Próbálj ki további időpontot vagy módosítsd a tervet.
    </p>}
    {!!(warnings.length + late.length) && <details className="tf-warning"><summary><AlertCircle />Ellenőrizendő ({warnings.length + late.length})</summary>
      {warnings.map(w => <p key={w}>{w}</p>)}{late.map(s => <p key={s.id}>{s.name} – A javaslat a tervezett időablakon kívül esik.</p>)}</details>}
    <div className="tf-body" data-lab={lab}>
      <div className="tf-board">
        <Panel title="Kezelési terv" icon={ListTree} className="tf-plan"
          subtitle={patient.type} actions={(writable || !saved) && <button type="button" className="tf-btn" onClick={() => showDialog('plan')}><Pencil />Szerkesztés</button>}>
          <div className="tf-identity">
            {multiple ? <select aria-label="Beteg kiválasztása" value={patientId} onChange={e => pick(e.target.value)}>
              {data.patients.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select> : <strong>{patient.name}</strong>}
            <span>{doctorName(patient.doctor)}</span>
            <Scope patientName={patient.name} visit={focusVisit} status={dentalStatus} />
          </div>
          <div className="tf-progress"><div><i style={{ width: steps.filter(s => s.completed).length / Math.max(steps.length, 1) * 100 + '%' }} /></div>
            {steps.filter(s => s.completed).length} / {steps.length} teljesült</div>
          <div className="tf-scroll">
            {!steps.length && <p className="tf-note">{source.unassigned ? 'Az alkalomhoz nem rendelt tételek a fenti listában láthatók.' :
              saved ? 'A kezeléshez még nincs rögzített alkalom.' : 'A terv még üres. A szerkesztőben felvehetsz próbaalkalmakat.'}</p>}
            {steps.map((s, i) => {
              const a = forStep(s.id);
              const labels = s.scope?.prosthesisIds?.map(id => options?.find(p => p.id === id)?.label).filter(Boolean);
              const scopeLabel = [s.scope?.teeth.length ? 'Foghely ' + s.scope.teeth.join(', ') : '', ...(labels || [])].filter(Boolean).join(' · ');
              const day = s.completedAt ?? a?.day;
              const kind = s.completed ? 'done' : fixed(s.id) ? 'fixed' : a ? 'draft' : 'planned';
              return <div key={s.id} className="tf-procedure" data-current={active === s} data-kind={kind}>
                <button type="button" aria-pressed={active === s} onClick={() => pick(patient.id, s.id)}>
                  <span>{s.completed ? <Check /> : i + 1}</span>
                  <span><strong>{s.name}</strong><small>{s.minutes ? s.minutes + ' perc' : 'Nincs időtartam'}{i > 0 && ' · ' + s.gap + ' nap szünet'}</small>
                    {scopeLabel && <small>{scopeLabel}</small>}
                    {a && s.minutes > a.minutes && <small className="tf-short">Csak {a.minutes} perces hely</small>}</span>
                  <span>{day ? dateLabel(day) : '–'}<small>{a?.time}</small></span>
                  <b>{fixed(s.id) && <Lock />}{s.completed ? 'Teljesült' : fixed(s.id) ? 'Foglalt' : manual(s.id) ? 'Kézi' : a ? 'Javaslat' : 'Tervezett'}</b>
                </button>
                {manual(s.id) && <button type="button" className="tf-square" aria-label="Kézi időpont feloldása" onClick={() => removePin(s.id)}><X /></button>}
              </div>;
            })}
          </div>
        </Panel>
        <Panel title="Heti naptár" icon={CalendarDays} className="tf-calendar" subtitle={doctorName(patient.doctor)}>
          <WeekControls week={week} prev={!!prev} next={!!next} onMove={n => setWeek((n > 0 ? next : prev) || week)}>
            <button type="button" className="tf-link" onClick={() => setWeek(monday(today))}>Ma</button>
          </WeekControls>
          <Week week={week} cells={cells} selected={selected?.id} onSelect={inspect} />
          <div className="tf-legend"><span data-kind="free">Szabad</span><span data-kind="fixed">Foglalt</span>
            {draftLegend && <span data-kind="draft">{draftLegend}</span>}</div>
        </Panel>
        {!saved && slot ? <Panel title="Időpont hozzárendelése" icon={CalendarDays} className="tf-open"
          subtitle={dateLabel(slot.day, true) + ' · ' + slot.time + ' · ' + slot.minutes + ' perc'}
          actions={<button autoFocus type="button" className="tf-btn" onClick={() => setOpening(undefined)}>Vissza</button>}>
          <div className="tf-scroll tf-rank">
            <p className="tf-note">A kézi választás rögzíti ezt az időpontot a vázlatban.{proposing && ' A többi javaslat újraszámolódik.'}</p>
            {message && <p role="alert" className="tf-note">{message}</p>}
            {!candidates ? <p role="status" className="tf-note">Lehetőségek keresése…</p> :
              'error' in candidates ? <p className="tf-note" role="alert">{candidates.error}</p> : !ranking.length ?
              <p className="tf-note">Nincs hozzárendelhető következő alkalom. Ellenőrizd az előfeltételeket, a szünetet és a foglalásokat.</p> :
              ranking.map(({ p, s, score, estimate }) => <button type="button" key={s.id} onClick={() => {
                const assignments = [...data.assignments, { step: s.id, appointment: slot.id }];
                if (!createSimulationEngine(data, today).validate(assignments)) {
                  setMessage('Az időpont már nem illeszthető be.'); return;
                }
                apply({ ...data, assignments }); pick(p.id, s.id);
              }}>
                <b>{score}<small>pont</small></b><span><strong>{p.name} · {s.name}</strong>
                  {s.minutes > slot.minutes && <small className="tf-short">A tervezett vizit {s.minutes - slot.minutes} perccel hosszabb az idősávnál.</small>}
                  <small>{estimate.finish ? 'Befejezés ' + dateLabel(estimate.finish) : 'További időpont szükséges'}</small></span>
                <span>Próba</span><ChevronRight />
              </button>)}
          </div>
        </Panel> : <Openings cells={openings} selected={selected?.id} onSelect={inspect}
          subtitle={openings.length + (saved ? ' hely · válassz időpontot a naptárhoz' : ' lehetőség · válassz időpontot a rangsorhoz')}
          controls={!saved && <button type="button" className="tf-btn" onClick={() => showDialog('opening')}><Plus />Próbaidőpont</button>}
          footer={<label className="tf-foot"><input type="checkbox" checked={filter} onChange={e => setFilter(e.target.checked)} />
            Csak a kijelölt alkalomhoz talált helyek</label>} />}
        <Timeline today={today} rows={rows} draftLegend={draftLegend} active={multiple ? patientId : active?.id ?? ''}
          onSelect={id => multiple ? pick(id) : pick(patient.id, id)} />
      </div>
      {lab && <Alternatives result={result} chosen={chosen} weights={weights} change={change}
        select={key => { setOption(key); setWeek(''); }} onClose={() => showLab(false)} />}
    </div>
    {dialog === 'plan' && <PlanEditor canEditScope={canEditScope} devices={options} data={data} patient={patient} onApply={apply} onClose={() => showDialog(undefined)}
      preview={!saved} persist={writable ? { patientId: target.patientId, episodeId: target.episodeId, revision: version,
        baseline: snapshot, onSaved: () => savedUpdate('A kezelési tervet mentettük. ' + patient.name) } : undefined} />}
    {dialog === 'opening' && <AddOpening data={data} patient={patient} today={today} onApply={apply} onClose={() => showDialog(undefined)} />}
  </section>;
}
