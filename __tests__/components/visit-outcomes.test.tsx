import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { VisitPlanner } from '@/components/visit-plan/planner/VisitPlanner';
import { plannerGroups, toPlannerVisit } from '@/components/visit-plan/planner/live';
import { appointmentInstant, type OutcomeInput, type PreviousAppointment } from '@/components/visit-plan/planner/outcome';
import type { PlannerVisit } from '@/components/visit-plan/planner/model';
import { buildVisitGroups, mapWorkPhaseApiToEpisodeStep } from '@/components/visit-plan/visit-plan-types';

const episodeId = 'c662e98a-cc31-4cae-9ea1-46c7ea57a89d';
const visitId = 'b4580877-c6e1-4ad0-b0b7-dc1ff64a5acf';
const workPhaseId = '9d41ab11-4aa3-4ea8-9d8b-03f82e18a410';
const clinicianId = '04b73f21-0563-41cb-88c4-37305d018fc4';
const prior: PreviousAppointment = {
  id: 'b836be77-1ddd-44d2-8d55-0fab1803481d', rowVersion: '1292', day: '2026-03-19',
  startTime: '2026-03-19T10:00:00.000Z', timePrecision: 'exact', appointmentType: 'munkafazis',
  episodeId, visitId, workPhaseId, clinicianId, status: null, documented: false,
};
const open: PlannerVisit = {
  id: visitId, status: 'open', title: 'Vázpróba', minutes: 45, gap: 7, actual: null, appointmentId: null,
  start: null, end: null, teeth: [], jaws: [], phase: { id: workPhaseId, label: 'Vázpróba', pool: 'work' },
};
const overdue: PlannerVisit = { ...open, status: 'booked', actual: prior.startTime, appointmentId: prior.id };
const historyUrl = '/api/patients/patient/historical-appointments';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-14T11:00:00Z'));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const button = (name: string) => screen.getByRole('button', { name });
const click = (name: string) => fireEvent.click(button(name));
const enter = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const save = 'Eredmény mentése';
const newRecord = 'Korábbi alkalom rögzítése';
const finish = 'Eredmény rögzítése';
const successfulNotes = 'Mi történt az alkalmon?';

async function setup(visit: PlannerVisit, appointments: PreviousAppointment[] = []) {
  const post = vi.fn(async (_input: OutcomeInput) => Response.json({ appointmentId: prior.id }, { status: 201 }));
  const get = vi.fn(async () => Response.json({ clinicians: [{ id: clinicianId, name: 'Dr. Minta' }], appointments }));
  const request = vi.fn(async (url: string, init?: RequestInit) => {
    if (url !== historyUrl) throw new Error('Váratlan kérés ' + url);
    return init?.method === 'POST' ? post(JSON.parse(String(init.body))) : get();
  });
  vi.stubGlobal('fetch', request);
  const onSaved = vi.fn();
  const loadSlots = vi.fn(async () => []);
  const onBook = vi.fn();
  const view = (v: PlannerVisit) => <VisitPlanner visits={[v]} patientName="Teszt" treatment="Pótlás"
    documentation={{ patientId: 'patient', episodeId, onSaved }}
    loadSlots={loadSlots} onEdit={vi.fn()} onBook={onBook} />;
  const ui = render(view(visit));
  await act(async () => {});
  return { get, post, request, onSaved, onBook, loadSlots, update: (v: PlannerVisit) => ui.rerender(view(v)) };
}

