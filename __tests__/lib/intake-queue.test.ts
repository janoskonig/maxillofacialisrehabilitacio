import { describe, expect, it } from 'vitest';
import { projectIntake, type IntakePatient } from '@/lib/intake/queue';

const today = '2026-03-01';
const day = (delta: number) => new Date(Date.parse(today) + delta * 86400000).toISOString().slice(0, 10);
const patient = (id: number, extra: Partial<IntakePatient> = {}): IntakePatient => ({
  patientId: String(id), version: String(id), markedAt: null, patientName: 'Teszt ' + id, waitingSince: day(id - 100),
  startedOn: null, bookedOn: null, lastBooking: null, blocked: false,
  providerId: null, providerName: null, ...extra,
});
const group = (size: number, extra?: Partial<IntakePatient>) => Array.from({ length: size }, (_, i) => patient(i, extra));
const project = (patients: IntakePatient[], doctorIds = ['a'], personal = false) =>
  projectIntake({ patients, doctorIds, userId: 'a', personal, today, details: true });

describe('Registration queue and date of treatment start', () => {
  it('removes marked registrations from capacity, ranks and obstacle counts', () => {
    const patients = group(4);
    expect(project(patients).estimate?.minDays).toBe(70);
    patients[0].markedAt = '2026-03-01T10:00:00.000Z';
    const result = project(patients);
    expect(result).toMatchObject({ waitingCount: 3, blockedCount: 0, estimate: { maxDays: 0 } });
    expect(result.rows?.[0]).toMatchObject({ patientId: '1', rank: 1 });
    expect(result.completedRows).toEqual([expect.objectContaining({ patientId: '0' })]);
  });

  it('distinguishes no staff from an immediately available place', () => {
    expect(project(group(1), []).estimate).toBeNull();
    expect(project(group(1), []).rows![0].estimate).toBeNull();
    for (const n of [0, 1, 3]) {
      expect(project(group(n)).estimate).toEqual({ minDays: 0, maxDays: 0, earliest: today, latest: today });
    }
  });

  it('admits four concurrent patients per doctor, including all earlier registrations', () => {
    const active = group(4, { startedOn: today });
    expect(project(active).estimate).toEqual({ minDays: 70, maxDays: 98, earliest: '2026-05-10', latest: '2026-06-07' });
    const data = project([...active, ...group(8)]);
    expect(data.waitingCount).toBe(8);
    expect(data.rows?.map(r => r.estimate?.minDays)).toEqual([70, 70, 70, 70, 140, 140, 140, 140]);
    expect(data.estimate).toMatchObject({ minDays: 210, maxDays: 294 });
    expect(project(group(7), ['a', 'b']).estimate?.maxDays).toBe(0);
    expect(project(group(8), ['a', 'b']).estimate).toMatchObject({ minDays: 70, maxDays: 98 });
  });

  it('uses elapsed calendar days across DST and waits for real capacity when overloaded', () => {
    const active = [9, 6, 4, 3, 0].map((weeks, i) => patient(i, { startedOn: day(-weeks * 7) }));
    expect(project(active).estimate).toMatchObject({ minDays: 28, maxDays: 56 });
    expect(project(active.slice(1)).estimate).toMatchObject({ minDays: 28, maxDays: 56 });
    expect(project(group(4, { startedOn: day(-84) })).estimate).toMatchObject({ minDays: 0, maxDays: 14 });
  });

  it('respects booked work even past week 14 and does not include it twice', () => {
    const late = group(4, { startedOn: day(-112), bookedOn: day(5), lastBooking: day(13) });
    expect(project(late)).toMatchObject({ bookedCount: 0, overdueCount: 4, activeCount: 4,
      estimate: { minDays: 14, maxDays: 14 } });
    expect(project(group(4, { bookedOn: day(21) }))).toMatchObject({
      bookedCount: 4, waitingCount: 0, estimate: { minDays: 91, maxDays: 119 },
    });
  });

  it('can use capacity before a later fixed booking without overbooking it', () => {
    const patients = [patient(10, { startedOn: day(-35) }), patient(20, { bookedOn: day(84) }), ...group(3)];
    expect(project(patients).estimate).toMatchObject({ minDays: 35, maxDays: 98 });
    expect(project(group(4, { bookedOn: day(98) })).estimate).toMatchObject({ minDays: 0, maxDays: 0 });
  });

  it('fills a real vacancy before assigning a fifth concurrent patient', () => {
    const active = [
      ...group(3, { providerId: 'a', startedOn: today }),
      ...group(4, { providerId: 'b', startedOn: day(-63) }),
      patient(10, { startedOn: today }),
    ];
    expect(project(active, ['a', 'b']).estimate).toMatchObject({ minDays: 7, maxDays: 35 });
  });

  it('keeps equally early places available for patients assigned to a specific doctor', () => {
    const waiting = [...group(4), ...group(4, { providerId: 'a' })];
    const result = project(waiting, ['a', 'b']);
    expect(result.rows?.every(row => row.estimate?.maxDays === 0)).toBe(true);
    expect(result.estimate).toMatchObject({ minDays: 70, maxDays: 98 });
  });

  it('projects one shared queue while respecting assigned doctors and blocked patients', () => {
    const patients = [...group(4, { providerId: 'a' }), patient(5, { blocked: true }), patient(6)];
    const mine = project(patients, ['a', 'b'], true);
    const team = project(patients, ['a', 'b']);
    expect(mine.rows).toEqual(team.rows);
    expect(mine.blockedCount).toBe(1);
    expect(mine.estimate).toMatchObject({ minDays: 70, maxDays: 98 });
    expect(team.estimate?.maxDays).toBe(0);
    expect(team.rows!.at(-1)).toMatchObject({ rank: 5, patientId: '6', estimate: { maxDays: 0 } });
  });
});
