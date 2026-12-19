import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TimelineEpisode } from '@/components/TreatmentPlanGantt/types';
import { loadClinicSnapshot, loadEpisodeVisits } from '@/components/visit-plan/planner/flow/clinic';
import { createSimulationEngine } from '@/lib/treatment-flow/engine';

function episode(id: string, patch: Partial<TimelineEpisode> = {}): TimelineEpisode {
  return {
    episodeId: id, patientId: 'patient-' + id, patientName: 'Minta ' + id, status: 'open',
    reason: 'Egyéb', openedAt: '2027-01-01', carePathwayName: 'Minta', assignedProviderName: 'Orvos',
    assignedProviderId: 'dentist', treatmentTypeLabel: null, steps: [], etaHeuristic: null, ...patch,
  };
}

const signal = new AbortController().signal;
function setup(opts: {
  blocked?: boolean; conflict?: boolean; unassigned?: boolean; fixed?: boolean;
  minutesB?: number; slotDurations?: (number | null)[]; missingStep?: boolean;
} = {}) {
  let slotCalls = 0;
  const minutesFor = (id: string) => id === 'b' ? opts.minutesB ?? 45 : 45;
  const read = vi.fn(async (url: string, init: RequestInit) => {
    const { pathname, searchParams } = new URL(url, 'https://example.test');
    expect(init.method ?? 'GET').toBe('GET');
    expect(init.signal).toBe(signal);
    expect(init.credentials).toBe('include');
    if (pathname === '/api/worklists/wip-next-appointments') {
      expect(searchParams.get('readOnly')).toBe('1');
      return Response.json({ items: ['a', 'b'].map(id => ({
        patientId: 'patient-' + id, episodeId: id, workPhaseId: 'phase-' + id,
        assignedProviderId: 'dentist', nextStep: opts.missingStep ? '-' : 'Minta', stepLabel: 'Minta ' + id, pool: 'work',
        durationMinutes: minutesFor(id), windowStart: '2027-01-04', windowEnd: '2027-01-26',
        ...(opts.fixed && id === 'a' ? { bookedAppointmentId: 'fixed', stepStatus: 'scheduled' } : {}),
        ...(opts.blocked && id === 'a' ? { status: 'blocked', blockedReason: 'Laborra vár' } : {}),
      })) });
    }
    const match = pathname.match(/^\/api\/episodes\/(a|b)\/work-phases$/);
    if (match) {
      expect(init.headers).toEqual({ 'X-Plan-Read-Only': '1' });
      const id = match[1];
      const booked = opts.fixed && id === 'a';
      return Response.json({
        workPhases: [{
          id: 'phase-' + id, episodeId: id, visitId: 'visit-' + id, pool: 'work', workPhaseCode: 'test',
          durationMinutes: minutesFor(id), status: booked ? 'scheduled' : 'pending', appointmentId: booked ? 'fixed' : null,
        }],
        visits: [{
          id: 'visit-' + id, seq: 1, plannedDurationMinutes: minutesFor(id),
          ...(booked ? { appointmentId: 'fixed', appointmentStart: '2027-01-11T08:00:00Z' } : {}),
        }],
        unattachedAppointments: opts.unassigned ? [{ id: 'other' }] : [],
      });
    }
    if (pathname === '/api/worklists/slots-for-booking') {
      expect(searchParams.get('readOnly')).toBe('1');
      expect(searchParams.get('providerId')).toBe('dentist');
      expect(searchParams.get('durationMinutes')).toBe('1');
      slotCalls++;
      return Response.json({ slots: [{
        id: 'shared', startTime: opts.conflict && slotCalls > 1 ? '2027-01-12T08:00:00Z' : '2027-01-11T08:00:00Z',
        dentistUserId: 'dentist', durationMinutes: opts.slotDurations ? opts.slotDurations[slotCalls - 1] : 45, slotPurpose: 'work',
      }] });
    }
    throw new Error('Unexpected request');
  });
  vi.stubGlobal('fetch', read);
  return read;
}