describe('Korábbi alkalmak a kezelési tervben', () => {
  it('resolves a past booking from the live visit even if the future worklist has no row', async () => {
    const primary = mapWorkPhaseApiToEpisodeStep({ id: workPhaseId, visitId, episodeId, status: 'scheduled',
      appointmentId: prior.id, workPhaseCode: 'vaz', pool: 'work', durationMinutes: 45 });
    const merged = { ...primary, id: 'child', stepCode: 'proba', mergedIntoStepId: workPhaseId };
    const { groups } = buildVisitGroups([primary, merged], [{ id: visitId, seq: 1, label: 'Próba', daysOffset: 7,
      appointmentId: prior.id, appointmentStart: prior.startTime, appointmentEnd: null, appointmentStatus: null,
      plannedDurationMinutes: null }]);
    const v = toPlannerVisit(groups[0], p => p.stepCode, new Map(), {
      itemByWorkPhaseId: new Map(), rowStateFor: vi.fn(), blockedItem: null, loading: false, convertAllBusy: false,
    });
    expect(v.phase).toMatchObject({ id: workPhaseId, label: 'vaz + proba' });
    const { loadSlots, post, request, onSaved, onBook, get } = await setup(v, [prior]);
    expect(loadSlots).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Időpont áthelyezése' })).toBeNull();
    click('Időpontkártya');
    expect(screen.getByRole('dialog')).toHaveTextContent('Még nincs lefoglalt időpont');
    click('Vissza');
    click(finish);
    expect(screen.getByRole('dialog')).toHaveTextContent('11:00');
    expect(screen.queryByLabelText('Ellátás napja')).toBeNull();
    expect(screen.getByLabelText('Ellátó orvos')).toBeDisabled();
    expect(button(save)).toBeDisabled();
    click('Sikeres');
    enter(successfulNotes, '   ');
    expect(button(save)).toBeDisabled();
    enter(successfulNotes, '  A próba rendben.  ');
    enter('Időtartam (perc)', '35');
    expect(post).not.toHaveBeenCalled();
    click(save);
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(request).toHaveBeenCalledWith(historyUrl, expect.objectContaining({ method: 'POST', credentials: 'include' }));
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0][0]).toEqual({
      requestKey: expect.stringMatching(/^[0-9a-f-]{36}$/), episodeId, visitId, workPhaseId, clinicianId,
      existingAppointmentId: prior.id, expectedVersion: prior.rowVersion, appointmentStatus: 'completed',
      appointmentType: 'munkafazis', occurredOn: prior.day, occurredAt: prior.startTime, precision: 'exact',
      clinicalMinutes: 35, source: 'Eredmény rögzítése a kezelési tervben', notes: 'A próba rendben.',
    });
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    expect(screen.getByText(/A lépés lezárva/)).toBeInTheDocument();
    expect(onBook).not.toHaveBeenCalled();
  });

  it('documents a verbal visit as day-only and displays refreshed notes without a synthetic time', async () => {
    const { get, post, onSaved } = await setup(open);
    get.mockResolvedValueOnce(Response.json({ clinicians: [], appointments: [
      { ...prior, timePrecision: 'day', status: 'completed', documented: true, completionNotes: 'Átadva.' },
      { ...prior, id: 'unrelated', visitId: 'other', workPhaseId: 'another', status: 'completed', completionNotes: 'Másik kezelés' },
    ] }));
    click(newRecord);
    enter('Ellátás napja', prior.day);
    click('Sikeres');
    enter(successfulNotes, 'Átadva.');
    click(save);
    const history = await screen.findByRole('region', { name: 'Dokumentált alkalmak' });
    expect(history).toHaveTextContent('Átadva.');
    expect(history).not.toHaveTextContent(/Másik kezelés|\d\d:\d\d/);
    const payload = post.mock.calls[0][0];
    expect(payload).toMatchObject({ existingAppointmentId: null, source: 'Szóbeli egyeztetés',
      appointmentStatus: 'completed', occurredOn: prior.day, occurredAt: null, precision: 'day',
      clinicalMinutes: null, clinicianId, episodeId, visitId, workPhaseId });
    expect(payload).not.toHaveProperty('expectedVersion');
    expect(onSaved).toHaveBeenCalledWith(payload);
  });

  it('retains the failed attempt and its idempotency key after a server error, then retries once', async () => {
    const { post, onSaved } = await setup(open);
    post.mockResolvedValueOnce(Response.json({ error: 'Mentési hiba' }, { status: 503 }));
    click(newRecord);
    enter('Ellátás napja', '2026-06-11');
    enter('Kezdés, ha ismert', '09:15');
    click('Sikertelen');
    enter('Miért nem sikerült?', '  hiba  ');
    expect(button(save)).toBeDisabled();
    enter('Miért nem sikerült?', '  Hibás lenyomat  ');
    enter('További megjegyzés (opcionális)', 'Ismételni kell.');
    click(save);
    const dialog = within(screen.getByRole('dialog'));
    expect(await dialog.findByRole('alert')).toHaveTextContent('Mentési hiba');
    expect(onSaved).not.toHaveBeenCalled();
    expect(dialog.getByLabelText('Miért nem sikerült?')).toHaveValue('  Hibás lenyomat  ');
    expect(dialog.getByLabelText('További megjegyzés (opcionális)')).toHaveValue('Ismételni kell.');
    click(save);
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(post).toHaveBeenCalledTimes(2);
    expect(post.mock.calls[1][0]).toEqual(post.mock.calls[0][0]);
    expect(post.mock.calls[1][0]).toMatchObject({ appointmentStatus: 'unsuccessful', reason: 'Hibás lenyomat',
      notes: 'Ismételni kell.', occurredAt: '2026-06-11T07:15:00.000Z', precision: 'exact' });
  });

  it('protects the upcoming booking when documenting an earlier unsuccessful attempt', async () => {
    const { post, onSaved } = await setup({ ...overdue, actual: '2027-01-11T09:00:00Z' });
    click('Korábbi próba');
    expect(button('Sikeres')).toBeDisabled();
    enter('Ellátás napja', '2026-12-12');
    click('Sikertelen');
    click('Lenyomat');
    click(save);
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(post.mock.calls[0][0]).toMatchObject({ appointmentStatus: 'unsuccessful', reason: expect.stringContaining('Lenyomat'),
      existingAppointmentId: null });
    expect(screen.getByText(/következő foglalás megmaradt/)).toBeInTheDocument();
  });

  it('refuses to write against an appointment that changed while the dialog was open', async () => {
    const { post, update } = await setup(overdue, [prior]);
    click(finish);
    click('Sikeres');
    enter(successfulNotes, 'Elkészült.');
    update({ ...overdue, appointmentId: 'changed' });
    click(save);
    expect(await within(screen.getByRole('dialog')).findByRole('alert')).toHaveTextContent(/közben megváltozott/);
    expect(post).not.toHaveBeenCalled();
  });

  it('cannot substitute another booking when the past one is no longer available', async () => {
    const { post } = await setup(overdue, [{ ...prior, id: 'another' }, { ...prior, documented: true }]);
    click(finish);
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByRole('alert')).toHaveTextContent(/már nem választható/);
    expect(dialog.queryByRole('button', { name: save })).toBeNull();
    expect(post).not.toHaveBeenCalled();
  });

  it('keeps recording unavailable when several primary phases could own the result', async () => {
    const primary = mapWorkPhaseApiToEpisodeStep({ id: workPhaseId, visitId, episodeId, status: 'pending',
      workPhaseCode: 'vaz', pool: 'work', durationMinutes: 45 });
    const { groups } = buildVisitGroups([primary, { ...primary, id: 'other' }], [{
      id: visitId, seq: 1, label: 'Próba', daysOffset: 7, plannedDurationMinutes: null,
      appointmentId: null, appointmentStart: null, appointmentEnd: null, appointmentStatus: null,
    }]);
    const v = toPlannerVisit(groups[0], p => p.stepCode, new Map(), {
      itemByWorkPhaseId: new Map(), rowStateFor: vi.fn(), blockedItem: null, loading: false, convertAllBusy: false,
    });
    expect(v.phase).toBeUndefined();
    const { post, loadSlots } = await setup(v);
    expect(screen.queryByRole('button', { name: newRecord })).toBeNull();
    expect(post).not.toHaveBeenCalled();
    expect(loadSlots).not.toHaveBeenCalled();
  });

  it('prevents duplicate submissions or dismissals while the outcome request is pending', async () => {
    const { post, onSaved } = await setup(overdue, [prior]);
    let finishRequest!: (response: Response) => void;
    post.mockImplementationOnce(() => new Promise(resolve => { finishRequest = resolve; }));
    click(finish);
    click('Sikeres');
    enter(successfulNotes, 'Elkészült.');
    click(save);
    expect(button('Mentés…')).toBeDisabled();
    expect(button('Bezárás')).toBeDisabled();
    fireEvent.submit(button('Mentés…').closest('form')!);
    expect(post).toHaveBeenCalledTimes(1);
    expect(onSaved).not.toHaveBeenCalled();
    await act(async () => finishRequest(Response.json({ appointmentId: prior.id }, { status: 201 })));
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('offers only matching, undocumented appointments and warns about same-day duplicates', async () => {
    const { post, onSaved } = await setup(open, [prior, { ...prior, id: 'old', status: 'cancelled_by_patient' },
      { ...prior, id: 'done', documented: true }, { ...prior, id: 'v2', visitId: 'another' },
      { ...prior, id: 'p2', workPhaseId: 'another' }, { ...prior, id: 'e2', episodeId: 'another' }]);
    click(newRecord);
    enter('Ellátás napja', prior.day);
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByText(/van lezáratlan időpont/)).toBeInTheDocument();
    const picker = dialog.getByLabelText('Időpont');
    expect(within(picker).getAllByRole('option')).toHaveLength(2);
    fireEvent.change(picker, { target: { value: prior.id } });
    click('Sikeres');
    enter(successfulNotes, 'Elkészült.');
    click(save);
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(post.mock.calls[0][0]).toMatchObject({ existingAppointmentId: prior.id, expectedVersion: prior.rowVersion });
  });

  it.each([
    ['2026-03-29', '02:30', /óraátállítás/],
    ['2026-10-25', '02:30', /óraátállítás/],
    ['2026-12-14', '12:01', /már megtörtént/],
    ['2026-12-15', '', /már megtörtént/],
  ] as const)('blocks future or ambiguous local time %s %s', async (day, clock, warning) => {
    const { post } = await setup(open);
    click(newRecord);
    enter('Ellátás napja', day);
    if (clock) enter('Kezdés, ha ismert', clock);
    click('Sikeres');
    enter(successfulNotes, 'Kész.');
    expect(within(screen.getByRole('dialog')).getByRole('alert')).toHaveTextContent(warning);
    expect(button(save)).toBeDisabled();
    expect(post).not.toHaveBeenCalled();
  });

  it('round-trips Budapest time on both sides of daylight saving and across UTC midnight', () => {
    expect(appointmentInstant('2026-03-29', '01:59')).toBe('2026-03-29T00:59:00.000Z');
    expect(appointmentInstant('2026-03-29', '03:00')).toBe('2026-03-29T01:00:00.000Z');
    expect(appointmentInstant('2026-10-25', '03:00')).toBe('2026-10-25T02:00:00.000Z');
    expect(appointmentInstant('2026-07-14', '00:15')).toBe('2026-07-13T22:15:00.000Z');
  });
});

