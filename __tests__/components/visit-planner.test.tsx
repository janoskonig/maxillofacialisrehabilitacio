import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ToastProvider } from '@/contexts/ToastContext';
import { EpisodeStepsManager } from '@/components/EpisodeStepsManager';
import { _resetPlanBoardCachesForTests } from '@/components/visit-plan/usePlanBoard';
import { VisitPlanner } from '@/components/visit-plan/planner/VisitPlanner';
import type { PlannerSlot, PlannerVisit, SlotSearch } from '@/components/visit-plan/planner/model';

afterEach(() => {
  cleanup();
  _resetPlanBoardCachesForTests();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const slot = { id: 's1', startTime: '2027-01-12T09:00:00Z', durationMinutes: 60, dentistName: 'Dr. Minta' };
const late = { ...slot, id: 's2', startTime: '2027-01-15T12:00:00Z' };

async function setup({ blocked = false, merge = false, status = null as string | null, taken = false,
  openings = [slot, late] as PlannerSlot[], minutes = 60, failChange = false, previousBooked = false, planner = true } = {}) {
  vi.setSystemTime(new Date('2026-12-15T13:00:00Z'));
  const calls: { url: string; method: string; body: unknown }[] = [];
  let booked = false;
  let gap = 7;
  const visit = () => ({
    id: 'v1', seq: 1, label: 'Vázpróba', daysOffset: gap, plannedDurationMinutes: minutes,
    appointmentId: booked ? 'saved' : status ? 'old' : null,
    appointmentStart: booked ? late.startTime : status ? '2027-01-02T09:00:00Z' : null,
    appointmentStatus: booked ? null : status,
  });
  const phase = {
    id: 'w1', episodeId: 'ep', visitId: 'v1', pool: 'work', seq: 1, workPhaseCode: 'vaz',
    durationMinutes: 60, status: 'pending', teeth: [11, 12], pathwayOrderIndex: 1, defaultDaysOffset: 7,
  };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body || 'null'));
    calls.push({ url, method: init?.method || 'GET', body });
    if (url.endsWith('/work-phases')) return Response.json({
      visits: [{ id: 'v0', label: 'Lenyomat', appointmentId: 'a0', appointmentStart: '2027-01-05T09:00:00Z',
        appointmentEnd: '2027-01-05T09:45:00Z', appointmentStatus: previousBooked ? null : 'completed', seq: 0 }, visit()],
      workPhases: [{ ...phase, appointmentId: visit().appointmentId, status: booked ? 'scheduled' : 'pending' },
        ...(merge ? [{ ...phase, id: 'w2', seq: 2 }] : [])],
    });
    if (url.includes('wip-next-appointments')) return Response.json({ items: [{
      episodeId: 'ep', patientId: 'patient', workPhaseId: 'w1', stepCode: 'vaz', nextStep: 'Vázpróba',
      windowStart: '2027-01-10T07:00:00Z', windowEnd: '2027-01-14T17:00:00Z',
      bookableWindowStart: slot.startTime, pool: 'work', durationMinutes: minutes, assignedProviderId: 'doctor',
      status: blocked ? 'blocked' : 'ready', blockedReason: blocked ? 'Laborra vár' : undefined,
      bookedAppointmentId: booked ? 'saved' : null, bookedAppointmentStartTime: booked ? late.startTime : null,
    }] });
    if (url.includes('slots-for-booking')) {
      const params = new URL(url, 'https://test.local').searchParams;
      return Response.json({ slots: openings.filter(s => (s.durationMinutes ?? minutes) >= Number(params.get('durationMinutes'))
        && Date.parse(s.startTime) >= Date.parse(params.get('windowStart')!)) });
    }
    if (url.endsWith('/visits/v1') && init?.method === 'PATCH') {
      if (failChange) return Response.json({ error: 'Mentési hiba' }, { status: 409 });
      gap = body.daysOffset ?? gap;
      minutes = body.plannedDurationMinutes ?? minutes;
      return Response.json({ visit: visit() });
    }
    if (url === '/api/time-slots' && init?.method === 'POST') return Response.json({ timeSlot: { id: 'early' } });
    if (url === '/api/appointments' && init?.method === 'POST') {
      if (taken) return Response.json({ code: 'SLOT_ALREADY_BOOKED' }, { status: 409 });
      booked = true;
      return Response.json({ appointment: { id: 'saved' } }, { status: 201 });
    }
    return Response.json({});
  }));
  await act(async () => { render(<ToastProvider>
    <EpisodeStepsManager episodeId="ep" patientId="patient" patientName="Teszt Beteg" carePathwayId="path" presentation="workspace" planner={planner} />
  </ToastProvider>); });
  return calls;
}

