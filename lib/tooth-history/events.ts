import type { PoolClient } from 'pg';
import { CONSTRUCTION_ACTIVITIES, FOLLOWUP_STATUSES, INTERVENTIONS, PROBLEMS, RESULTS, type CareLink } from '@/lib/aftercare/model';
import type { ToothEvent } from './model';

const deviceTitles: Record<string, string> = {
  registered: 'Fogpótlás nyilvántartásba vétele', mapping_reviewed: 'Fogpótlás adatainak pontosítása',
  goal_set: 'Pótlási cél rögzítése', lab_completed: 'Fogpótlás elkészült a laborban',
  accepted: 'Fogpótlás klinikai elfogadása', delivered: 'Fogpótlás átadása',
  in_use: 'Fogpótlás használatban', retired: 'Fogpótlás használatának vége',
  repair_opened: 'Fogpótlás javításának kezdete', repair_completed: 'Fogpótlás javításának lezárása',
  remake_decided: 'Döntés a fogpótlás újrakészítéséről',
};
const phaseLabels = { construction: 'Készítés', repair: 'Javítás', aftercare: 'Gondozás' };
const outcomes = { completed: 'Teljesült', partial: 'Részben teljesült', unsuccessful: 'Sikertelen próba' };

type Positions = { tooth: number }[];
type Device = {
  id: string; label: string; positions: Positions; delivery: string | null;
  followup: string | null; status: keyof typeof FOLLOWUP_STATUSES; recorded: Date | null;
};
type Clinical = {
  id: string; kind: string; day: string; at: Date | null; recorded: Date; source: string; note: string;
  device: string; positions: Positions | null; reason: string | null; result: string | null;
  links: { prosthesisId: string; phase: keyof typeof phaseLabels; activity: string; outcome: keyof typeof outcomes; result: string }[] | null;
  version: number | null; approved: boolean; treatments: { tooth: string; label: string }[] | null;
  devices: { label: string; positions: Positions }[] | null;
  origin: string | null; changed: string[];
};
type Encounter = {
  id: string; day: string; recorded: Date; phase: 'construction' | 'aftercare';
  activities: (keyof typeof CONSTRUCTION_ACTIVITIES)[]; note: string; links: CareLink[];
};

function fdi(values: unknown[]): number[] {
  return Array.from(new Set(values.filter(n => /^[1-4][1-8]$/.test(String(n))).map(Number))).sort((a,b) => a-b);
}
const teethOf = (positions?: Positions | null) => fdi((positions ?? []).map(p => p.tooth));
const detail = (...parts: (string | null | undefined)[]) => parts.filter(Boolean).join(' · ');
const iso = (date: Date) => new Date(date).toISOString();

/** Clinical event dates are independent of when the user entered the record.
 * Only active versions count. A device association does not establish a tooth treatment. */
