import { createContext, useContext, useState, type ReactNode } from 'react';
import { CalendarRange, GanttChart, ChevronLeft, ChevronRight, Maximize2, Minimize2, type LucideIcon } from 'lucide-react';
import { addDays, dateLabel, dateRange, daysBetween, monday } from '../model';

const RestoreBoard = createContext<() => void>(() => {});

export function Panel({ title, icon: Icon, children, actions, subtitle, className = '' }: {
  title: string; icon: LucideIcon; children: ReactNode; actions?: ReactNode; subtitle?: ReactNode; className?: string;
}) {
  const [large, expand] = useState(false);
  return <section className={'tf-panel ' + className} data-large={large} aria-label={title}
    onKeyDown={e => { if (large && e.key === 'Escape') { e.stopPropagation(); expand(false); } }}>
    <div className="tf-panel-title">
      <span className="tf-icon"><Icon /></span>
      <div><h3>{title}</h3>{subtitle && <small>{subtitle}</small>}</div>
      {actions}
      <button type="button" className="tf-square" aria-label={(large ? 'Kicsinyítés – ' : 'Nagyítás – ') + title}
        aria-expanded={large} onClick={() => expand(!large)}>{large ? <Minimize2 /> : <Maximize2 />}</button>
    </div>
    <RestoreBoard.Provider value={() => expand(false)}>{children}</RestoreBoard.Provider>
  </section>;
}

export type Mark = 'draft' | 'fixed' | 'done' | 'free' | 'planned';
export type TimelineRow = {
  id: string; label: string; markers: { day: string; kind: Mark; label: string }[];
  window?: [string, string]; endLabel?: string;
};

export function Timeline({ rows, active, onSelect, today, draftLegend }: {
  rows: TimelineRow[]; active: string; onSelect: (id: string) => void; today: string; draftLegend?: string;
}) {
  const range = rows.flatMap(row => [...row.markers.map(m => m.day), ...(row.window ?? [])]).sort();
  const start = monday(range[0] ?? today);
  const end = range.at(-1) ?? today;
  const length = Math.max(14, daysBetween(start, end) + 2);
  const pos = (day: string) => daysBetween(start, day) / length * 100;
  const now = pos(today);
  return <Panel title="Kezelési idővonal" icon={GanttChart} className="tf-time"
    subtitle={range.length > 0 ? dateRange(range[0], end, true) : 'Még nincs dátum'}>
    <div className="tf-scroll">
      <div className="tf-timeline">
        <div className="tf-lane tf-scale"><span>{rows.length} sor</span><div>
          {[0, 1, 2, 3, 4].map(t => <span key={t} style={{ left: t * 20 + '%' }}>{dateLabel(addDays(start, Math.round(t * length / 5)))}</span>)}
        </div><span>Dátum</span></div>
        {rows.map((row, i) => {
          const marks = [...row.markers].sort((a, b) => a.day.localeCompare(b.day));
          const last = marks.at(-1);
          const title = [row.label, ...marks.map(m => m.label + ' · ' + dateLabel(m.day))].join(' · ');
          return <button key={row.id} type="button" className="tf-lane" data-current={active === row.id}
            aria-label={'Idővonal, ' + (i + 1) + '. sor · ' + row.label} title={title} onClick={() => onSelect(row.id)}>
            <span>{row.label}</span>
            <div>
              {now >= 0 && now <= 100 && <i className="tf-today" style={{ left: now + '%' }} />}
              {row.window && <i className="tf-range" style={{ left: pos(row.window[0]) + '%', width: Math.max(1, pos(row.window[1]) - pos(row.window[0])) + '%' }} />}
              {marks.length > 1 && <i className="tf-range tf-span" style={{ left: pos(marks[0].day) + '%', width: pos(last!.day) - pos(marks[0].day) + '%' }} />}
              {marks.map((m, j) => <i className="tf-mark" data-kind={m.kind} key={j} style={{ left: pos(m.day) + '%' }} title={m.label + ' · ' + dateLabel(m.day, true)} />)}
            </div>
            <span>{row.endLabel ?? (last ? dateLabel(last.day) : '–')}</span>
          </button>;
        })}
      </div>
    </div>
    <div className="tf-legend"><span data-kind="done">Teljesült</span><span data-kind="fixed">Foglalt</span>
      {draftLegend && <span data-kind="draft">{draftLegend}</span>}<span data-kind="planned">Tervezett</span></div>
  </Panel>;
}

