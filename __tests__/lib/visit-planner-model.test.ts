import { describe, expect, it } from 'vitest';
import {
  addDays, dateRange, dayKey, daysBetween, monday, outsideWindow, previewPlan, slotHours,
  searchDates, targetDay, time, type PlannerSlot, type PlannerVisit,
} from '@/components/visit-plan/planner/model';

function visit(id: string, values: Partial<PlannerVisit> = {}): PlannerVisit {
  return {
    id, title: id, status: 'open', gap: 7, minutes: 30,
    actual: null, start: null, end: null, teeth: [], jaws: [], ...values,
  };
}
const slot = (startTime: string): PlannerSlot => ({ id: 'slot', startTime });

describe('Budapest calendar days', () => {
  it('uses the clinic day at midnight, including the Monday boundary', () => {
    const instant = '2026-03-29T22:15:00Z';
    expect(dayKey(instant)).toBe('2026-03-30');
    expect(time(instant)).toBe('00:15');
    expect(monday(instant)).toBe('2026-03-30');
    expect(monday('2026-03-29')).toBe('2026-03-23');
    expect(addDays(instant, -1)).toBe('2026-03-29');
  });

  it.each([
    ['2026-03-28T23:00:00Z', '2026-03-29T22:00:00Z', '2026-03-30'],
    ['2026-10-24T22:00:00Z', '2026-10-25T23:00:00Z', '2026-10-26'],
  ])('counts one calendar day across an offset change from %s', (from, to, next) => {
    expect(addDays(from, 1)).toBe(next);
    expect(daysBetween(from, to)).toBe(1);
    expect(daysBetween(to, from)).toBe(-1);
  });

  it('displays the actual elapsed slot length across the spring clock change', () => {
    expect(slotHours(slot('2026-03-29T00:45:00Z'), visit('a'))).toBe('01:45–03:15');
  });

  it('includes the full last day of a date range but respects exact timestamps', () => {
    const day = visit('a', { start: '2026-06-08', end: '2026-06-08' });
    expect(outsideWindow(slot('2026-06-07T22:00:00Z'), day)).toBe(false);
    expect(outsideWindow(slot('2026-06-08T21:59:00Z'), day)).toBe(false);
    expect(outsideWindow(slot('2026-06-08T22:00:00Z'), day)).toBe(true);
    const exact = visit('b', { start: '2026-06-08T08:00:00+02:00', end: '2026-06-08T10:00:00+02:00' });
    expect(outsideWindow(slot('2026-06-08T05:59:00Z'), exact)).toBe(true);
    expect(outsideWindow(slot('2026-06-08T08:00:00Z'), exact)).toBe(false);
    expect(outsideWindow(slot('2026-06-08T08:01:00Z'), exact)).toBe(true);
  });

  it('keeps both years visible when a week spans New Year', () => {
    expect(dateRange('2026-12-28', '2027-01-01')).toMatch(/2026.*2027/);
  });

  it('can search before the planned week without crossing an existing booking', () => {
    const now = new Date('2026-12-15T13:00:00Z');
    const previous = visit('prior', { status: 'booked', actual: '2027-02-16T08:00:00Z', actualEnd: '2027-02-16T08:45:00Z' });
    const active = visit('work', { start: '2027-02-23T08:00:00Z', end: '2027-03-09T08:00:00Z' });
    const visits = [previous, visit('skipped', { status: 'skipped' }), active];
    expect(searchDates(visits, 2, undefined, now)).toEqual({
      min: '2027-02-16', planned: '2027-02-23', day: '2027-02-23', from: '2027-02-23',
    });
    expect(searchDates(visits, 2, '2027-02-16', now).from).toBe('2027-02-16T08:45:00.000Z');
    expect(searchDates(visits, 2, '2027-02-22', now).from).toBe('2027-02-22');
    expect(searchDates(visits, 2, '2027-02-15', now).from).toBe('2027-02-23');
    expect(searchDates(visits, 2, '2027-03-15', now).from).toBe('2027-03-15');
  });

  it('uses the clinic day at midnight, including when a previous visit carries into tomorrow', () => {
    const now = new Date('2027-02-15T23:15:00Z');
    const previous = visit('prior', { status: 'booked', actual: '2027-02-16T22:45:00Z' });
    const active = visit('work', { start: '2027-02-16' });
    expect(searchDates([active], 0, undefined, now).min).toBe('2027-02-16');
    expect(searchDates([previous, active], 1, undefined, now)).toMatchObject({
      min: '2027-02-17', day: '2027-02-17', from: '2027-02-16T23:15:00.000Z',
    });
  });
});

