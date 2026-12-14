import type { PoolClient } from 'pg';
import { LOWER_ROW, UPPER_ROW, BASE_LABELS, readConditions, surfacesOf } from '@/components/patient-form/odontogram/tooth-conditions';
import { describeSurfaces } from '@/components/patient-form/odontogram/tooth-surfaces';
import { type ClinicalLayers, type StateEvidence, emptyLayers, replayStates } from '@/lib/prosthesis-lifecycle/model';
import { loadClinicalStates } from '@/lib/prosthesis-lifecycle/states';
import { positionLabel } from '@/lib/prosthesis-components';
import type { ToothStatus } from '@/lib/tooth-data';
import type { ToothEvent } from './model';

const teeth = [...UPPER_ROW, ...LOWER_ROW];
type Snapshot = {
  id: string; day: string; kind: string; fogak: ClinicalLayers['teeth']; note?: string;
  sourceTooth?: number; recordedAt?: string;
};

function finding(layers: ClinicalLayers, n: number) {
  const value = layers.teeth[n] as ToothStatus | undefined;
  const implant = layers.implants[n] as { present?: boolean; description?: string } | undefined;
  const roles = new Set<string>();
  for (const p of Object.values(layers.prostheses)) {
    const item = p as { tooth: number; role: string } | null;
    if (item?.tooth === n && item.role) roles.add(item.role);
  }
  if (value == null && implant == null && !roles.size) return undefined;
  const c = readConditions(value);
  for (const role of c.components ?? []) roles.add(role);
  const surface = describeSurfaces(n, surfacesOf(c));
  const explicitSound = typeof value === 'object' && value?.base === 'sound'
    && !c.caries && !c.periapical && !c.mobility && !surface && !c.description && !roles.size;
  const parts = [
    (c.base !== 'sound' || explicitSound) && BASE_LABELS[c.base], c.caries && 'Szuvas', surface,
    c.periapical && 'Gyökércsúcsi elváltozás', c.mobility && 'Mobilitás ' + c.mobility,
    c.description, implant?.present === true && 'Implantátum',
    implant?.present === false && 'Nincs implantátum', implant?.description,
    ...Array.from(roles).sort().map(role => positionLabel(role)),
  ];
  return Array.from(new Set(parts.filter(Boolean))).join(' · ') || 'Nincs külön jelölés';
}

// A full examination may confirm an unchanged finding. A partial update to a
// different tooth must never create such a confirmation for this one.
export function stateEvents(states: StateEvidence[], legacy: Snapshot[]): ToothEvent[] {
  const out: ToothEvent[] = [];
  const { milestones, conflicts } = replayStates(states);
  const imported = new Set(states.map(s => (s as StateEvidence & { legacy_snapshot_id?: string }).legacy_snapshot_id));
  let prev = emptyLayers();
  for (const { state, layers } of milestones) {
    for (const n of teeth) {
      const after = finding(layers, n);
      const before = finding(prev, n);
      const changed = before !== after;
      const patch = state.layers;
      const explicit = n in patch.teeth || n in patch.implants || Object.entries(patch.prostheses).some(
        ([key, p]) => ((p ?? prev.prostheses[key]) as { tooth?: number } | null)?.tooth === n);
      if (!changed && !(state.mode === 'assessment' ? after : explicit)) continue;
      const conflict = conflicts.some(item => item.stateId === state.id && (item.layer === 'prostheses'
        ? ((layers.prostheses[item.position] ?? prev.prostheses[item.position]) as { tooth?: number })?.tooth === n
        : item.position === String(n)));
      out.push({
        id: state.id + '-' + n, teeth: [n], kind: 'status', day: state.occurred_on,
        at: state.occurred_at?.replace(' ', 'T').replace(/([+-]\d{2})$/, '$1:00'), recordedAt: state.recorded_at,
        title: state.supersedes_id ? 'Javított státusz' : changed && (before || state.mode === 'change')
          ? 'Státuszváltozás' : changed ? 'Vizsgálati státusz' : 'Változatlan státusz',
        before: changed ? before : undefined, after: after ?? 'Nincs dokumentált jelölés',
        detail: conflict ? 'Az előző érték eltér a kartontól. Felülvizsgálat szükséges.' : undefined,
        source: state.source, note: state.note,
      });
    }
    prev = layers;
  }

  // Old snapshots contain natural teeth only. Never compare a legacy record
  // with the clinical layers or present an imported snapshot a second time.
  prev = emptyLayers();
  for (const row of legacy) {
    const layers = { ...emptyLayers(), teeth: row.fogak ?? {} };
    if (!imported.has(row.id)) for (const n of teeth) {
      const after = finding(layers, n);
      const before = finding(prev, n);
      if (!before && !after && row.sourceTooth !== n) continue;
      if (before === after && row.sourceTooth && n !== row.sourceTooth) continue;
      out.push({
        id: row.id + '-' + n, teeth: [n], day: row.day, recordedAt: row.recordedAt, kind: 'status',
        title: row.kind === 'baseline' ? 'Kiindulási státusz' : before === after ? 'Változatlan státusz'
          : before ? 'Státuszváltozás' : 'Rögzített státusz',
        before: before !== after ? before : undefined, after: after ?? 'Nincs dokumentált jelölés',
        note: !row.sourceTooth || row.sourceTooth === n ? row.note : undefined, source: 'Korábbi fogászati karton',
      });
    }
    prev = layers;
  }
  return out;
}

export async function loadToothStates(db: Pick<PoolClient, 'query'>, patientId: string) {
  const states = await loadClinicalStates(db, patientId);
  const snapshots = await db.query<Snapshot>(`
    SELECT s.id,s.kind,s.effective_date::text AS day,s.created_at::text AS "recordedAt",s.note,s.fogak,
           t.tooth_number AS "sourceTooth"
    FROM dental_status_snapshots s
    LEFT JOIN tooth_treatments t ON t.id=s.source_tooth_treatment_id AND t.patient_id=s.patient_id
    WHERE s.patient_id=$1 ORDER BY s.effective_date,s.created_at,s.id`, [patientId]);
  return stateEvents(states, snapshots.rows);
}