export type Cell = {
  id: string; day: string; time: string; minutes: number; kind: Mark; title: string; detail?: string;
  description: string;
};

export function Week({ cells, week, selected, onSelect, list = false }: {
  cells: Cell[]; week: string; selected?: string; onSelect: (id: string) => void; list?: boolean;
}) {
  const restore = useContext(RestoreBoard);
  const within = cells.filter(s => s.day >= week && s.day < addDays(week, 7));
  const weekend = within.some(s => s.day >= addDays(week, 5));
  const days = Array.from({ length: weekend ? 7 : 5 }, (_, i) => addDays(week, i));
  return <div className="tf-scroll">
    <div className="tf-week" data-list={list} style={{ gridTemplateColumns: 'repeat(' + days.length + ', minmax(0, 1fr))' }}>
      {days.map((day, i) => {
        const slots = within.filter(s => s.day === day);
        return <div className="tf-day" data-empty={!slots.length} key={day}>
          <div><span>{['Hétfő', 'Kedd', 'Szerda', 'Csütörtök', 'Péntek', 'Szombat', 'Vasárnap'][i]}</span><b>{Number(day.slice(-2))}</b></div>
          {!slots.length && <span>–</span>}
          {slots.map(s => <button key={s.id} type="button" className="tf-cell" data-kind={s.kind}
            aria-pressed={s.id === selected} aria-label={s.description} title={s.description}
            onClick={() => { restore(); onSelect(s.id); }}>
            <strong>{s.time}</strong><span>{s.minutes} perc</span>
            <b>{s.title}</b>{s.detail && <small>{s.detail}</small>}
          </button>)}
        </div>;
      })}
    </div>
    {!within.length && <p className="tf-note">Erre a hétre nincs időpont.</p>}
  </div>;
}

export function WeekControls({ week, onMove, prev, next, children }: {
  week: string; onMove: (delta: number) => void; prev: boolean; next: boolean; children?: ReactNode;
}) {
  return <div className="tf-week-tools">
    <button className="tf-square" type="button" aria-label="Előző hét szabad időpontokkal" disabled={!prev} onClick={() => onMove(-1)}><ChevronLeft /></button>
    <strong>{dateRange(week, addDays(week, 6), true)}</strong>
    <button className="tf-square" type="button" aria-label="Következő hét szabad időpontokkal" disabled={!next} onClick={() => onMove(1)}><ChevronRight /></button>
    {children}
  </div>;
}

export function Openings({ cells, selected, onSelect, subtitle, controls, footer }: {
  cells: Cell[]; selected?: string; onSelect: (id: string) => void; subtitle: string; controls?: ReactNode; footer?: ReactNode;
}) {
  return <Panel title="Szabad időpontok" icon={CalendarRange} className="tf-open" subtitle={subtitle} actions={controls}>
    <div className="tf-scroll">
      {cells.length ? <div className="tf-table">
        <div><span>Nap</span><span>Kezdés</span><span>Időtartam</span><span>Orvos</span></div>
        {cells.map(s => <button type="button" key={s.id} data-current={s.id === selected} onClick={() => onSelect(s.id)}
          aria-label={'Szabad hely, ' + dateLabel(s.day) + ' ' + s.time + ', ' + s.minutes + ' perc'} title={s.description}>
          <span>{dateLabel(s.day)}</span><strong>{s.time}</strong><span><b>{s.minutes} perc</b></span><span>{s.detail || '–'}</span>
        </button>)}
      </div> : <p className="tf-note">Nincs megjeleníthető szabad időpont.</p>}
    </div>
    {footer}
  </Panel>;
}
