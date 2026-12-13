import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { getCurrentUser } from '@/lib/auth';
import { QuickTaskForm } from '@/components/QuickTaskForm';
import { PatientQuickTaskBlock } from '@/components/PatientQuickTaskBlock';
import { TaskDelegateButton } from '@/components/TaskDelegateButton';

vi.mock('@/hooks/useUnsavedNavigation', () => ({ useUnsavedNavigation: vi.fn() }));
vi.mock('@/lib/auth', () => ({ getCurrentUser: vi.fn() }));

const me = { id: 'me', email: 'me@example.org', role: 'technikus' as const, intezmeny: ' Egység ' };
const users = [
  me,
  { id: 'one', email: 'test@example.org', doktorNeve: 'Őri Ábel', intezmeny: 'Egység' },
  { id: 'two', email: 'test2@example.org', doktorNeve: 'Szűcs Éva', intezmeny: 'Egység' },
  { id: 'three', email: 'test3@example.org', doktorNeve: 'Másik Anna', intezmeny: 'Másik egység' },
];
const request = vi.fn();
const onCreated = vi.fn();
const created = { id: 'new' };
const button = (name: string) => screen.getByRole('button', { name });
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const title = 'Feladat címe';
const due = 'Határidő (budapesti idő)';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-01-03T08:30:00Z'));
  vi.stubGlobal('fetch', request);
  request.mockImplementation(async (url: string) => {
    if (url === '/api/consilium/institution-users') return Response.json({ users });
    return Response.json({ success: true, task: created });
  });
  vi.mocked(getCurrentUser).mockResolvedValue(me);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.resetAllMocks();
});

it('creates a personal task by pressing Enter, without loading colleagues or submitting the patient form', async () => {
  const submitted = vi.fn();
  const { container } = render(<form onSubmit={submitted}><QuickTaskForm onCreated={onCreated} /></form>);
  expect(container.querySelectorAll('form')).toHaveLength(1);
  expect(container.querySelector('button:not([type="button"])')).toBeNull();
  expect(screen.queryByRole('checkbox')).toBeNull();
  expect(button('Magamnak').getAttribute('aria-pressed')).toBe('true');
  expect(button('Hozzáadás').hasAttribute('disabled')).toBe(true);
  type(title, '  Egyeztetés  ');
  expect(fireEvent.keyDown(screen.getByLabelText(title), { key: 'Enter' })).toBe(false);
  await waitFor(() => expect(onCreated).toHaveBeenCalledWith(created, false));
  expect(request).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledWith('/api/user-tasks', {
    method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'Egyeztetés' }),
  });
  expect(submitted).not.toHaveBeenCalled();
  expect((screen.getByLabelText(title) as HTMLInputElement).value).toBe('');
});

it.each([
  ['2026-01-07T00:15', '2026-01-06T23:15:00.000Z'],
  ['2026-07-07T00:15', '2026-07-06T22:15:00.000Z'],
])('sends date %s in Budapest time with the patient, details, and reminder options', async (value, iso) => {
  render(<QuickTaskForm patientId="pt" onCreated={onCreated} />);
  type(title, 'Rendelés');
  fireEvent.click(button('Leírás és határidő'));
  type('Leírás', '  Megjegyzés ');
  expect(screen.queryByRole('checkbox')).toBeNull();
  type(due, value);
  fireEvent.click(screen.getByLabelText('Push'));
  fireEvent.click(screen.getByLabelText('E-mail'));
  fireEvent.click(button('Leírás és határidő'));
  fireEvent.click(button('Hozzáadás'));
  await waitFor(() => expect(onCreated).toHaveBeenCalledWith(created, false));
  expect(JSON.parse(request.mock.calls[0][1].body)).toEqual({
    title: 'Rendelés', description: 'Megjegyzés', patientId: 'pt', dueAt: iso, remind: true, remindEmail: true,
  });
});

it.each([
  ['2026-01-03T08:30', 'jövőbeli'],
  ['2026-03-29T02:30', 'óraátállítás'],
  ['2026-10-25T02:30', 'óraátállítás'],
])('rejects invalid or past deadline %s without sending the task', (value, message) => {
  render(<QuickTaskForm />);
  type(title, 'Rendelés');
  fireEvent.click(button('Leírás és határidő'));
  type(due, value);
  fireEvent.click(button('Hozzáadás'));
  expect(screen.getByRole('alert').textContent).toContain(message);
  expect(request).not.toHaveBeenCalled();
});

