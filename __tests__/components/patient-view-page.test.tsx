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
  AppShell: ({ authenticatedUser, children, actions }: { authenticatedUser: { id: string }; children: ReactNode; actions: ReactNode }) =>
    <main data-user={authenticatedUser.id}>{actions}{children}</main>,
}));
vi.mock('@/components/PatientHeaderBar', () => ({
  PatientHeaderBar: ({ currentStage, onGoToScheduling }: { currentStage?: { stage: string }; onGoToScheduling?: (ep: string, phase: string) => void }) =>
    <><span>{currentStage?.stage}</span><button onClick={() => onGoToScheduling?.('episode-1','phase-2')}>Következő lépés</button></>,
}));
vi.mock('@/components/PatientTabsNav', () => ({ PatientTabsNav: () => null }));
vi.mock('@/components/PatientOverviewTab', () => ({
  PatientOverviewTab: ({ boardControls }: { boardControls?: ReactNode }) => { page.overview(); return <>{boardControls}<p>Kartonadatok</p></>; },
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
  expect(screen.queryByRole('button', { name: 'Kezeléstervező' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Szerkesztés' })).toBeNull();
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

it('a karton az aktív kezelést, a következő lépés a konkrét munkafázist nyitja meg a tervezőben', async () => {
  page.query.set('episodeId', 'episode-1');
  const finish = renderWithPendingStage();
  fireEvent.click(await screen.findByRole('button', { name: 'Kezeléstervező' }));
  await waitFor(() => expect(page.router.push).toHaveBeenCalledWith('/patients/test-patient/planner?episodeId=episode-1'));
  fireEvent.click(screen.getByRole('button', { name: 'Következő lépés' }));
  await waitFor(() => expect(page.router.push).toHaveBeenCalledWith('/patients/test-patient/planner?episodeId=episode-1&workPhaseId=phase-2'));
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

it.each(['anamnezis','betegvizsgalat','beutalo','fogazat'])('a régi %s hivatkozás a kijelölt epizód vizsgálatát indítja', async tab => {
  page.query.set('tab',tab);
  page.query.set('episodeId','episode-1');
  const finish = renderWithPendingStage();
  await waitFor(() => expect(page.router.replace).toHaveBeenCalledWith(
    '/patients/test-patient/episodes?episodeId=episode-1&newReview=1#adatfelulvizsgalat',
  ));
  finish();
  await screen.findByText('Próbastádium');
});

it('az OHIP-hivatkozás megőrzi az epizódot és a mérési pontot', async () => {
  page.query.set('tab', 'ohip14');
  page.query.set('episodeId', 'episode-1');
  page.query.set('timepoint', 'T2');
  const finish = renderWithPendingStage();
  await waitFor(() => expect(page.router.replace).toHaveBeenCalledWith(
    '/patients/test-patient/anamnesis?episodeId=episode-1&timepoint=T2#section-ohip14',
  ));
  finish();
  await screen.findByText('Próbastádium');
});

it('a megőrzött vizsgálatra mutató hivatkozás nem hoz létre új vizsgálatot', async () => {
  page.query.set('tab','anamnezis');
  page.query.set('episodeId','episode-1');
  page.query.set('clinicalReviewId','review-2');
  const finish = renderWithPendingStage();
  await waitFor(() => expect(page.router.replace).toHaveBeenCalledWith(
    '/patients/test-patient/anamnesis?episodeId=episode-1&clinicalReviewId=review-2#adatfelulvizsgalat',
  ));
  finish();
  await screen.findByText('Próbastádium');
});

it('a szerkesztési mód a kiválasztott epizódot és beteget megtartva nyitja meg a törzsadatokat', async () => {
  page.query.set('episodeId', 'episode-1');
  const finish = renderWithPendingStage();
  fireEvent.click(await screen.findByRole('button', { name: 'Szerkesztés' }));
  await waitFor(() => expect(page.router.push).toHaveBeenCalledWith(
    '/patients/test-patient/view?edit=1&tab=torzsadatok&episodeId=episode-1',
  ));
  finish();
  await screen.findByText('Próbastádium');
});
