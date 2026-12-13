import '@testing-library/jest-dom/vitest';
import type { ReactNode } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import TaskOverviewPage from '@/app/tasks/overview/page';
import type { TaskOverviewRow } from '@/lib/task-overview';

const mocks = vi.hoisted(() => ({ user: vi.fn(), router: { replace: vi.fn() }, fetch: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => mocks.router }));
vi.mock('@/lib/auth', () => ({ getCurrentUser: mocks.user }));
vi.mock('@/components/layout/AppShell', () => ({
  AppShell: ({ actions, children }: { actions: ReactNode; children: ReactNode }) => <main>{actions}{children}</main>,
}));

const openTask: TaskOverviewRow = {
  id: 'one', title: 'Telefonálás', taskType: 'manual', status: 'open', description: 'Teljes leírás',
  createdAt: '2026-07-01T10:00:00Z', completedAt: null, dueAt: '2026-07-02T22:30:00Z', overdue: true,
  patientId: 'patient', patientName: 'Példa Áron', creatorEmail: 'creator@example.org', creatorName: null,
  assigneeUserId: 'anna', assigneeName: 'Kovács Anna', assigneeEmail: 'staff@example.org', assigneeInstitution: null,
};

const tasks: TaskOverviewRow[] = [
  openTask,
  { ...openTask, id: 'two', title: 'Vizit', patientId: null, patientName: null, dueAt: '2026-07-10T12:00:00Z', overdue: false },
  { ...openTask, id: 'three', title: 'Ellenőrzés', assigneeUserId: 'bela', assigneeName: null, assigneeEmail: 'bela@example.org', dueAt: null, overdue: false },
  { ...openTask, id: 'four', title: 'Konzílium', assigneeUserId: 'eve', assigneeName: 'Példa Éva', assigneeEmail: 'eve@example.org',
    status: 'done', completedAt: '2026-07-03T08:30:00Z', overdue: false },
];

function respond(rows = tasks) {
  return Response.json({ tasks: rows }, { headers: { Date: 'Fri, 03 Jul 2026 12:00:00 GMT' } });
}

beforeEach(() => {
  mocks.user.mockResolvedValue({ role: 'admin' });
  vi.stubGlobal('fetch', mocks.fetch);
  mocks.fetch.mockImplementation(() => Promise.resolve(respond()));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.resetAllMocks(); });

describe('Vezetői feladatlista', () => {
  it('only requests the overview for admins and redirects unauthenticated visitors', async () => {
    mocks.user.mockResolvedValueOnce({ role: 'technikus' }).mockResolvedValueOnce(null);
    const page = render(<TaskOverviewPage />);
    expect(await screen.findByText(/Nincs jogosultságod/)).toBeInTheDocument();
    page.unmount();
    render(<TaskOverviewPage />);
    await waitFor(() => expect(mocks.router.replace).toHaveBeenCalledWith('/login'));
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it('keeps unscheduled work, shows Budapest times, all navigation links and full task details', async () => {
    render(<TaskOverviewPage />);
    expect(await screen.findByText('Telefonálás')).toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(3);
    expect(screen.getByText('Nincs határidő')).toBeInTheDocument();
    expect(screen.getByText(/00:30/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Feladataim' })).toHaveAttribute('href', '/tasks');
    expect(screen.getByRole('link', { name: 'Adathiány' })).toHaveAttribute('href', '/tasks/overview/data-completeness');
    expect(screen.getByRole('link', { name: 'Delegált betegek' })).toHaveAttribute('href', '/tasks/overview/delegalt-betegek');
    expect(screen.getAllByRole('link', { name: /Példa Áron/ })[0]).toHaveAttribute('href', '/patients/patient/view#section-adminisztracio');
    fireEvent.click(screen.getByRole('button', { name: /Telefonálás/ }));
    expect(screen.getByText('Teljes leírás')).toBeInTheDocument();
    expect(screen.getByText(/creator@example.org/)).toBeInTheDocument();
  });

  it('filters a single snapshot, counts overdue and seven-day deadlines, and includes completed-only assignees', async () => {
    render(<TaskOverviewPage />);
    fireEvent.click(await screen.findByRole('button', { name: /^Lejárt, 1/ }));
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    expect(screen.getByText('Telefonálás')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^7 nap, 1/ }));
    expect(screen.getByText('Vizit')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Lezárt, 1.*30 nap/ }));
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'eve' } });
    expect(screen.getByRole('combobox')).toHaveValue('eve');
    expect(screen.getByText('Konzílium')).toBeInTheDocument();
    expect(screen.getByText(/10:30/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Mind, 1/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Szűrés törlése' }));
    expect(screen.getAllByRole('listitem')).toHaveLength(4);
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    expect(mocks.fetch).toHaveBeenCalledWith('/api/tasks/overview?status=all', expect.objectContaining({ credentials: 'include' }));
  });

  it('searches names without accents and email addresses, and clears a stale assignee on refresh', async () => {
    render(<TaskOverviewPage />);
    const search = await screen.findByRole('searchbox');
    fireEvent.change(search, { target: { value: 'kovacs' } });
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    fireEvent.change(search, { target: { value: 'staff@example.org' } });
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    fireEvent.change(search, { target: { value: 'pelda aron' } });
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'bela' } });
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    expect(screen.getByText('Ellenőrzés')).toBeInTheDocument();
    mocks.fetch.mockResolvedValueOnce(respond([openTask]));
    fireEvent.click(screen.getByRole('button', { name: 'Feladatok frissítése' }));
    expect(await screen.findByText('Telefonálás')).toBeInTheDocument();
    expect(screen.getByRole('combobox')).toHaveValue('');
  });

  it('searches past the first batch and lets the user reveal every task', async () => {
    const many = Array.from({ length: 41 }, (_, index) => ({ ...openTask, id: String(index), title: 'Feladat ' + index }));
    mocks.fetch.mockResolvedValueOnce(respond(many));
    render(<TaskOverviewPage />);
    const search = await screen.findByRole('searchbox');
    expect(screen.getAllByRole('listitem')).toHaveLength(40);
    fireEvent.change(search, { target: { value: '40 kovacs' } });
    expect(screen.getByText('Feladat 40')).toBeInTheDocument();
    fireEvent.change(search, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: /További feladatok/ }));
    expect(screen.getAllByRole('listitem')).toHaveLength(41);
  });

  it('distinguishes a failed request from an empty list and allows retry', async () => {
    mocks.fetch.mockResolvedValueOnce(new Response(null, { status: 500 }));
    render(<TaskOverviewPage />);
    expect(await screen.findByRole('alert')).toHaveTextContent('nem sikerült betölteni');
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Újrapróbálás' }));
    expect(await screen.findByText('Telefonálás')).toBeInTheDocument();
  });
});