export async function loadToothEvents(db: Pick<PoolClient, 'query'>, patientId: string): Promise<ToothEvent[]> {
  const [devices, events, legacy] = await Promise.all([
    db.query<Device>(`SELECT p.id, p.label, p.positions,
      CASE WHEN a.appointment_status='completed' THEN p.delivery_date::text END AS delivery,
      f.assessed_on::text AS followup, f.status, f.recorded_at AS recorded
      FROM prostheses p LEFT JOIN prosthesis_followups f ON f.prosthesis_id=p.id
      LEFT JOIN appointments a ON a.id=p.delivery_appointment_id AND a.patient_id=p.patient_id
      WHERE p.patient_id=$1`, [patientId]),
    // Read only the fields needed for position matching and display. A stored
    // plan also contains full baseline charts, narratives and financing data.
    db.query<Clinical>(`SELECT e.id, e.kind, e.occurred_on::text AS day,
      CASE WHEN e.time_precision='exact' THEN e.occurred_at END AS at,
      e.recorded_at AS recorded, e.source, e.note, e.prosthesis_id AS device,
      e.payload#>'{command,positions}' AS positions, e.payload#>>'{command,reason}' AS reason,
      e.payload#>>'{command,result}' AS result, e.payload#>'{command,links}' AS links,
      v.version, v.approved,
      (SELECT jsonb_agg(jsonb_build_object('tooth', t->>'toothNumber',
        'label', COALESCE(tc.label_hu, t->>'treatmentCode')))
       FROM jsonb_array_elements(v.content->'treatments') t
       LEFT JOIN tooth_treatment_catalog tc ON tc.code=t->>'treatmentCode') AS treatments,
      (SELECT jsonb_agg(jsonb_build_object('label', d->>'label', 'positions', d->'positions'))
       FROM jsonb_array_elements(v.content->'devices') d) AS devices,
      e.payload#>>'{command,sourceEventId}' AS origin,
      ARRAY(SELECT jsonb_object_keys(s.layers->'teeth')
        UNION SELECT jsonb_object_keys(s.layers->'implants')
        UNION SELECT COALESCE(p.value->>'tooth', s.expected_before->'prostheses'->p.key->>'tooth')
          FROM jsonb_each(s.layers->'prostheses') p) AS changed
      FROM prosthesis_active_events e
      LEFT JOIN prosthesis_plan_versions v ON v.event_id=e.id AND v.patient_id=e.patient_id
      LEFT JOIN clinical_dental_states s ON s.event_id=e.id AND s.patient_id=e.patient_id AND s.mode='change'
      WHERE e.patient_id=$1 AND (e.kind=ANY($2::text[]) OR (e.kind='status' AND s.id IS NOT NULL))`,
      [patientId, [...Object.keys(deviceTitles), 'plan_draft', 'plan_approved', 'visit']]),
    // Legacy timestamps can be synthetic for retrospectively entered appointments.
    db.query<Encounter>(`SELECT c.id, c.occurred_on::text AS day, c.updated_at AS recorded,
      c.phase, c.links, c.construction_activities AS activities, c.note
      FROM prosthesis_care_encounters c
      JOIN appointments a ON a.id=c.appointment_id AND a.patient_id=c.patient_id
      WHERE c.patient_id=$1 AND a.appointment_status IN ('completed','unsuccessful')`, [patientId]),
  ]);

  const result: ToothEvent[] = [];
  const byId = new Map(devices.rows.map(d => [d.id, d]));
  const delivered = new Set(events.rows.filter(e => e.kind === 'delivered').map(e => e.device));
  const sources = new Map<string, number[]>();
  for (const e of events.rows) {
    if (e.kind === 'status' && e.origin) sources.set(e.origin, fdi([...(sources.get(e.origin) ?? []), ...e.changed]));
  }

  for (const e of events.rows) {
    if (e.kind === 'status') continue; // Status history is replayed separately.
    const base = { day: e.day, at: e.at ? iso(e.at) : undefined, recordedAt: iso(e.recorded),
      source: e.source, note: e.note || undefined };
    const id = 'clinical:' + e.id;
    if (e.version != null) {
      // Use the frozen version, never today's device mapping or the projected
      // target chart (which also includes untouched teeth).
      const title = (e.approved ? 'Jóváhagyott kezelési terv' : 'Tervtervezet') + ' · ' + e.version + '. változat';
      const entries = new Map<number, Set<string>>();
      const add = (n: number, label: string) => {
        if (!entries.has(n)) entries.set(n, new Set());
        entries.get(n)!.add(label);
      };
      for (const t of e.treatments ?? []) for (const n of fdi([t.tooth])) add(n, t.label);
      for (const d of e.devices ?? []) for (const n of teethOf(d.positions)) add(n, 'Fogpótlás · ' + d.label);
      entries.forEach((labels, n) => result.push({ ...base, id: id + ':' + n, teeth: [n], kind: 'plan',
        title, detail: Array.from(labels).join(' · ') }));
      continue;
    }
    const covered = new Set<number>();
    if (e.kind === 'visit') {
      // A shared visit can have different outcomes for different appliances.
      (e.links ?? []).forEach((link, index) => {
        const d = byId.get(link.prosthesisId);
        const teeth = teethOf(d?.positions);
        if (!teeth.length) return;
        teeth.forEach(n => covered.add(n));
        result.push({ ...base, id: id + ':' + index, kind: 'visit', teeth,
          title: 'Fogpótlási vizit · ' + phaseLabels[link.phase],
          detail: detail(d?.label, link.activity, outcomes[link.outcome], link.result) });
      });
    } else if (deviceTitles[e.kind]) {
      const d = byId.get(e.device);
      const teeth = teethOf(e.positions ?? d?.positions);
      teeth.forEach(n => covered.add(n));
      if (teeth.length) result.push({ ...base, id, kind: 'device', teeth, title: deviceTitles[e.kind],
        detail: detail(d?.label, e.reason, e.result) });
    }
    const linked = sources.get(e.id)?.filter(n => !covered.has(n));
    if (linked?.length) result.push({ ...base, id: id + ':source', kind: e.kind === 'visit' ? 'visit' : 'device',
      teeth: linked, title: e.kind === 'visit' ? 'Klinikai vizit' : deviceTitles[e.kind],
      detail: 'A dokumentált állapotváltozás forrása' });
  }

  for (const d of devices.rows) {
    const teeth = teethOf(d.positions);
    if (!teeth.length) continue;
    if (d.delivery && !delivered.has(d.id)) result.push({ id: 'delivery:' + d.id, kind: 'device', teeth,
      day: d.delivery, title: deviceTitles.delivered, detail: d.label, source: 'Korábbi átadási adat' });
    if (d.followup) result.push({ id: 'followup:' + d.id, kind: 'device', teeth, day: d.followup,
      title: 'Fogpótlás utánkövetése', detail: detail(d.label, FOLLOWUP_STATUSES[d.status]),
      recordedAt: d.recorded ? iso(d.recorded) : undefined });
  }
  for (const visit of legacy.rows) {
    for (const link of visit.links) {
      const d = byId.get(link.prosthesisId);
      const teeth = teethOf(d?.positions);
      if (!teeth.length) continue;
      result.push({ id: 'care:' + visit.id + ':' + link.prosthesisId, kind: 'visit', teeth, day: visit.day,
        recordedAt: iso(visit.recorded), source: 'Korábbi vizitdokumentáció', note: visit.note || undefined,
        title: 'Fogpótlási vizit · ' + phaseLabels[visit.phase],
        detail: detail(d?.label, ...visit.activities.map(a => CONSTRUCTION_ACTIVITIES[a]),
          ...link.problems.map(p => PROBLEMS[p]), ...link.interventions.map(i => INTERVENTIONS[i]),
          link.result && RESULTS[link.result]) });
    }
  }
  return result;
}