it('clears reminder flags when removing a deadline and allows an explicit retry after a failed save', async () => {
  let finish!: (value: Response) => void;
  request.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const onBusyChange = vi.fn();
  render(<QuickTaskForm onCreated={onCreated} onBusyChange={onBusyChange} />);
  type(title, 'Egyeztetés');
  fireEvent.click(button('Leírás és határidő'));
  type(due, '2026-01-07T12:05');
  fireEvent.click(screen.getByLabelText('Push'));
  type(due, '');
  fireEvent.click(button('Hozzáadás'));
  fireEvent.click(button('Mentés…'));
  expect(request).toHaveBeenCalledTimes(1);
  expect(onBusyChange).toHaveBeenLastCalledWith(true);
  await act(async () => finish(new Response(null, { status: 503 })));
  expect(onBusyChange).toHaveBeenLastCalledWith(false);
  expect(screen.getByRole('alert')).toBeTruthy();
  expect(onCreated).not.toHaveBeenCalled();
  fireEvent.click(button('Hozzáadás'));
  await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
  expect(JSON.parse(request.mock.calls[1][1].body)).toEqual({ title: 'Egyeztetés' });
});

it('filters to other eligible staff, searches without accents, and uses keyboard selection before sending', async () => {
  render(<QuickTaskForm patientId="pt" onCreated={onCreated} />);
  type(title, 'Egyeztetés');
  fireEvent.click(button('Kollégának'));
  expect(button('Feladat küldése').hasAttribute('disabled')).toBe(true);
  expect(await screen.findAllByRole('option')).toHaveLength(2);
  expect(screen.queryByText('Másik Anna')).toBeNull();
  const field = screen.getByRole('combobox', { name: 'Felelős' });
  fireEvent.change(field, { target: { value: 'szucs' } });
  expect(screen.getByRole('option').textContent).toContain('Szűcs Éva');
  fireEvent.keyDown(field, { key: 'ArrowDown' });
  expect(field.getAttribute('aria-activedescendant')).toBe(screen.getByRole('option').id);
  expect(fireEvent.keyDown(field, { key: 'Enter' })).toBe(false);
  expect(request).toHaveBeenCalledTimes(1);
  fireEvent.click(button('Feladat küldése'));
  await waitFor(() => expect(onCreated).toHaveBeenCalledWith(created, true));
  expect(JSON.parse(request.mock.calls[1][1].body)).toEqual({ title: 'Egyeztetés', patientId: 'pt', assigneeUserId: 'two' });
  expect(button('Magamnak').getAttribute('aria-pressed')).toBe('true');
});

it('lets an admin select another institution, correct the choice and switch back to self', async () => {
  vi.mocked(getCurrentUser).mockResolvedValue({ ...me, role: 'admin' });
  render(<QuickTaskForm onCreated={onCreated} />);
  type(title, 'Rendelés');
  fireEvent.click(button('Kollégának'));
  fireEvent.click(await screen.findByText('Másik Anna'));
  fireEvent.click(screen.getByRole('button', { name: /Másik kolléga/ }));
  expect(button('Feladat küldése').hasAttribute('disabled')).toBe(true);
  fireEvent.click(screen.getByText('Őri Ábel'));
  fireEvent.click(button('Magamnak'));
  fireEvent.click(button('Hozzáadás'));
  await waitFor(() => expect(onCreated).toHaveBeenCalledWith(created, false));
  expect(JSON.parse(request.mock.calls[1][1].body)).toEqual({ title: 'Rendelés' });
});

it('distinguishes a failed directory, an empty directory and no matches, and cancels without sending', async () => {
  request.mockRejectedValueOnce(new Error()).mockResolvedValueOnce(Response.json({ users: [me] }));
  const changed = vi.fn();
  const delegated = vi.fn();
  render(<TaskDelegateButton taskId="task" onDelegated={delegated} onOpenChange={changed} />);
  fireEvent.click(button('Átadás'));
  expect(changed).toHaveBeenLastCalledWith(true);
  expect(screen.getByText('Névsor betöltése…')).toBeTruthy();
  await screen.findByRole('alert');
  fireEvent.click(button('Újrapróbálás'));
  await screen.findByText('Nincs választható kolléga.');
  fireEvent.click(button('Újrapróbálás'));
  await screen.findByText('Őri Ábel');
  type('Felelős', 'nincstalalat');
  expect(screen.getByText('Nincs találat.')).toBeTruthy();
  fireEvent.click(button('Mégse'));
  expect(changed).toHaveBeenLastCalledWith(false);
  expect(request).toHaveBeenCalledTimes(3);
  expect(delegated).not.toHaveBeenCalled();
});

