import { PROFILES } from '@/lib/treatment-flow/engine';
import type { FlowResult, Schedule, Weights } from '@/lib/treatment-flow/types';
import { SlidersHorizontal, X } from 'lucide-react';

export const profiles = {
  balanced: 'Kiegyensúlyozott', compact: 'Rövid kezelés', access: 'Korai kezdés', priority: 'Prioritás', efficiency: 'Székidő',
};
const labels = ['Kezelés hossza', 'Várakozás', 'Súlyozott várakozás', 'Székidő kihasználása'];
const format = (n: number) => Number(n.toFixed(1)).toLocaleString('hu-HU');

export function Alternatives({ weights, change, result, chosen, select, onClose }: {
  weights: Weights; change: (w: Weights) => void; result?: FlowResult; chosen?: Schedule;
  select: (key: string) => void; onClose: () => void;
}) {
  const frontier = result?.frontier ?? [];
  const axis = (v: number, values: number[]) => {
    const min = Math.min(...values), max = Math.max(...values);
    return min === max ? 50 : 8 + 84 * (v - min) / (max - min);
  };
  return <aside className="tf-lab" aria-label="Optimalizálási szempontok">
    <div className="tf-panel-title"><span className="tf-icon"><SlidersHorizontal /></span><div><h3>Tervváltozatok</h3>
      <small>Azonos számú teljes kezeléssel</small></div>
      <button type="button" className="tf-square" aria-label="Tervváltozatok bezárása" onClick={onClose}><X /></button>
    </div>
    <div className="tf-scroll">
      <div className="tf-weights">{weights.map((w, i) => <label key={i}>
        <span>{labels[i]}<strong>{w}</strong></span>
        <input type="range" min={0} max={100} value={w} aria-label={labels[i]} onChange={event => {
          const values = [...weights] as Weights;
          values[i] = +event.target.value;
          if (!values.some(Boolean)) values[i] = 1;
          change(values);
        }} />
      </label>)}
      <button type="button" className="tf-link" onClick={() => change(PROFILES.balanced)}>Alapértékek visszaállítása</button></div>
      <p className="tf-note">A nagyobb súly fontosabb szempontot jelöl. A keresés korlátozott, további megoldások is létezhetnek.</p>
      {frontier.length > 1 && <div className="tf-chart">
        <span>Kezelés hossza (nap)</span>
        <div>{frontier.map((p, i) => <button type="button" key={p.key}
          style={{ left: axis(p.m.avgWait, frontier.map(x => x.m.avgWait)) + '%',
            bottom: axis(p.m.avgSpan, frontier.map(x => x.m.avgSpan)) + '%' }}
          aria-label={'Pont ' + (i + 1)} aria-pressed={p.key === chosen?.key} onClick={() => select(p.key)}>{i + 1}</button>)}</div>
        <span>Várakozás (nap)</span>
      </div>}
      {result && result.maxCoverage < result.baseline.m.total &&
        <p className="tf-note">A hiányos tervek az átlagokban a vizsgált időszak végénél egy nappal hosszabb értéket kapnak.</p>}
      <div className="tf-options">
        {frontier.map((p, i) => <button type="button" key={p.key} aria-pressed={p.key === chosen?.key}
          onClick={() => select(p.key)}><strong>{i + 1}. változat {result?.recommended?.key === p.key && ' · Ajánlott'}</strong>
          <span>{format(p.m.avgSpan)} nap kezelés · {format(p.m.avgWait)} nap várakozás</span>
          <span>{format(p.m.efficiency)}% kihasználtság</span>
        </button>)}
      </div>
    </div>
  </aside>;
}
