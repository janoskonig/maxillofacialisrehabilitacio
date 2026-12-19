import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadFlowSnapshot } from '@/components/visit-plan/planner/flow/snapshot';
import { validateSnapshot } from '@/lib/treatment-flow/engine';
import { addDays, type PlannerSlot, type PlannerVisit } from '@/components/visit-plan/planner/model';

function visit(id: string, patch: Partial<PlannerVisit> = {}): PlannerVisit {
  return {
    id, title: id, status: 'open', gap: 7, minutes: 45, start: null, end: null,
    phase: { id: 'phase-' + id, label: id, pool: 'work' }, actual: null, teeth: [], jaws: [], ...patch,
  };
}
function slot(id: string, startTime: string, patch: Partial<PlannerSlot> = {}): PlannerSlot {
  return { id, startTime, dentistUserId: 'doctor', slotPurpose: 'work', durationMinutes: 45, ...patch };
}
const patient = { patientName: 'Minta Anna', treatment: 'Kezelés' };
const signal = new AbortController().signal;

describe('Planner treatment flow snapshot', () => {
  beforeEach(() => vi.setSystemTime(new Date('2027-01-03T23:15:00Z')));
  afterEach(() => vi.useRealTimers());

  it('keeps saved bookings visible when a free-slot request fails', async () => {
    const visits = [visit('saved', { status: 'booked', appointmentId: 'fixed', actual: '2027-01-08T08:30:00Z' }), visit('open')];
    const { snapshot, warnings } = await loadFlowSnapshot({
      ...patient, visits, loadSlots: async () => { throw new Error('unavailable'); },
    }, signal);
    expect(snapshot.assignments).toEqual([{ step: 'saved', appointment: 'fixed' }]);
    expect(snapshot.steps[1]).toMatchObject({ blocked: true, eligibleSlots: [] });
    expect(warnings.join(' ')).toContain('nem tölthetők be');
    expect(warnings.join(' ')).not.toContain('nincs megfelelő szabad hely');
  });

  it('uses Budapest clinic days, drops skipped visits and preserves gaps and a later fixed booking', async () => {
    const visits = [
      visit('first', { status: 'done', actual: '2026-12-31T23:10:00Z' }),
      visit('skip', { status: 'skipped', gap: 21 }),
      visit('second', { start: '2027-01-09', end: '2027-01-10' }),
      visit('third', { status: 'booked', appointmentId: 'kept', actual: '2027-01-18T08:30:00Z', actualEnd: '2027-01-18T09:00:00Z' }),
    ];
    const loadSlots = vi.fn(async () => [
      slot('early', '2027-01-08T14:00:00Z'),
      slot('valid', '2027-01-08T23:30:00Z', { slotPurpose: 'flexible' }),
      slot('after-advisory-end', '2027-01-11T09:00:00Z', { durationMinutes: null }),
      slot('too-close', '2027-01-12T10:00:00Z'),
      slot('short', '2027-01-09T12:00:00Z', { durationMinutes: 30 }),
      slot('other-pool', '2027-01-09T12:00:00Z', { slotPurpose: 'control' }),
      slot('other-doctor', '2027-01-09T11:00:00Z', { dentistUserId: 'other' }),
    ]);
    const { today, snapshot, warnings } = await loadFlowSnapshot({ ...patient, visits, providerId: 'doctor', loadSlots }, signal);
    expect(today).toBe('2027-01-04');
    expect(loadSlots).toHaveBeenCalledOnce();
    expect(loadSlots).toHaveBeenCalledWith(visits[2], signal, { from: '2027-01-09', includeShorter: true, readOnly: true });
    expect(snapshot.steps).toMatchObject([
      { id: 'first', completed: true, completedAt: '2027-01-01' },
      { id: 'second', deps: ['first'], gap: 7, minutes: 45, eligibleSlots: ['valid', 'short', 'after-advisory-end'] },
      { id: 'third', deps: ['second'], minutes: 30 },
    ]);
    expect(snapshot.appointments).toMatchObject([
      { id: 'kept', locked: true, day: '2027-01-18', time: '09:30', minutes: 30 },
      { id: 'valid', locked: false, day: '2027-01-09', time: '00:30' },
      { id: 'short', locked: false, minutes: 30 },
      { id: 'after-advisory-end', locked: false, minutes: 30, durationInferred: true },
    ]);
    expect(snapshot.assignments).toEqual([{ step: 'third', appointment: 'kept' }]);
    expect(warnings.join(' ')).toContain('30 perccel');
  });

  it('chooses a single unassigned doctor by visit coverage and deduplicates common slots', async () => {
    const shared = slot('common', '2027-01-16T08:00:00Z', { dentistName: 'Dr. Példa' });
    const loadSlots = async (v: PlannerVisit) => v.id === 'a'
      ? [shared, ...[1, 2, 3].map(n => slot('x' + n, '2027-01-10T10:00:00Z', { dentistUserId: 'other' }))]
      : [shared, slot('later', '2027-01-24T11:00:00Z')];
    const { snapshot, warnings } = await loadFlowSnapshot({ ...patient, visits: [visit('a'), visit('b')], loadSlots }, signal);
    expect(snapshot.patients[0].doctor).toBe('doctor');
    expect(snapshot.appointments.map(a => a.id)).toEqual(['common', 'later']);
    expect(warnings.join(' ')).toContain('Dr. Példa');
  });

  it('distinguishes an inferred shared duration from changing slot data within one patient', async () => {
    const visits = [visit('a', { minutes: 30 }), visit('b', { minutes: 60 })];
    const shared = slot('common', '2027-01-16T08:00:00Z', { durationMinutes: null });
    const { snapshot, warnings } = await loadFlowSnapshot({ ...patient, visits, loadSlots: async () => [shared] }, signal);
    expect(snapshot.appointments).toMatchObject([{ id: 'common', minutes: 30, durationInferred: true }]);
    expect(warnings.filter(w => w.includes('30 perccel'))).toHaveLength(1);
    expect(snapshot.steps.map(s => s.minutes)).toEqual([30, 60]);
    expect(snapshot.steps.map(s => s.eligibleSlots)).toEqual([['common'], ['common']]);
    const loadSlots = async (v: PlannerVisit) => [{ ...shared, durationMinutes: v.minutes }];
    await expect(loadFlowSnapshot({ ...patient, visits, loadSlots }, signal)).rejects.toThrow(/időpont adatai/);
  });

  it('uses the calendar interval for overlap even when planning a longer or shorter visit', async () => {
    const visits = [
      visit('first', { minutes: 90 }),
      visit('fixed', { status: 'booked', gap: 0, actual: '2027-01-11T09:00:00Z', minutes: 40 }),
      visit('last', { gap: 0, minutes: 10 }),
    ];
    const loadSlots = async (v: PlannerVisit) => v.id === 'first' ? [
      slot('touches-fixed', '2027-01-11T08:30:00Z', { durationMinutes: null }),
      slot('too-long', '2027-01-11T08:30:00Z', { durationMinutes: 45 }),
      slot('short', '2027-01-11T08:45:00Z', { durationMinutes: 15 }),
      slot('zero', '2027-01-11T08:00:00Z', { durationMinutes: 0 }),
    ] : [
      slot('overlap', '2027-01-11T09:35:00Z', { durationMinutes: 5 }),
      slot('later', '2027-01-11T09:40:00Z', { durationMinutes: 5 }),
    ];
    const { snapshot } = await loadFlowSnapshot({ ...patient, visits, providerId: 'doctor', loadSlots }, signal);
    expect(snapshot.steps.map(s => s.eligibleSlots)).toEqual([['touches-fixed', 'short'], undefined, ['later']]);
    expect(snapshot.appointments.map(a => a.minutes)).toEqual([40, 30, 15, 5]);
    await expect(loadFlowSnapshot({ ...patient, visits: [{ ...visits[1], minutes: null }], loadSlots }, signal))
      .rejects.toThrow(/Hiányzik a foglalás időtartama/);
  });

  it('retains unresolved appointments, supports demo slots, and excludes elapsed, blocked and transient visits', async () => {
    const visits = [
      visit('pending', { status: 'booked', actual: '2026-12-20T08:00:00Z' }),
      visit('real'), visit('tmp-1'), visit('blocked', { unavailable: 'Laborra vár' }), visit('multi', { needsMerge: true }),
    ];
    const loadSlots = vi.fn(async () => [
      { id: 'past', startTime: '2027-01-03T23:05:00Z', dentistName: 'Dr. Minta' },
      { id: 'open', startTime: '2027-01-04T08:00:00Z', dentistName: 'Dr. Minta' },
    ]);
    const { snapshot, warnings } = await loadFlowSnapshot({ ...patient, visits, loadSlots, demo: true }, signal);
    expect(loadSlots).toHaveBeenCalledOnce();
    expect(snapshot.appointments[0].locked).toBe(true);
    expect(snapshot.steps.map(s => s.eligibleSlots)).toEqual([undefined, ['open'], [], [], []]);
    expect(warnings.join(' ')).toMatch(/eredménye.*mentése.*Laborra vár.*vond össze/);
  });

  it('keeps samples from later visits under the slot cap and passes the original cursor to the next page', async () => {
    const visits = [visit('one'), visit('two')];
    const page = (v: PlannerVisit, n: number) => Array.from({ length: 50 }, (_, i) =>
      slot(v.id + (n + i), addDays('2027-01-15', n + i) + 'T09:00:00Z'));
    const loadSlots = async (v: PlannerVisit) => page(v, 0);
    const loadMoreSlots = vi.fn(async (v: PlannerVisit) => page(v, 50));
    const { snapshot, warnings } = await loadFlowSnapshot({ ...patient, visits, providerId: 'doctor', loadSlots, loadMoreSlots }, signal);
    expect(loadMoreSlots).toHaveBeenCalledWith(visits[0], page(visits[0], 0)[49], signal, expect.objectContaining({ readOnly: true, includeShorter: true }));
    expect(snapshot.appointments).toHaveLength(80);
    expect(snapshot.steps.map(s => s.eligibleSlots?.length)).toEqual([40, 40]);
    expect(warnings.join(' ')).toContain('korlátozott');
  });

  it('never promotes a missing match to an unrestricted step and cancels pending reads', async () => {
    const visits = [visit('A')];
    const noSlots = await loadFlowSnapshot({ ...patient, visits, loadSlots: async () => [] }, signal);
    expect(noSlots.snapshot.steps[0].eligibleSlots).toEqual([]);
    expect(noSlots.warnings.join(' ')).toContain('nincs megfelelő szabad hely');
    const controller = new AbortController();
    const loadSlots = async () => { controller.abort(); return []; };
    await expect(loadFlowSnapshot({ ...patient, visits, loadSlots }, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('reserves one of the 80 openings for an exact match beyond the pagination limit and advisory window', async () => {
    const linkedOpening = { visitId: 'target', slotId: 'far' };
    const rows = Array.from({ length: 100 }, (_, i) => slot(String(i), addDays('2027-01-05', i) + 'T09:00:00Z'));
    const linked = slot('far', '2027-12-01T10:00:00Z', { durationMinutes: 10 });
    const { snapshot, today } = await loadFlowSnapshot({
      ...patient, visits: [visit('target', { end: '2027-01-07' })], linkedOpening,
      loadSlots: async (_, __, search) => search.slotId === linked.id ? [linked] : rows.slice(0, 50),
      loadMoreSlots: async () => rows.slice(50),
    }, signal);
    expect(snapshot.appointments).toHaveLength(80);
    expect(snapshot.steps[0].eligibleSlots).toContain('far');
    expect(snapshot.appointments.at(-1)).toMatchObject({ id: 'far', minutes: 10 });
    expect(() => validateSnapshot(snapshot, today)).not.toThrow();
  });

  it('prefers the requested opening’s doctor over higher visit coverage when no doctor is assigned', async () => {
    const linkedOpening = { visitId: 'first', slotId: 'chosen' };
    const linked = slot('chosen', '2027-01-05T07:00:00Z', { dentistUserId: 'chosen-doctor', dentistName: 'Dr. Kiválasztott' });
    const { snapshot, warnings } = await loadFlowSnapshot({
      ...patient, visits: [visit('first'), visit('second')], linkedOpening,
      loadSlots: async (_, __, search) => search.slotId ? [linked] : [slot('later', '2027-02-01T11:00:00Z')],
    }, signal);
    expect(snapshot.doctors).toEqual([{ id: 'chosen-doctor', name: 'Dr. Kiválasztott' }]);
    expect(snapshot.patients[0].doctor).toBe('chosen-doctor');
    expect(snapshot.steps.map(s => s.eligibleSlots)).toEqual([['chosen'], []]);
    expect(warnings.join(' ')).toContain('választott időpont');
  });

  it('never bypasses phase and slot guards on exact lookup', async () => {
    const linkedOpening = { visitId: 'target', slotId: 'chosen' };
    for (const invalid of [
      slot('other-id', '2027-01-09T08:00:00Z'),
      slot('chosen', '2027-01-09T08:00:00Z', { slotPurpose: 'control' }),
      slot('chosen', '2027-01-09T08:00:00Z', { dentistUserId: 'other-doctor' }),
      slot('chosen', '2027-01-07T08:00:00Z'),
      slot('chosen', '2027-01-15T08:00:00Z'),
    ]) {
      const { snapshot } = await loadFlowSnapshot({
        ...patient, visits: [visit('target', { start: '2027-01-09' }), visit('fixed', {
          actual: '2027-01-20T08:00:00Z', status: 'booked',
        })], providerId: 'doctor', linkedOpening,
        loadSlots: async (_, __, search) => search.slotId ? [invalid] : [],
      }, signal);
      expect(snapshot.steps[0].eligibleSlots).toEqual([]);
    }
  });

  it('keeps other openings usable if a linked opening cannot be verified', async () => {
    const { snapshot, warnings } = await loadFlowSnapshot({
      ...patient, visits: [visit('one')], linkedOpening: { visitId: 'one', slotId: 'missing' },
      loadSlots: async (_, __, search) => {
        if (search.slotId) throw new Error('invalid link');
        return [slot('other', '2027-01-10T12:00:00Z')];
      },
    }, signal);
    expect(snapshot.steps[0].eligibleSlots).toEqual(['other']);
    expect(warnings.join(' ')).toContain('nem sikerült ellenőrizni');
  });

  it('distinguishes blocked steps from a lack of capacity and validates missing durations in the engine', async () => {
    const visits = [
      visit('done', { status: 'done', actual: '2026-12-01', minutes: null }),
      visit('missing', { minutes: null }),
      visit('blocked', { unavailable: 'Laborra vár', minutes: null }),
      visit('valid'),
    ];
    const loadSlots = vi.fn(async (v: PlannerVisit) => v.id === 'missing' ? [slot('short', '2027-01-20T08:00:00Z', { durationMinutes: 10 })] : []);
    const { snapshot, today, warnings } = await loadFlowSnapshot({ ...patient, visits, loadSlots }, signal);
    expect(loadSlots).toHaveBeenCalledTimes(2);
    const { steps } = validateSnapshot(snapshot, today);
    expect(steps[0]).toMatchObject({ completed: true, minutes: 0 });
    expect(steps[1]).toMatchObject({ minutes: 0, eligibleSlots: ['short'] });
    expect(steps[1].blocked).toBeFalsy();
    expect(steps[2]).toMatchObject({ blocked: true, minutes: 0, eligibleSlots: [] });
    expect(steps[3].eligibleSlots).toEqual([]);
    expect(steps[3].blocked).toBeFalsy();
    expect(warnings.join(' ')).toMatch(/Laborra vár.*nincs megfelelő/);
  });
});