const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const selectLate = () => fireEvent.click(screen.getAllByRole('button', { name: /január 15.*13:00/ })[0]);

describe('Integrated treatment planner', () => {
  const active: PlannerVisit = { id: 'v', title: 'Vázpróba', status: 'open', minutes: 60, gap: 0, actual: null, start: null, end: null, teeth: [], jaws: [] };
  it('blocks overlap until the actual end of an earlier appointment, allowing adjacent slots', async () => {
    const previous: PlannerVisit = { ...active, id: 'p', status: 'booked', title: 'Kontroll', minutes: 30,
      actual: '2027-01-12T08:30:00Z', actualEnd: '2027-01-12T10:00:00Z' };
    const adjacent = { ...slot, id: 'adjacent', startTime: previous.actualEnd! };
    const loadSlots = vi.fn(async () => [slot, adjacent]);
    render(<VisitPlanner patientName="Teszt" treatment="Pótlás" visits={[previous, active]}
      loadSlots={loadSlots} onBook={vi.fn()} onEdit={vi.fn()} />);
    expect(await screen.findByRole('alert')).toHaveTextContent(/Ütközés.*Kontroll/);
    expect(screen.getByRole('button', { name: 'Időpont foglalása' })).toBeDisabled();
    fireEvent.click(screen.getAllByRole('button', { name: /11:00–12:00/ })[0]);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Időpont foglalása' })).toBeEnabled();
  });

  it('keeps the selected slot and deduplicates results when loading a further page', async () => {
    const slots = [slot, late, ...Array.from({ length: 48 }, (_, index) => ({
      ...late, id: 'more' + index, startTime: new Date(Date.parse(late.startTime) + (index + 1) * 86400000).toISOString(),
    }))];
    const loadMoreSlots = vi.fn(async () => [slots[49], { ...slot, id: 'last', startTime: '2027-04-04T07:00:00Z' }]);
    render(<VisitPlanner patientName="Teszt" treatment="Pótlás" visits={[active]}
      loadSlots={async () => slots} loadMoreSlots={loadMoreSlots} onBook={vi.fn()} onEdit={vi.fn()} />);
    await screen.findByRole('button', { name: 'További időpontok' });
    selectLate();
    click('További időpontok');
    await screen.findByText(/51 betöltve/);
    expect(loadMoreSlots).toHaveBeenCalledWith(active, slots[49], expect.any(AbortSignal), expect.objectContaining({ includeShorter: false }));
    expect(screen.getByText(/jan. 15. · 13:00/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'További időpontok' })).not.toBeInTheDocument();
  });

  it('previews without writes and confirms exactly the selected slot for the work phase', async () => {
    const calls = await setup();
    const available = calls.find(c => c.url.includes('slots-for-booking'))!;
    const params = new URL(available.url, 'https://test.local').searchParams;
    expect(params.get('durationMinutes')).toBe('60');
    expect(params.get('providerId')).toBe('doctor');
    expect(params.get('windowStart')).toBe('2027-01-10');
    expect(params.get('pool')).toBe('work');
    selectLate();
    expect(screen.getByText('+3 nap')).toBeInTheDocument();
    click('Időpont foglalása');
    const review = screen.getByRole('dialog');
    expect(review).toHaveTextContent('13:00–14:00');
    expect(review).toHaveTextContent(/kívül esik/);
    click('Mégse');
    expect(calls.every(c => c.method === 'GET')).toBe(true);
    click('Időpont foglalása');
    click('Lefoglalom');
    await screen.findByText(/– lefoglalva/);
    const writes = calls.filter(c => c.method !== 'GET');
    expect(writes).toHaveLength(1);
    expect(writes[0].body).toMatchObject({ timeSlotId: 's2', workPhaseId: 'w1', episodeId: 'ep', patientId: 'patient' });
    click('Időpontkártya');
    expect(screen.getByRole('dialog')).toHaveTextContent(/január 15.*13:00/);
    expect(screen.getByRole('dialog')).not.toHaveTextContent('Lenyomat');
  });

  it('finds openings before the projected hour on day one and after it on the final day', async () => {
    const first = { ...slot, startTime: '2027-01-10T06:00:00Z', durationMinutes: 45 };
    const last = { ...late, startTime: '2027-01-14T18:00:00Z', durationMinutes: 45 };
    const calls = await setup({ minutes: 45, openings: [first, last] });
    expect(screen.getByText(/jan. 10. · 07:00–07:45/)).toBeInTheDocument();
    expect(screen.queryByText(/időablakon kívül/)).toBeNull();
    click('Következő hét szabad időpontokkal');
    expect(screen.getByText(/jan. 14. · 19:00–19:45/)).toBeInTheDocument();
    expect(screen.queryByText(/időablakon kívül/)).toBeNull();
    expect(calls.every(c => c.method === 'GET')).toBe(true);
  });

  it('lets staff move the search date in either direction without changing the plan or its warnings', async () => {
    const early = { ...slot, startTime: '2027-01-08T08:00:00Z' };
    const calls = await setup({ openings: [early, late] });
    const date = screen.getByLabelText('Keresés ettől');
    expect(date).toHaveValue('2027-01-10');
    fireEvent.change(date, { target: { value: '2027-01-16' } });
    await screen.findByText(/Nincs legalább 60 perces szabad időpont a kijelölt orvosnál/);
    click('Legkorábbi időpont');
    await screen.findByText(/jan. 8. · 09:00/);
    expect(date).toHaveValue('2026-12-15');
    click('Időpont foglalása');
    expect(screen.getByRole('dialog')).toHaveTextContent(/kívül esik/);
    click('Mégse');
    click('Terv szerinti dátum');
    await screen.findByText(/jan. 15. · 13:00/);
    expect(date).toHaveValue('2027-01-10');
    expect(calls.every(c => c.method === 'GET')).toBe(true);
  });

  it.each([false, true])('books the visit earlier, after the previous booking, with planner=%s', async planner => {
    const calls = await setup({ previousBooked: true, planner });
    if (planner) click('Egyszerű lista');
    click('Foglalás');
    expect(screen.getByTestId('plan-visit-overview')).toBeInTheDocument();
    click('Új szabad időpont kiírása és lefoglalása');
    expect(screen.getByLabelText('Dátum')).toHaveValue('2027-01-12');
    expect(screen.getByLabelText('Dátum')).toHaveAttribute('min', '2027-01-05');
    click('Legkorábbi időpont');
    expect(screen.getByLabelText('Idő')).toHaveValue('10:45');
    click('Kiírás és lefoglalás');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls.filter(c => c.method === 'POST')).toMatchObject([
      { url: '/api/time-slots', body: { startTime: '2027-01-05T09:45:00.000Z', durationMinutes: 60, userId: 'doctor' } },
      { url: '/api/appointments', body: { timeSlotId: 'early', workPhaseId: 'w1', patientId: 'patient', episodeId: 'ep' } },
    ]);
  });

  it('discards late searches and resets the filters on the next visit', async () => {
    vi.setSystemTime(new Date('2026-12-15T13:00:00Z'));
    const booked: PlannerVisit = { ...active, id: 'b', status: 'booked', minutes: 30, actual: '2027-02-16T08:00:00Z' };
    const open = { ...active, minutes: 45, gap: 7, start: '2027-02-23', end: '2027-03-09' };
    const next = { ...open, id: 'next', title: 'Átadás', start: '2027-03-02' };
    let finish!: (slots: PlannerSlot[]) => void;
    const slow = new Promise<PlannerSlot[]>(resolve => { finish = resolve; });
    const loadSlots = vi.fn(async (_v: PlannerVisit, _signal: AbortSignal, search: SlotSearch) =>
      search.from === open.start ? slow : [{ ...slot, startTime: '2027-02-16T08:30:00Z' }]);
    render(<VisitPlanner patientName="Teszt" treatment="Pótlás" visits={[booked, open, next]}
      loadSlots={loadSlots} onBook={vi.fn()} onEdit={vi.fn()} onChangeDuration={vi.fn()} />);
    expect(screen.getByLabelText('Keresés ettől')).toHaveAttribute('min', '2027-02-16');
    click('Legkorábbi időpont');
    await screen.findByText(/febr. 16. · 09:30/);
    expect(loadSlots.mock.calls[0][1].aborted).toBe(true);
    expect(loadSlots.mock.calls[1][2].from).toBe('2027-02-16T08:30:00.000Z');
    await act(async () => finish([]));
    expect(screen.getByRole('button', { name: 'Időpont foglalása' })).toBeEnabled();
    fireEvent.click(screen.getByLabelText('Rövidebb időpontok is'));
    fireEvent.click(screen.getByRole('button', { name: /Átadás/ }));
    await screen.findByRole('button', { name: 'Időpont foglalása' });
    expect(loadSlots.mock.calls.at(-1)?.[2]).toEqual({ from: next.start, includeShorter: false });
    expect(screen.getByLabelText('Keresés ettől')).toHaveValue(next.start);
  });

  it('previews shorter openings on request and requires a separate plan change before booking', async () => {
    const short = { ...slot, durationMinutes: 30 };
    const calls = await setup({ minutes: 45, openings: [short] });
    expect(screen.getByText(/Nincs legalább 45 perces/)).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Rövidebb időpontok is'));
    await screen.findByText(/Ez az időpont 30 perces/);
    expect(screen.queryByRole('button', { name: 'Időpont foglalása' })).toBeNull();
    click('Időtartam módosítása');
    expect(screen.getByRole('dialog')).toHaveTextContent('45 perc → 30 perc');
    click('Mégse');
    expect(calls.every(c => c.method === 'GET')).toBe(true);
    click('Időtartam módosítása');
    click('Időtartam mentése');
    await screen.findByRole('button', { name: 'Időpont foglalása' });
    expect(screen.getByLabelText('Rövidebb időpontok is')).not.toBeChecked();
    expect(calls.filter(c => c.method !== 'GET')).toEqual([
      { url: '/api/episodes/ep/visits/v1', method: 'PATCH', body: { plannedDurationMinutes: 30 } },
    ]);
    expect(calls.filter(c => c.url.includes('slots-for-booking')).at(-1)?.url).toContain('durationMinutes=30');
    click('Időpont foglalása');
    expect(screen.getByRole('dialog')).toHaveTextContent('10:00–10:30');
  });

  it('keeps the active visit, search date and selected time while the worklist refreshes after saving', async () => {
    vi.setSystemTime(new Date('2026-12-15T13:00:00Z'));
    const booked: PlannerVisit = { ...active, id: 'b', status: 'booked', minutes: 30, actual: '2027-02-16T08:00:00Z' };
    const open = { ...active, title: 'Ideiglenes pótlás', minutes: 45, start: '2027-02-23', end: '2027-03-09' };
    const short = { ...slot, startTime: '2027-02-22T08:00:00Z', durationMinutes: 30 };
    const second = { ...short, id: 's2', startTime: '2027-02-22T09:00:00Z' };
    let finish!: () => void;
    const saving = new Promise<void>(resolve => { finish = resolve; });
    const onChangeDuration = vi.fn(() => saving);
    const loadSlots = vi.fn(async (v: PlannerVisit, _signal: AbortSignal, search: SlotSearch) =>
      search.from === '2027-02-22' && (search.includeShorter || v.minutes === 30) ? [short, second] : []);
    const view = (visits: PlannerVisit[]) => <VisitPlanner patientName="Teszt" treatment="Pótlás" visits={visits}
      loadSlots={loadSlots} onBook={vi.fn()} onEdit={vi.fn()} onChangeDuration={onChangeDuration} />;
    const ui = render(view([booked, open]));
    fireEvent.change(screen.getByLabelText('Keresés ettől'), { target: { value: '2027-02-22' } });
    fireEvent.click(screen.getByLabelText('Rövidebb időpontok is'));
    fireEvent.click((await screen.findAllByRole('button', { name: /10:00–10:30/ }))[0]);
    click('Időtartam módosítása');
    click('Időtartam mentése');
    expect(onChangeDuration).toHaveBeenCalledWith(open, 30);
    ui.rerender(view([booked, open].map(v => ({ ...v, unavailable: 'Foglalások frissítése…' }))));
    await act(async () => finish());
    ui.rerender(view([booked, { ...open, minutes: 30 }]));
    await screen.findByRole('button', { name: 'Időpont foglalása' });
    expect(screen.getByLabelText('Keresés ettől')).toHaveValue('2027-02-22');
    expect(screen.getByText(/febr. 22. · 10:00–10:30/)).toBeInTheDocument();
    expect(screen.getByText(/kiválasztott időpont a tervezett időablakon kívül esik/)).toBeInTheDocument();
  });

  it('keeps a short slot unbookable after a failed duration change', async () => {
    const calls = await setup({ minutes: 45, openings: [{ ...slot, durationMinutes: 30 }], failChange: true });
    fireEvent.click(screen.getByLabelText('Rövidebb időpontok is'));
    fireEvent.click(await screen.findByRole('button', { name: 'Időtartam módosítása' }));
    click('Időtartam mentése');
    await screen.findByText('Az időtartam mentése nem sikerült.');
    click('Mégse');
    expect(screen.queryByRole('button', { name: 'Időpont foglalása' })).toBeNull();
    expect(calls.some(c => c.method === 'POST')).toBe(false);
  });

  it('reloads availability after a lost slot, without reporting success', async () => {
    const calls = await setup({ taken: true });
    click('Időpont foglalása');
    click('Lefoglalom');
    expect(await screen.findByRole('alert')).toHaveTextContent(/már foglalt/);
    await waitFor(() => expect(calls.filter(c => c.url.includes('slots-for-booking')).length).toBeGreaterThan(1));
    expect(screen.queryByText(/– lefoglalva/)).toBeNull();
  });

  it.each(['cancelled_by_doctor', 'no_show', 'unsuccessful'])('keeps %s off the appointment card', async status => {
    await setup({ status });
    click('Időpontkártya');
    expect(within(screen.getByRole('dialog')).getByText(/Még nincs/)).toBeInTheDocument();
  });

  it.each([{ blocked: true }, { merge: true }])('does not offer an inline shortcut for %o', async opts => {
    const calls = await setup(opts);
    expect(screen.queryByRole('button', { name: 'Időpont foglalása' })).toBeNull();
    expect(calls.some(c => c.url.includes('slots-for-booking') || c.method !== 'GET')).toBe(false);
  });

  it('changes the gap through the visit API without booking anything', async () => {
    const calls = await setup();
    click('7 nap szünet');
    click('14 nap');
    click('Szünet mentése');
    await screen.findByRole('button', { name: '14 nap szünet' });
    expect(calls.filter(c => c.method !== 'GET')).toEqual([
      { url: '/api/episodes/ep/visits/v1', method: 'PATCH', body: { daysOffset: 14 } },
    ]);
  });

  it('discards late results after switching visits', async () => {
    const visit: PlannerVisit = { id: 'one', title: 'Vázpróba', status: 'open', minutes: 60, gap: 7, actual: null, start: null, end: null, teeth: [], jaws: [] };
    let resolveFirst!: (slots: PlannerSlot[]) => void;
    const first = new Promise<PlannerSlot[]>(resolve => { resolveFirst = resolve; });
    const loadSlots = vi.fn(async (v: PlannerVisit) => v.id === 'one' ? first : [late]);
    render(<VisitPlanner patientName="Teszt" treatment="Pótlás" visits={[visit, { ...visit, id: 'two', title: 'Átadás' }]}
      loadSlots={loadSlots} onBook={vi.fn()} onEdit={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /Átadás/ }));
    await screen.findByText(/jan. 15. · 13:00/);
    await act(async () => resolveFirst([slot]));
    expect(screen.getByText(/jan. 15. · 13:00/)).toBeInTheDocument();
  });
});