it('keeps the recipient after a failed handoff and prevents duplicate submission while awaiting confirmation', async () => {
  const delegated = vi.fn();
  const { rerender } = render(<TaskDelegateButton taskId="a/b" onDelegated={delegated} disabled />);
  fireEvent.click(button('Átadás'));
  expect(request).not.toHaveBeenCalled();
  rerender(<TaskDelegateButton taskId="a/b" onDelegated={delegated} />);
  fireEvent.click(button('Átadás'));
  fireEvent.click(await screen.findByText('Őri Ábel'));
  request.mockResolvedValueOnce(new Response(null, { status: 503 }));
  fireEvent.click(button('Átadás'));
  await screen.findByRole('alert');
  expect(delegated).not.toHaveBeenCalled();
  fireEvent.click(button('Átadás'));
  fireEvent.click(button('Átadás…'));
  await waitFor(() => expect(delegated).toHaveBeenCalledTimes(1));
  expect(request).toHaveBeenCalledTimes(3);
  expect(request).toHaveBeenLastCalledWith('/api/user-tasks/a%2Fb/delegate', {
    method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ assigneeUserId: 'one' }),
  });
});

it('opens only own tasks, clears drafts and stale requests when changing patients, and refreshes on creation', async () => {
  let finish!: (value: Response) => void;
  const tasks = [
    { id: 'a/b', title: 'Saját', assigneeUserId: 'me', dueAt: '2026-01-03T07:00:00Z' },
    { id: 'other', title: 'Kollégáé', assigneeUserId: 'one', assigneeName: 'Őri Ábel' },
  ];
  request.mockResolvedValueOnce(Response.json({ tasks }))
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce(Response.json({ tasks: [] }))
    .mockResolvedValueOnce(Response.json({ task: created }))
    .mockResolvedValueOnce(Response.json({ tasks: [{ id: 'new', title: 'Ellenőrzés', assigneeUserId: 'me' }] }));

  const { rerender } = render(<PatientQuickTaskBlock patientId="a" />);
  expect((await screen.findByRole('link')).getAttribute('href')).toBe('/tasks?taskId=a%2Fb');
  expect(screen.getByText(/Lejárt/).textContent).toContain('08:00');
  expect(screen.getByText(/Őri Ábel/)).toBeTruthy();
  fireEvent.click(button('Új feladat'));
  type(title, 'Régi beteg');
  rerender(<PatientQuickTaskBlock patientId="b" />);
  expect(screen.queryByText('Saját')).toBeNull();
  rerender(<PatientQuickTaskBlock patientId="c" />);
  await screen.findByText('Nincs nyitott feladat.');
  await act(async () => finish(Response.json({ tasks })));
  expect(screen.queryByRole('link')).toBeNull();
  fireEvent.click(button('Új feladat'));
  expect((screen.getByLabelText(title) as HTMLInputElement).value).toBe('');
  type(title, 'Ellenőrzés');
  const changed = vi.fn();
  window.addEventListener('staff-tasks-changed', changed, { once: true });
  fireEvent.click(button('Hozzáadás'));
  await screen.findByText('Ellenőrzés');
  expect(changed).toHaveBeenCalledTimes(1);
  expect(JSON.parse(request.mock.calls[3][1].body)).toEqual({ title: 'Ellenőrzés', patientId: 'c' });
  expect(request.mock.calls[4][0]).toBe('/api/patients/c/tasks');
});

it('shows a retry for an unavailable patient list and withholds controls on denied access', async () => {
  request.mockRejectedValueOnce(new Error()).mockResolvedValueOnce(new Response(null, { status: 403 }));
  render(<PatientQuickTaskBlock patientId="pt" />);
  await screen.findByRole('alert');
  expect(screen.queryByText('Nincs nyitott feladat.')).toBeNull();
  fireEvent.click(button('Újrapróbálás'));
  await screen.findByText('A beteg feladatai nem érhetők el.');
  expect(screen.queryByRole('button', { name: 'Új feladat' })).toBeNull();
});
