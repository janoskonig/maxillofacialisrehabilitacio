import { describe, expect, it, vi } from 'vitest';
import { loadToothEvents } from '@/lib/tooth-history/events';

const device = { id: 'bridge', label: 'Kishíd', positions: [{ tooth: 11 }, { tooth: 11 }, { tooth: 12 }] };
const second = { id: 'second', label: 'Korona', positions: [{ tooth: 44 }] };
const event = {
  day: '2026-03-19', recorded: new Date('2026-04-04T14:37:00Z'), at: null,
  source: 'Vizitlap', note: '', device: device.id,
};
const link = { prosthesisId: device.id, phase: 'construction', activity: 'Vázpróba', outcome: 'partial', result: 'Ismételni kell' };

async function history(events: object[], devices: object[] = [device, second], legacy: object[] = []) {
  const query = vi.fn().mockImplementation(async (sql: string, args: unknown[]) => {
    expect(args[0]).toBe('patient');
    expect(sql).toContain('patient_id=$1');
    if (sql.includes('FROM prostheses p')) return { rows: devices };
    if (sql.includes('FROM prosthesis_active_events e')) return { rows: events };
    if (sql.includes('FROM prosthesis_care_encounters c')) return { rows: legacy };
    throw new Error('Váratlan lekérdezés');
  });
  const result = await loadToothEvents({ query }, 'patient');
  expect(query).toHaveBeenCalledTimes(3);
  return result;
}

describe('Fogpozícióhoz kapcsolódó klinikai események', () => {
  it('a verzió saját fogpozícióit használja, a terv és a jóváhagyás sem elvégzett kezelés', async () => {
    const plan = {
      ...event, treatments: [{ tooth: '22', label: 'Korona' }, { tooth: '21', label: 'Tömés' }, { tooth: '19', label: 'Hibás' }],
      devices: [{ ...device, positions: [{ tooth: 22 }] }],
    };
    const rows = await history([
      { ...plan, id: 'draft', kind: 'plan_draft', version: 1, approved: false },
      { ...plan, id: 'approved', kind: 'plan_approved', version: 2, approved: true },
    ]);
    expect(rows).toHaveLength(4);
    expect(rows.every(r => r.kind === 'plan' && !r.at)).toBe(true);
    expect(rows.filter(r => r.teeth.includes(21)).map(r => r.detail)).toEqual(['Tömés', 'Tömés']);
    expect(rows.find(r => r.title.includes('Jóváhagyott') && r.teeth.includes(22))?.detail).toContain('Kishíd');
    expect(rows.find(r => r.title.includes('Tervtervezet'))).toBeTruthy();
    expect(rows.some(r => r.teeth.includes(11))).toBe(false);
  });

  it('a közös viziten elkülöníti a két fogpótlás eredményeit és a rögzítés időpontját', async () => {
    const rows = await history([{ ...event, id: 'visit', kind: 'visit', at: new Date('2026-03-18T23:30:00Z'),
      links: [link, { ...link, prosthesisId: second.id, activity: 'Igazítás', outcome: 'completed', result: 'Megoldódott' }] }]);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ teeth: [11,12], kind: 'visit', day: '2026-03-19',
      at: '2026-03-18T23:30:00.000Z', recordedAt: '2026-04-04T14:37:00.000Z' });
    expect(rows[0].detail).toContain('Részben teljesült');
    expect(rows[0].detail).not.toContain('Megoldódott');
    expect(rows[1].teeth).toEqual([44]);
    expect(rows[1].detail).not.toContain('Vázpróba');
  });

  it('a fogazati változás forrását akkor is jelzi, ha csak a változásból ismert a pozíció', async () => {
    const rows = await history([
      { ...event, id: 'origin', kind: 'visit', links: [link] },
      { ...event, id: 'state', kind: 'status', origin: 'origin', changed: ['11', '26', '18a', '29'] },
      { ...event, id: 'state2', kind: 'status', origin: 'origin', changed: ['26', '36'] },
    ]);
    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({ teeth: [26,36], kind: 'visit' });
    expect(rows[1].detail).not.toContain('Kishíd');
    expect(rows.flatMap(r => r.teeth)).toEqual([11,12,26,36]);
  });

  it('a fogpótlás eseményeit egyértelmű helyhez köti és az átadást csak egyszer jeleníti meg', async () => {
    const rows = await history([
      { ...event, id: 'start', kind: 'registered', positions: [{ tooth: 14 }] },
      { ...event, id: 'end', kind: 'delivered' },
      { ...event, id: 'repair', kind: 'repair_completed', result: 'Elkészült' },
      { ...event, id: 'unknown', kind: 'accepted', device: 'unmapped' },
    ], [{ ...device, delivery: event.day }, { id: 'unmapped', positions: [], jaw: 'felso', label: '11-es' }]);
    expect(rows).toHaveLength(3);
    expect(rows.every(r => r.kind === 'device')).toBe(true);
    expect(rows[0].teeth).toEqual([14]);
    expect(rows[2].detail).toContain('Elkészült');
    expect(rows[2].teeth).toEqual([11,12]);
  });

  it('a régi gondozási eseményt és utánkövetést nap pontossággal jeleníti meg', async () => {
    const rows = await history([], [{ ...device, delivery: '2026-02-02', followup: '2026-05-01', status: 'comfortable' }], [
      { id: 'old', day: event.day, recorded: event.recorded, phase: 'aftercare', activities: [],
        links: [{ prosthesisId: device.id, problems: ['occlusion'], interventions: ['occlusal_adjustment'], result: 'improved' }] },
    ]);
    expect(rows).toHaveLength(3);
    expect(rows.every(r => !r.at && r.teeth.join() === '11,12')).toBe(true);
    expect(rows.find(r => r.kind === 'visit')?.detail).toContain('Okklúziós korrekció · Javult');
    expect(rows.some(r => r.day === '2026-05-01' && r.detail?.includes('panaszmentes'))).toBe(true);
  });
});