describe('Meglévő időpont hozzárendelése', () => {
  const available: PreviousAppointment = { ...prior, unassigned: true, linkVersion: '1292:42', workPhaseId: null, visitId: null, episodeId: null };
  const failed: PreviousAppointment = { ...available, id: 'failed', episodeId, documented: true,
    status: 'unsuccessful', unsuccessfulReason: 'Laborhiba', completionNotes: 'Második próba kell.' };
  const linkButton = 'Meglévő időpont hozzárendelése';
  const saveLink = 'Hozzárendelés';
  async function renderList(appointments: PreviousAppointment[], visits: PlannerVisit[] = [open], conflict = false) {
    const post = vi.fn(async (body: { existingAppointmentId: string }) => conflict
      ? Response.json({ error: 'Az időpont megváltozott.' }, { status: 409 })
      : Response.json({ appointmentId: body.existingAppointmentId }));
    const get = vi.fn(async () => Response.json({ clinicians: [{ id: clinicianId, name: 'Dr. Minta' }], appointments }));
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === historyUrl + '/link' && init?.method === 'POST') return post(JSON.parse(String(init.body)));
      if (url === historyUrl && !init?.method) return get();
      throw new Error('Váratlan kérés ' + url);
    }));
    const onSaved = vi.fn(), onLinked = vi.fn();
    render(<VisitPlanner visits={visits} patientName="Teszt" treatment="Pótlás"
      documentation={{ patientId: 'patient', episodeId, onSaved, onLinked }}
      loadSlots={async () => []} onEdit={vi.fn()} onBook={vi.fn()} />);
    await act(async () => {});
    return { post, get, onLinked, onSaved };
  }

  it('keeps the editor intact but excludes vacated placeholders from treatment progress', () => {
    const empty = { id: 'empty', seq: 1, label: null, daysOffset: 7, plannedDurationMinutes: null,
      appointmentId: null, appointmentStart: null, appointmentEnd: null, appointmentStatus: null };
    const { groups } = buildVisitGroups([], [empty, { ...empty, id: 'named', label: 'Konzultáció' },
      { ...empty, id: 'booked', appointmentId: prior.id }, { ...empty, id: 'planned', plannedDurationMinutes: 45 }]);
    expect(plannerGroups(groups).map(g => g.visit.id)).toEqual(['named', 'booked', 'planned']);
    expect(groups).toHaveLength(4);
  });

  it('only offers server-confirmed, unassigned appointments for this treatment', async () => {
    await renderList([prior, { ...available, episodeId: 'other' }, { ...available, status: 'cancelled_by_patient' },
      { ...available, status: 'no_show' }, { ...available, unassigned: false }, { ...available, linkVersion: undefined }]);
    expect(screen.queryByRole('button', { name: linkButton })).toBeNull();
  });

  it('links an open booking from an empty visit without posting a result or creating a duplicate', async () => {
    const placeholder = { ...available, visitId: 'empty-visit' };
    const { post, get, onLinked, onSaved } = await renderList([placeholder]);
    click(linkButton);
    expect(screen.getByRole('dialog')).toHaveTextContent('Dr. Minta');
    expect(screen.getByRole('dialog')).toHaveTextContent('Lezárandó');
    expect(post).not.toHaveBeenCalled();
    click(saveLink);
    await waitFor(() => expect(onLinked).toHaveBeenCalledTimes(1));
    expect(post.mock.calls[0][0]).toEqual({ episodeId, visitId, workPhaseId, existingAppointmentId: prior.id, expectedVersion: '1292:42' });
    expect(onSaved).not.toHaveBeenCalled();
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  });

  it('shows existing documentation, selects a different phase and preserves a booked retry', async () => {
    const retry = { ...overdue, id: 'later', actual: '2027-01-05T10:00:00Z', phase: { ...open.phase!, id: 'repeat' } };
    const { post, onLinked } = await renderList([available, failed], [open, retry]);
    click(linkButton);
    expect(button(saveLink)).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: /Sikertelen$/ }));
    expect(screen.getByRole('dialog')).toHaveTextContent('Laborhiba');
    expect(screen.getByRole('dialog')).toHaveTextContent('Második próba kell.');
    enter('Kezelési lépés', retry.id);
    expect(screen.getByRole('dialog')).toHaveTextContent('A későbbi foglalás változatlan');
    click(saveLink);
    await waitFor(() => expect(onLinked).toHaveBeenCalledTimes(1));
    expect(post.mock.calls[0][0]).toEqual({ episodeId, visitId: retry.id, workPhaseId: 'repeat',
      existingAppointmentId: failed.id, expectedVersion: '1292:42' });
  });

  it('never applies a completed outcome to an occupied step and surfaces a stale write', async () => {
    const { onLinked } = await renderList([{ ...available, status: 'completed', documented: true, completionNotes: 'Elkészült.' }],
      [overdue, { ...open, id: 'other', title: 'Másik' }], true);
    click(linkButton);
    expect(screen.getByRole('dialog')).toHaveTextContent('Elkészült.');
    expect(button(saveLink)).toBeDisabled();
    expect(screen.getAllByRole('option')).toHaveLength(2);
    enter('Kezelési lépés', 'other');
    click(saveLink);
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Az időpont megváltozott.'));
    expect(onLinked).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });
});
