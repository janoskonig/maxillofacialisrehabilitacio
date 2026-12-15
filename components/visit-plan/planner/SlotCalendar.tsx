import { CalendarDays, Check, ChevronLeft, ChevronRight, List, Plus } from 'lucide-react';
import { useState } from 'react';
import { addDays, dateLabel, dateRange, dayKey, monday, outsideWindow, shorterThanPlanned, slotHours, slotLength, time, type PlannerSlot, type PlannerVisit } from './model';

interface Props {
  visit: PlannerVisit;
  slots: PlannerSlot[];
  selected: PlannerSlot;
  onSelect: (slot: PlannerSlot) => void;
  onLoadMore?: () => void;
  loadingMore?: boolean;
  moreError?: string;
}

function minuteOfDay(iso: string) {
  const [hours, minutes] = time(iso).split(':').map(Number);
  return hours * 60 + minutes;
}

export function SlotCalendar({ visit, slots, selected, onSelect, onLoadMore, loadingMore, moreError }: Props) {
  const [list, setList] = useState(false);
  const [period, setPeriod] = useState('all');
  const matches = (slot: PlannerSlot, value: string) =>
    value === 'all' || (minuteOfDay(slot.startTime) < 720) === (value === 'am');
  const visible = slots.filter(s => matches(s, period));
  const weeks = Array.from(new Set(visible.map(s => monday(dayKey(s.startTime)))));
  const selectedDay = dayKey(selected.startTime);
  const week = monday(selectedDay);
  const weekIndex = weeks.indexOf(week);
  const inWeek = visible.filter(s => monday(dayKey(s.startTime)) === week);
  const weekend = inWeek.some(s => dayKey(s.startTime) >= addDays(week, 5));
  const days = Array.from({ length: weekend ? 7 : 5 }, (_, i) => addDays(week, i));
  const start = Math.floor(Math.min(480, ...inWeek.map(s => minuteOfDay(s.startTime))) / 60);
  const end = Math.ceil(Math.max(960, ...inWeek.map(s => minuteOfDay(s.startTime) + slotLength(s, visit))) / 60);
  const hours = end - start;
  // Simultaneous offers (e.g. several clinicians), very short blocks and overnight
  // shifts must all remain selectable. A list is more useful than stacked labels.
  const dense = hours > 11 || inWeek.some((s, i) => {
    const next = inWeek[i + 1];
    return slotLength(s, visit) < 30 || (next && Date.parse(s.startTime) + slotLength(s, visit) * 60000 > Date.parse(next.startTime));
  });
  const agenda = list || dense;
  const byDay = (day: string) => inWeek.filter(s => dayKey(s.startTime) === day);
  const changeWeek = (delta: number) => {
    const first = visible.find(s => monday(dayKey(s.startTime)) === weeks[weekIndex + delta]);
    if (first) onSelect(first);
  };
  const slotButton = (slot: PlannerSlot, asList: boolean) => {
    const active = selected.id === slot.id;
    const label = slotHours(slot, visit);
    const late = outsideWindow(slot, visit);
    const provider = slot.dentistName || slot.dentistEmail;
    const short = shorterThanPlanned(slot, visit);
    const description = [dateLabel(slot.startTime, true), label, provider, short && 'Rövidebb a tervezettnél', late && 'Tervezett időszakon kívül'].filter(Boolean).join(' · ');
    return <button type="button" className="vp-slot" data-outside={late} data-short={short} aria-pressed={active} key={slot.id}
      style={asList ? undefined : {
        top: `calc(${(minuteOfDay(slot.startTime) - start * 60) / (hours * 60) * 100}% + 2px)`,
        height: `calc(${slotLength(slot, visit) / (hours * 60) * 100}% - 4px)`,
      }}
      aria-label={description} title={description} onClick={() => onSelect(slot)}>
      <span>{asList ? label : time(slot.startTime)}{asList && short && ` · ${slot.durationMinutes} perc`}</span>
      {asList && <small>{provider}</small>}
      {active ? <Check size={15} strokeWidth={2.6} /> : <Plus size={14} />}
    </button>;
  };
  return <>
    <div className="vp-controls">
      <div className="vp-period">
        <button type="button" className="vp-icon" aria-label="Előző hét szabad időpontokkal" disabled={weekIndex <= 0} onClick={() => changeWeek(-1)}><ChevronLeft /></button>
        <strong>{dateRange(week, days[days.length - 1], true)}</strong>
        <button type="button" className="vp-icon" aria-label="Következő hét szabad időpontokkal" disabled={weekIndex >= weeks.length - 1} onClick={() => changeWeek(1)}><ChevronRight /></button>
      </div>
      <div className="vp-filters">
        <select aria-label="Napszak" value={period} onChange={(e) => {
          const value = e.target.value;
          const options = slots.filter(s => matches(s, value));
          if (!options.length) return;
          setPeriod(value);
          if (!matches(selected, value)) onSelect(options.find(s => monday(dayKey(s.startTime)) === week) ?? options[0]);
        }}>
          <option value="all">Egész nap</option>
          <option value="am" disabled={!slots.some(s => matches(s, 'am'))}>Délelőtt</option>
          <option value="pm" disabled={!slots.some(s => matches(s, 'pm'))}>Délután</option>
        </select>
        {!dense && <div className="vp-switch">
          <button type="button" className="vp-icon" aria-label="Heti naptár" aria-pressed={!list} onClick={() => setList(false)}><CalendarDays /></button>
          <button type="button" className="vp-icon" aria-label="Időpontok listája" aria-pressed={list} onClick={() => setList(true)}><List /></button>
        </div>}
      </div>
    </div>
    {!agenda && <div className="vp-week" style={{ gridTemplateColumns: `54px repeat(${days.length}, minmax(0, 1fr))` }}>
      <div className="vp-axis">
        {Array.from({ length: hours + 1 }, (_, hour) => <span key={hour} style={{ top: (hour / hours * 100) + '%' }}>{String(start + hour).padStart(2, '0')}:00</span>)}
      </div>
      {days.map((day, i) => <div key={day} data-picked={day === selectedDay} className="vp-column">
        <div className="vp-day"><span>{['Hétfő', 'Kedd', 'Szerda', 'Csütörtök', 'Péntek', 'Szombat', 'Vasárnap'][i]}</span><b>{Number(day.slice(-2))}</b></div>
        <div className="vp-grid" style={{ backgroundSize: '100% ' + (100 / hours) + '%' }}>
          {byDay(day).map(s => slotButton(s, false))}
        </div>
      </div>)}
    </div>}
    <div className={agenda ? 'vp-agenda' : 'vp-agenda vp-narrow'}>
      {days.filter(day => byDay(day).length > 0).map(day => <div key={day}>
        <strong>{dateLabel(day, true)}</strong>
        {byDay(day).map(s => slotButton(s, true))}
      </div>)}
    </div>
    <div className="vp-legend">
      <span><i />Szabad</span>
      <span><i />Kiválasztva</span>
      {inWeek.some(s => outsideWindow(s, visit)) && <span><i />Időablakon kívül</span>}
      {inWeek.some(s => shorterThanPlanned(s, visit)) && <span className="vp-short-key"><i />Rövidebb a tervezettnél</span>}
      <span className="vp-total" aria-live="polite">
        {inWeek.length} időpont{slots.length >= 50 && ` · ${slots.length} betöltve`}
      </span>
      {onLoadMore && <button type="button" className="vp-secondary" onClick={onLoadMore} disabled={loadingMore} aria-busy={loadingMore}>
        {loadingMore ? 'Betöltés…' : moreError ? 'Újrapróbálás' : 'További időpontok'}
      </button>}
    </div>
    {moreError && <p className="vp-notice" role="alert">{moreError}</p>}
  </>;
}