describe('Treatment Flow read-only loaders', () => {
  beforeEach(() => vi.setSystemTime(new Date('2027-01-03T23:15:00Z')));
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

  it('loads one episode by patient and phase ID without searching or booking', async () => {
    const read = setup();
    const visits = await loadEpisodeVisits('patient-a', 'a', signal);
    expect(visits).toMatchObject([{ id: 'visit-a', title: 'Minta a', status: 'open', item: { workPhaseId: 'phase-a' } }]);
    expect(read).toHaveBeenCalledTimes(2);
    expect(read.mock.calls[0][0]).toContain('?patientId=patient-a&readOnly=1');
  });

  it('batches active patients, sharing the same provider calendar and physical opening only once', async () => {
    const read = setup();
    const { snapshot, today } = await loadClinicSnapshot([
      episode('a'), episode('b'), episode('c', { status: 'closed' }), episode('d', { patientDeceased: true }),
    ], signal);
    expect(today).toBe('2027-01-04');
    expect(read).toHaveBeenCalledTimes(5);
    expect(read.mock.calls[0][0]).toContain('?patientIds=patient-a%2Cpatient-b&readOnly=1');
    expect(snapshot.patients.map(p => p.id)).toEqual(['a', 'b']);
    expect(snapshot.steps).toMatchObject([
      { id: 'visit-a', patient: 'a', eligibleSlots: ['shared'] },
      { id: 'visit-b', patient: 'b', eligibleSlots: ['shared'] },
    ]);
    expect(snapshot.doctors).toHaveLength(1);
    expect(snapshot.appointments).toHaveLength(1);
    expect(createSimulationEngine(snapshot, today).optimize().maxCoverage).toBe(1);
  });

  it('maps all fixed commitments to their owning episode and prevents provider overlap', async () => {
    setup({ fixed: true, minutesB: 75, slotDurations: [15] });
    const { snapshot, today } = await loadClinicSnapshot([episode('a'), episode('b')], signal);
    expect(snapshot.appointments).toContainEqual(expect.objectContaining({ id: 'fixed', patient: 'a', locked: true }));
    expect(snapshot.assignments).toEqual([{ step: 'visit-a', appointment: 'fixed' }]);
    expect(snapshot.steps[1].eligibleSlots).toEqual(['shared']);
    expect(createSimulationEngine(snapshot, today).optimize(['b']).maxCoverage).toBe(0);
  });

  it.each([['a', 'b'], ['b', 'a']])('shares a durationless opening once, independent of order %s then %s', async (first, second) => {
    const read = setup({ minutesB: 75, slotDurations: [null, null] });
    const { snapshot, today, warnings } = await loadClinicSnapshot([episode(first), episode(second)], signal);
    const queries = read.mock.calls.filter(([url]) => url.includes('slots-for-booking'));
    expect(queries).toHaveLength(2);
    expect(snapshot.appointments).toMatchObject([{ id: 'shared', minutes: 30, durationInferred: true, locked: false }]);
    expect(snapshot.steps.map(s => s.eligibleSlots)).toEqual([['shared'], ['shared']]);
    expect(warnings.join(' ')).toContain('30 perccel');
    const engine = createSimulationEngine(snapshot, today);
    expect(engine.rankOpening(snapshot.appointments[0])).toHaveLength(2);
    expect(engine.optimize().maxCoverage).toBe(1);
  });

  it('accepts a short opening for both long and unknown visit lengths', async () => {
    setup({ minutesB: 0, slotDurations: [10, 10] });
    const { snapshot, today } = await loadClinicSnapshot([episode('a'), episode('b')], signal);
    expect(snapshot.steps.map(s => s.minutes)).toEqual([45, 0]);
    expect(snapshot.appointments).toMatchObject([{ id: 'shared', minutes: 10 }]);
    expect(snapshot.steps.map(s => s.eligibleSlots)).toEqual([['shared'], ['shared']]);
    const engine = createSimulationEngine(snapshot, today);
    expect(engine.rankOpening(snapshot.appointments[0])).toHaveLength(2);
    expect(engine.optimize(['b']).maxCoverage).toBe(1);
  });

  it('does not waive other worklist checks when duration is unknown', async () => {
    const read = setup({ minutesB: 0, missingStep: true });
    const { snapshot } = await loadClinicSnapshot([episode('b')], signal);
    expect(snapshot.steps[0]).toMatchObject({ minutes: 0, blocked: true, eligibleSlots: [] });
    expect(read).toHaveBeenCalledTimes(2);
  });

  it.each([[45, 75], [45, null], [null, 45]])('rejects a changed calendar duration (%s to %s)', async (a, b) => {
    setup({ slotDurations: [a, b] });
    await expect(loadClinicSnapshot([episode('a'), episode('b')], signal)).rejects.toThrow(/időpont adatai/);
  });

  it('keeps blocked cases out of slot requests and does not inherit another patient’s openings', async () => {
    const read = setup({ blocked: true });
    const { snapshot, warnings } = await loadClinicSnapshot([episode('a'), episode('b')], signal);
    expect(read).toHaveBeenCalledTimes(4);
    expect(snapshot.steps[0].eligibleSlots).toEqual([]);
    expect(warnings.join(' ')).toContain('Laborra vár');
  });

  it('warns when the saved plan has unlinked commitments', async () => {
    const read = setup({ unassigned: true });
    const { warnings } = await loadClinicSnapshot([episode('a')], signal);
    expect(read).toHaveBeenCalledTimes(2);
    expect(warnings.join(' ')).toContain('nem rendelt foglalás');
  });

  it('rejects duplicate patients, stale slot data, mismatched ownership and cancelled reads', async () => {
    const read = setup({ conflict: true });
    await expect(loadClinicSnapshot([episode('a'), episode('b', { patientId: 'patient-a' })], signal)).rejects.toThrow(/Betegenként/);
    const aborted = new AbortController();
    aborted.abort();
    await expect(loadEpisodeVisits('patient-a', 'a', aborted.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(read).not.toHaveBeenCalled();
    await expect(loadEpisodeVisits('patient-b', 'a', signal)).rejects.toThrow(/eltérnek/);
    await expect(loadClinicSnapshot([episode('a'), episode('b')], signal)).rejects.toThrow(/időpont adatai/);
  });
});
