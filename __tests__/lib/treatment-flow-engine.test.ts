import { describe, expect, it } from 'vitest';
import { createEngine, createSimulationEngine, PROFILES, validateSnapshot, weightedLoss } from '@/lib/treatment-flow/engine';
import type { FlowAppointment, FlowSnapshot, FlowStep } from '@/lib/treatment-flow/types';

const today = '2027-01-01';
const slot = (id: string, day: string, values: Partial<FlowAppointment> = {}): FlowAppointment => ({
  id, day, time: '09:00', minutes: 30, doctor: 'D', patient: null, locked: false, ...values,
});
const visit = (id: string, values: Partial<FlowStep> = {}): FlowStep => ({
  id, name: id, patient: 'P', minutes: 30, completed: false, gap: 0, deps: [], ...values,
});
function snapshot(steps: FlowStep[], appointments: FlowAppointment[]): FlowSnapshot {
  return {
    doctors: [{ id: 'D', name: 'Doctor' }, { id: 'E', name: 'Other' }],
    patients: [
      { id: 'P', name: 'First', type: 'Test', doctor: 'D', priority: 1 },
      { id: 'Q', name: 'Second', type: 'Test', doctor: 'D', priority: 3 },
    ],
    assignments: [], steps, appointments,
  };
}
function example() {
  return snapshot([
    visit('first'),
    visit('second', { deps: ['first'], gap: 7, minutes: 45 }),
    visit('last', { deps: ['second'], gap: 7, minutes: 60 }),
  ], [
    slot('early', today), slot('late', '2027-01-13'),
    slot('try', '2027-01-20', { minutes: 45 }),
    slot('deliver', '2027-01-27', { minutes: 60 }),
  ]);
}

