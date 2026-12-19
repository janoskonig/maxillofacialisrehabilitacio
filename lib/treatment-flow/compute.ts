import { createSimulationEngine } from './engine';
import type { FlowResult, FlowSnapshot, RankedOpening, Weights } from './types';

export type Query = {
  snapshot: FlowSnapshot;
  today: string;
  scope?: string[];
} & ({ weights: Weights } | { opening: string });
export type Response = { result: FlowResult } | { ranking: RankedOpening[] } | { error: string };

export function compute(query: Query): Response {
  try {
    const { snapshot, today, scope } = query;
    const engine = createSimulationEngine(snapshot, today);
    if ('weights' in query) return { result: engine.optimize(scope, query.weights) };
    const slot = snapshot.appointments.find(a => a.id === query.opening);
    return { ranking: slot ? engine.rankOpening(slot).filter(({ p }) => !scope || scope.includes(p.id)) : [] };
  } catch {
    return { error: 'A tervben ütközés vagy hiányos adat van. Ellenőrizd a rögzített időpontokat és az alkalmak sorrendjét.' };
  }
}
