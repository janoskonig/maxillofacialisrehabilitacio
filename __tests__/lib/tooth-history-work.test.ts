import { describe, expect, it, vi } from 'vitest';
import { loadToothWork } from '@/lib/tooth-history/work';

const created = new Date('2026-03-31T22:30:00Z');
const treatment = { id: 't', tooth: 11, labelHu: 'Tömés', notes: '  Disztális felszín  ',
  status: 'pending', created, completed: null };
const phase = { id: 'p', teeth: ['11'], tooth: null, labelHu: 'Próba', status: 'scheduled',
  created, completed: null, appointment: 'a', start: new Date('2026-12-10T23:15:00Z'),
  previous: null, precision: null, recorded: null, occurredAt: null, occurredOn: null, approval: null, outcome: null };

async function load(treatments: object[], phases: object[]) {
  const query = vi.fn().mockResolvedValueOnce({ rows: treatments }).mockResolvedValueOnce({ rows: phases });
  const events = await loadToothWork({ query }, 'patient');
  return { events, query };
}

describe('loadToothWork', () => {
  it('scopes every source to the requested patient and avoids general visit notes or identifiers', async () => {
    const { query, events } = await load([], [{ ...phase, completion_notes: 'sensitive', dentist_email: 'sensitive' }]);
    expect(query).toHaveBeenCalledTimes(2);
    expect(query).toHaveBeenNthCalledWith(1, expect.stringContaining('WHERE t.patient_id = $1'), ['patient']);
    expect(query).toHaveBeenNthCalledWith(2, expect.stringContaining('WHERE e.patient_id = $1'), ['patient']);
    const sql = query.mock.calls[1][0];
    for (const alias of ['a', 'r', 't']) expect(sql).toContain(alias + '.patient_id = e.patient_id');
    expect(sql).toContain('parent.episode_id = e.id');
    expect(sql).toContain('v.episode_id = e.id');
    expect(sql).not.toMatch(/dentist_email|step_code|\.jaw|created_by|attempt_failed_by/);
    expect(JSON.stringify(events)).not.toContain('sensitive');
  });

  it('keeps the recorded plan and the actual treatment separate across Budapest dates', async () => {
    const { events } = await load([{ ...treatment, status: 'completed', completed: '2026-04-04T22:30:00Z' }], []);
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({ kind: 'plan', day: '2026-04-01', recordedAt: created.toISOString(), teeth: [11] });
    expect(events[0].at).toBeUndefined();
    expect(events[1]).toMatchObject({
      kind: 'treatment', day: '2026-04-05', detail: 'Tömés', note: 'Disztális felszín', teeth: [11],
    });
  });

  it('never promotes a plan, an undated completion or a booked phase to an actual treatment', async () => {
    const { events } = await load([
      { ...treatment, completed: created },
      { ...treatment, id: 'u', status: 'completed' },
    ], [phase]);
    expect(events.filter(e => e.kind === 'treatment')).toHaveLength(0);
    expect(events[0].note).toBe('Disztális felszín');
    expect(events.find(e => e.kind === 'visit')).toMatchObject({
      title: 'Foglalt időpont', day: '2026-12-11', at: '2026-12-10T23:15:00.000Z',
    });
  });

  it('accepts only exact adult FDI numbers, including a direct treatment link, and ignores jaw-only phases', async () => {
    const { events } = await load([{ ...treatment, tooth: 19 }], [
      { ...phase, id: 'invalid', teeth: ['18a', '12-13', ' 12', '019', '39', '41.0', '55', '0'], jaw: 'felso' },
      { ...phase, id: 'jaw', teeth: [], jaw: 'also' },
      { ...phase, id: 'linked', teeth: [], tooth: 48, appointment: null },
      { ...phase, teeth: ['28', '11', '11'], tooth: 28, appointment: null },
    ]);
    expect(events.map(e => e.teeth)).toEqual([[48], [11, 28]]);
  });

  it('deduplicates a shared visit per tooth and avoids leaking labels between unrelated phases', async () => {
    const { events } = await load([], [phase, { ...phase, id: 'p2', labelHu: 'Csiszolás', teeth: ['11', '21'] },
      { ...phase, appointment: 'old', outcome: 'cancelled_by_doctor', start: created }]);
    expect(events.filter(e => e.kind === 'plan')).toHaveLength(2);
    expect(events.filter(e => e.kind === 'visit').map(e => [e.teeth, e.detail])).toEqual([
      [[11], 'Próba · Csiszolás'], [[21], 'Csiszolás'], [[11], 'Próba'],
    ]);
    expect(new Set(events.map(e => e.id)).size).toBe(events.length);
  });

  it('keeps a historical day without presenting midnight or the recording time as clinical time', async () => {
    const { events } = await load([], [
      { ...phase, precision: 'day', outcome: 'completed', occurredOn: '2026-11-26', recorded: created },
      { ...phase, appointment: 'exact', precision: 'exact', outcome: 'completed',
        occurredOn: '2026-11-27', occurredAt: '2026-11-27T09:00:00+01:00' },
    ]);
    const visits = events.filter(e => e.kind === 'visit');
    expect(visits[0]).toMatchObject({ day: '2026-11-26', recordedAt: created.toISOString() });
    expect(visits[0].at).toBeUndefined();
    expect(visits[1].at).toBe('2026-11-27T08:00:00.000Z');
  });

  it('shows a real move in Budapest time and retains a later outcome', async () => {
    const previous = '2026-08-16T08:30:00+00:00';
    const { events } = await load([], [{ ...phase, previous }, { ...phase, appointment: 'done', previous,
      outcome: 'completed', id: 'another', status: 'completed', completed: created }]);
    const visits = events.filter(e => e.kind === 'visit');
    expect(visits.map(e => e.title)).toEqual(['Áthelyezett időpont', 'Megtörtént vizit']);
    expect(visits.every(e => e.detail?.includes('10:30'))).toBe(true);
    expect(events.some(e => e.title === 'Lezárt munkafázis')).toBe(true);
    expect(events.some(e => e.kind === 'treatment')).toBe(false);
  });

  it('keeps per-tooth outcome notes and failure reason while hiding shared or inherited notes', async () => {
    const done = { ...phase, outcome: 'completed', direct: true, notes: '  Elkészült  ' };
    const { events } = await load([], [
      done,
      { ...done, appointment: 'failed', outcome: 'unsuccessful', attempt: 2, reason: 'Pontatlan lenyomat', notes: 'Új próba' },
      { ...done, appointment: 'shared', teeth: ['11', '12'], notes: 'hidden' },
      { ...done, appointment: 'inherited', direct: false, notes: 'hidden' },
    ]);
    const visits = events.filter(e => e.kind === 'visit');
    expect(visits[0].note).toBe('Elkészült');
    expect(visits[1]).toMatchObject({ note: 'Pontatlan lenyomat\nÚj próba', detail: 'Próba · 2. próba' });
    expect(JSON.stringify(events)).not.toContain('hidden');
  });

  it.each([
    [null, 'pending', 'Jóváhagyásra váró időpont'],
    [null, 'rejected', 'Elutasított időpont'],
    ['cancelled_by_doctor', 'approved', 'Az orvos által lemondott időpont'],
    ['cancelled_by_patient', null, 'A beteg által lemondott időpont'],
    ['unsuccessful', null, 'Sikertelen próba'],
    ['no_show', null, 'A beteg nem jelent meg'],
  ])('distinguishes %s / %s from a completed visit', async (outcome, approval, title) => {
    const { events } = await load([], [{ ...phase, outcome, approval }]);
    expect(events.find(e => e.kind === 'visit')?.title).toBe(title);
  });
});
