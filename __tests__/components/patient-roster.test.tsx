import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import PatientsPage from '@/app/patients/page';
import type { Patient } from '@/lib/types';

const mocks = vi.hoisted(() => ({ confirm: vi.fn(), showToast: vi.fn(), search: vi.fn(), router: { replace: vi.fn() } }));
vi.mock('next/navigation', () => ({ useRouter: () => mocks.router }));
vi.mock('@/lib/auth', () => ({ getCurrentUser: async () => ({ role: 'admin' }) }));
vi.mock('@/lib/storage', () => ({ searchPatients: mocks.search }));
vi.mock('@/contexts/ToastContext', () => ({ useToast: () => mocks }));
vi.mock('@/components/layout/AppShell', () => ({ AppShell: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock('@/components/PatientList', () => ({
  PatientList: ({ patients, onDelete, onSort }: {
    patients: Patient[]; onDelete: (patient: Patient) => void; onSort: (field: string) => void;
  }) => <>
    <button onClick={() => onDelete(patients[0])}>Beteg törlése</button>
    <button onClick={() => onSort('idopont')}>Következő időpont</button>
  </>,
}));

beforeEach(() => {
  mocks.search.mockResolvedValue({
    patients: [{ id: 'test', nev: 'Teszt', taj: '123-456-789', szuletesiDatum: '1999-12-14' }], total: 26,
  });
  mocks.confirm.mockResolvedValue(false);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); window.localStorage.clear(); });

it.each([0, 1, 3])('identifies the patient and all %d appointments before deletion', async count => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ count })));
  render(<PatientsPage />);
  fireEvent.click(await screen.findByText('Beteg törlése'));
  await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
  const [message, options] = mocks.confirm.mock.calls[0];
  expect(options.type).toBe('danger');
  expect(message).toContain('Teszt');
  expect(message).toContain('123-456-789');
  expect(message).toContain(count + ' hozzá tartozó időpont');
  expect(message).toContain('nem vonható vissza');
  expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false);
});

it('offers a retry instead of presenting a destructive action with unknown scope', async () => {
  let checks = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (!url.endsWith('/has-appointments')) return Response.json({});
    return ++checks === 1 ? new Response(null, { status: 500 }) : Response.json({ count: 3 });
  }));
  mocks.confirm.mockResolvedValueOnce(true);
  render(<PatientsPage />);
  fireEvent.click(await screen.findByText('Beteg törlése'));
  await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(2));
  expect(mocks.confirm.mock.calls[0][1].confirmText).toBe('Újrapróbálás');
  expect(mocks.confirm.mock.calls[1][0]).toContain('3 hozzá tartozó időpont');
  expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false);
});

it('resets to the first page when sorting a second page by appointment', async () => {
  vi.stubGlobal('fetch', vi.fn());
  render(<PatientsPage />);
  fireEvent.click(await screen.findByText('Következő'));
  await waitFor(() => expect(mocks.search.mock.calls.at(-1)?.[1]).toMatchObject({ offset: 25 }));
  fireEvent.click(await screen.findByText('Következő időpont'));
  await waitFor(() => expect(mocks.search.mock.calls.at(-1)?.[1]).toMatchObject({ sort: 'idopont', offset: 0 }));
});