describe('Treatment Flow scheduling', () => {
  it('lets a simulated long visit occupy one slot while preserving conflicts, dependencies and score bounds', () => {
    const data = snapshot([
      visit('first', { minutes: 90 }), visit('next', { minutes: 60, gap: 7, deps: ['first'] }),
      visit('peer', { patient: 'Q', minutes: 90 }),
    ], [slot('early', today), slot('overlap', today, { time: '09:15' }),
      slot('adjacent', today, { time: '09:30' }), slot('later', '2027-01-08')]);
    const engine = createSimulationEngine(data, today);
    const pinned = [{ step: 'first', appointment: 'early' }];
    expect(createEngine(data, { today }).validate(pinned)).toBe(false);
    expect(engine.validate(pinned)).toBe(true);
    expect(engine.validate([...pinned, { step: 'next', appointment: 'adjacent' }])).toBe(false);
    expect(engine.validate([...pinned, { step: 'peer', appointment: 'overlap' }])).toBe(false);
    expect(engine.validate([...pinned, { step: 'peer', appointment: 'adjacent' }])).toBe(true);
    const ranking = engine.rankOpening(data.appointments[0]);
    expect(ranking.map(row => row.s.id)).toEqual(['peer', 'first']);
    expect(ranking.every(row => row.score <= 100)).toBe(true);
    const result = createSimulationEngine({ ...data, assignments: pinned }, today).optimize();
    expect(result.recommended?.m).toMatchObject({ complete: 2, efficiency: 100 });
    expect(result.recommended?.as).toContainEqual(pinned[0]);
    expect(data.steps[0].minutes).toBe(90);
    expect(data.appointments[0].minutes).toBe(30);
  });

  it('switches between earlier access and shorter complete treatment without mutating the snapshot', () => {
    const data = example();
    const engine = createEngine(data, { today, moveUnlocked: false });
    const compact = engine.optimize(['P'], PROFILES.compact);
    const early = engine.optimize(['P'], PROFILES.access);
    expect(compact.maxCoverage).toBe(1);
    expect(compact.frontier).toHaveLength(2);
    expect(compact.frontier.every(s => engine.validate(s.as))).toBe(true);
    expect(compact.recommended?.m).toMatchObject({ avgSpan: 14, avgWait: 12, efficiency: 100 });
    expect(early.recommended?.m).toMatchObject({ avgSpan: 26, avgWait: 0, efficiency: 100 });
    expect(weightedLoss(early.recommended!.m, PROFILES.access))
      .toBeLessThan(weightedLoss(compact.recommended!.m, PROFILES.access));
    expect(compact.baseline.as).toEqual([]);
    expect(data).toEqual(example());
  });

  it('uses the full eligible slot list for each visit and never proposes a partial new course', () => {
    const data = example();
    data.steps[0].eligibleSlots = ['early'];
    const forced = createEngine(data, { today }).optimize();
    expect(forced.recommended?.as).toContainEqual({ step: 'first', appointment: 'early' });
    data.steps[2].eligibleSlots = [];
    data.steps[2].minutes = 0;
    const blocked = createEngine(data, { today });
    expect(blocked.optimize()).toMatchObject({ recommended: null, maxCoverage: 0, frontier: [] });
    expect(blocked.rankOpening(data.appointments[0])[0].estimate.finish).toBeNull();
  });

  it('preserves a future booking and enforces the minimum gap on both sides when filling a hole', () => {
    const data = example();
    data.assignments = [{ step: 'second', appointment: 'try' }];
    Object.assign(data.appointments[2], { locked: true, patient: 'P' });
    data.appointments.push(slot('tooLate', '2027-01-14'), slot('tooEarly', '2027-01-26', { minutes: 60 }));
    const engine = createEngine(data, { today });
    expect(engine.validate(data.assignments)).toBe(true);
    expect(engine.validate([])).toBe(false);
    expect(engine.validate([...data.assignments, { step: 'first', appointment: 'tooLate' }])).toBe(false);
    expect(engine.validate([...data.assignments, { step: 'last', appointment: 'tooEarly' }])).toBe(false);
    expect(engine.optimize(['P'], PROFILES.compact).recommended?.as).toEqual([
      { step: 'first', appointment: 'late' },
      { step: 'last', appointment: 'deliver' },
      { step: 'second', appointment: 'try' },
    ]);
  });

  it('respects the host choice about moving unlocked bookings', () => {
    const data = example();
    data.assignments = [{ step: 'first', appointment: 'early' }];
    const fixed = createEngine(data, { today, moveUnlocked: false });
    expect(fixed.optimize(['P'], PROFILES.compact).recommended?.m.avgSpan).toBe(26);
    expect(fixed.validate([])).toBe(false);
    const movable = createEngine(data, { today, moveUnlocked: true });
    expect(movable.optimize(['P'], PROFILES.compact).recommended?.m.avgSpan).toBe(14);
  });

  it.each([
    ['2026-12-30', '2027-01-06'],
    [undefined, '2027-01-08'],
  ])('anchors completed prerequisites without appointments to %s or today', (completedAt, expected) => {
    const data = snapshot([
      visit('child', { deps: ['completed'], gap: 7 }),
      visit('completed', { completed: true, completedAt, minutes: 0 }),
    ], ['2027-01-05', '2027-01-06', '2027-01-08'].map(day => slot(day, day)));
    const engine = createEngine(data, { today });
    expect(engine.optimize().recommended?.as).toEqual([{ step: 'child', appointment: expected }]);
    expect(engine.rankOpening(data.appointments[0])).toEqual([]);
  });

  it('treats separate visits as indivisible even if their minutes fit a single slot', () => {
    const data = snapshot([visit('a'), visit('b', { deps: ['a'] })], [
      slot('full', today, { minutes: 60 }), slot('overlap', today, { time: '09:30' }),
    ]);
    const engine = createEngine(data, { today });
    expect(engine.validate([{ step: 'a', appointment: 'full' }, { step: 'b', appointment: 'full' }])).toBe(false);
    expect(engine.optimize().maxCoverage).toBe(0);
    data.appointments.push(slot('adjacent', today, { time: '10:00' }));
    expect(createEngine(data, { today }).optimize().maxCoverage).toBe(1);
  });

  it('prevents assigning overlapping slots to different patients of the same provider', () => {
    const data = snapshot([visit('p'), visit('q', { patient: 'Q' })], [
      slot('a', today), slot('b', today, { time: '09:15' }),
    ]);
    const engine = createEngine(data, { today });
    expect(engine.validate([{ step: 'p', appointment: 'a' }, { step: 'q', appointment: 'b' }])).toBe(false);
    const result = engine.optimize();
    expect(result.maxCoverage).toBe(1);
    expect(result.recommended?.as[0].step).toBe('q');
    expect(engine.optimize(['P']).recommended?.as[0].step).toBe('p');
    data.patients[1].doctor = 'E';
    data.appointments[1].doctor = 'E';
    expect(createEngine(data, { today }).optimize().maxCoverage).toBe(2);
  });

  it.each([{ locked: true }, { patient: 'Q' }, { patient: 'P', doctor: 'E' }])(
    'blocks overlaps with a reserved slot without an assignment %o', reservation => {
      const data = snapshot([visit('p')], [
        slot('opening', today), slot('held', today, { time: '09:15', ...reservation }),
      ]);
      const engine = createEngine(data, { today });
      expect(engine.optimize().maxCoverage).toBe(0);
      expect(engine.rankOpening(data.appointments[0])).toEqual([]);
    },
  );

  it('ranks eligible patients by priority, forecasting the remaining appointments without committing', () => {
    const data = example();
    data.steps.push(visit('q', { patient: 'Q' }));
    const engine = createEngine(data, { today });
    const ranking = engine.rankOpening(data.appointments[0]);
    expect(ranking.map(item => item.p.id)).toEqual(['Q', 'P']);
    expect(ranking[1].estimate).toEqual({ finish: '2027-01-27', span: 26 });
    expect(ranking[0].score).toBeGreaterThan(ranking[1].score);
    expect(engine.optimize().baseline.as).toEqual([]);
    expect(engine.rankOpening({ ...data.appointments[0], id: 'unknown' })).toEqual([]);
  });

  it('rejects invalid snapshots, ignores expired or incompatible slots and copies input', () => {
    const data = example();
    const copy = validateSnapshot(data, today);
    copy.steps[0].deps = ['last'];
    expect(() => validateSnapshot(copy, today)).toThrow(/cyclic/i);
    expect(data.steps[0].deps).toEqual([]);
    data.appointments[0].day = '2027-02-31';
    expect(() => validateSnapshot(data, today)).toThrow(/appointment/i);
    const other = snapshot([visit('p')], [
      slot('past', '2026-12-31'), slot('other', today, { doctor: 'E' }), slot('short', today, { minutes: 25 }),
    ]);
    expect(createEngine(other, { today }).optimize().maxCoverage).toBe(0);
  });

  it('finds a complete eight-visit chain over eighty openings with a bounded frontier', () => {
    const data = snapshot(
      Array.from({ length: 8 }, (_, i) => visit(String(i), { gap: 7, deps: i ? [String(i - 1)] : [] })),
      Array.from({ length: 80 }, (_, i) => slot(String(i), new Date(Date.UTC(2027, 0, i + 1)).toISOString().slice(0, 10))),
    );
    const engine = createEngine(data, { today });
    const result = engine.optimize();
    expect(result.recommended?.as).toHaveLength(8);
    expect(result.recommended?.m.avgSpan).toBe(49);
    expect(result.frontier).toHaveLength(1);
  });
});