describe('visit preview', () => {
  const done = visit('done', { status: 'done', actual: '2026-03-22T23:15:00Z' });
  const skipped = visit('skipped', { status: 'skipped', gap: 60 });
  const fixed = visit('fixed', { status: 'booked', actual: '2026-04-06T09:00:00+02:00' });

  it('anchors to completion, bypasses skipped visits and applies only active gaps', () => {
    const visits = [done, skipped, visit('work'), visit('delivery'), visit('omit', { status: 'skipped' })];
    expect(targetDay(visits, 2)).toBe('2026-03-30');
    const result = previewPlan(visits, 2, slot('2026-04-01T10:00:00Z'));
    expect(Array.from(result.estimates)).toEqual([['delivery', '2026-04-08']]);
    expect(result.finish).toBe('2026-04-08');
    expect(result.shift).toBe(2);
  });

  it('preserves the final actual date when there is no replacement or the visit is closed', () => {
    expect(previewPlan([fixed], 0, null).finish).toBe('2026-04-06');
    for (const index of [0, 1]) {
      const result = previewPlan([done, skipped], index, slot('2026-04-01T10:00:00Z'));
      expect(result.finish).toBe('2026-03-23');
      expect(result.shift).toBe(0);
      expect(result.estimates.size).toBe(0);
    }
    expect(previewPlan([skipped], 0, null).finish).toBeNull();
    expect(previewPlan([], -1, null).finish).toBeNull();
  });

  it('stops at a fixed booking, reporting only a gap that no longer fits', () => {
    const visits = [visit('work'), skipped, fixed, visit('delivery')];
    expect(previewPlan(visits, 0, slot('2026-03-30T08:00:00Z')).conflict).toBeUndefined();
    const late = previewPlan(visits, 0, slot('2026-03-31T08:00:00Z'));
    expect(late.conflict).toBe(fixed);
    expect(late.estimates.size).toBe(0);
    expect(late.finish).toBeNull();
    expect(late.shift).toBe(0);
  });

  it('detects an overlap on the same day and keeps the fixed final date unchanged', () => {
    const next = { ...fixed, gap: 0 };
    const visits = [visit('work'), next];
    expect(previewPlan(visits, 0, slot('2026-04-06T06:30:00Z')).conflict).toBeUndefined();
    expect(previewPlan(visits, 0, slot('2026-04-06T06:45:00Z'))).toMatchObject({
      conflict: next, finish: '2026-04-06', shift: 0,
    });
  });

  it('uses the original booking as the baseline for an earlier replacement', () => {
    const result = previewPlan([fixed, skipped], 0, slot('2026-04-02T09:00:00Z'));
    expect(result.finish).toBe('2026-04-02');
    expect(result.shift).toBe(-4);
    expect(fixed.actual).toBe('2026-04-06T09:00:00+02:00');
  });

  it('absorbs a small delay before a later window opens', () => {
    const visits = [visit('work', { start: '2026-04-01' }), visit('delivery', { start: '2026-04-14' })];
    const result = previewPlan(visits, 0, slot('2026-04-03T08:00:00Z'));
    expect(result.finish).toBe('2026-04-14');
    expect(result.shift).toBe(0);
  });
});
