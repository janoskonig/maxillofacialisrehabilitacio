import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import PatientViewPage from '@/app/patients/[id]/view/page';

const page = vi.hoisted(() => ({
  router: { push: vi.fn(), replace: vi.fn() },
  query: new URLSearchParams(),
  overview: vi.fn(),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => page.router,
  useParams: () => ({ id: 'test-patient' }),
  useSearchParams: () => page.query,
}));
vi.mock('@/lib/auth', () => ({
  getCurrentUser: async () => ({ id: 'test-user', role: 'fogpótlástanász', intezmeny: 'Minta' }),
}));
vi.mock('@/components/layout/AppShell', () => ({
  AppShell: ({ authenticatedUser, children }: { authenticatedUser: { id: string }; children: ReactNode }) =>
    <main data-user={authenticatedUser.id}>{children}</main>,
}));
vi.mock('@/components/PatientHeaderBar', () => ({
  PatientHeaderBar: ({ currentStage }: { currentStage?: { stage: string } }) =>
    <span>{currentStage?.stage}</span>,
}));
vi.mock('@/components/PatientTabsNav', () => ({ PatientTabsNav: () => null }));
vi.mock('@/components/PatientOverviewTab', () => ({
  PatientOverviewTab: () => { page.overview(); return <p>Kartonadatok</p>; },
}));
vi.mock('@/components/PatientForm', () => ({
  PatientForm: () => <input aria-label="Próbaűrlap" />,
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  page.query = new URLSearchParams();
});

it('az áthelyezett vizitnél csak a régi időpontot húzza át, a naptárban az új napot nyitja', async () => {
  page.query.set('appointmentId', 'test-visit');
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url === '/api/patients/test-patient') return Response.json({ patient: { id: 'test-patient' } });
    if (url === '/api/patients/test-patient/stages') return Response.json({ timeline: {} });
    if (url.startsWith('/api/appointments?')) return Response.json({ appointments: [{
      id: 'test-visit', patientId: 'test-patient', startTime: '2026-11-03T08:30:00Z',
      previousStartTime: '2026-11-02T07:00:00Z',
    }] });
    throw new Error('Váratlan kérés: ' + url);
  }));
  render(<PatientViewPage />);
  const link = await screen.findByRole('link', { name: /Időpont ·/ });
  expect(link.querySelector('s')?.textContent).toContain('08:00');
  expect(link.textContent).toMatch(/08:00.*09:30/);
  expect(link.getAttribute('href')).toBe('/calendar?view=day&date=2026-11-03&appointmentId=test-visit');
});

function renderWithPendingStage() {
  let resolveStage!: (response: Response) => void;
  const stage = new Promise<Response>(resolve => { resolveStage = resolve; });
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url === '/api/patients/test-patient/stages') return stage;
    if (url === '/api/patients/test-patient') return Response.json({ patient: { id: 'test-patient' } });
    throw new Error('Váratlan kérés: ' + url);
  }));
  render(<PatientViewPage />);
  return () => resolveStage(Response.json({ timeline: { currentStage: { stage: 'Próbastádium' } } }));
}

it('a jogosult felhasználó a stádium válasza előtt is látja a kartont', async () => {
  const finish = renderWithPendingStage();
  await screen.findByText('Kartonadatok');
  expect(screen.getByRole('main').getAttribute('data-user')).toBe('test-user');
  expect(screen.queryByText('Próbastádium')).toBeNull();
  finish();
  await screen.findByText('Próbastádium');
});

it('a késői stádiumválasz megőrzi a közvetlenül megnyitott törzsadatűrlap piszkozatát', async () => {
  page.query.set('tab', 'torzsadatok');
  const finish = renderWithPendingStage();
  const input = await screen.findByLabelText('Próbaűrlap');
  fireEvent.change(input, { target: { value: 'Piszkozat' } });
  finish();
  await screen.findByText('Próbastádium');
  expect(screen.getByDisplayValue('Piszkozat')).toBe(input);
  expect(page.overview).not.toHaveBeenCalled();
});

it('megtagadott hozzáférés esetén sem a stádiumot, sem az időpontot nem kéri le', async () => {
  page.query.set('appointmentId', 'test-visit');
  const fetch = vi.fn(async () => new Response(null, { status: 403 }));
  vi.stubGlobal('fetch', fetch);
  render(<PatientViewPage />);
  await waitFor(() => expect(page.router.push).toHaveBeenCalledWith('/patients'));
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('main')).toBeNull();
});
