import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { FlowDeviceForm } from '@/components/treatment-flow/FlowDeviceForm';
import { ProsthesisLifecycle } from '@/components/prosthesis-lifecycle/ProsthesisLifecycle';
import { PatientEpisodeWorkspace } from '@/components/episode-overview/PatientEpisodeWorkspace';

const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('next/link', () => ({
  default: ({ children, prefetch, ...props }: any) => <a {...props}>{children}</a>,
}));
vi.mock('@/contexts/StaffUserContext', () => ({ useStaffUser: () => ({role:'admin'}) }));
vi.mock('@/lib/auth', () => ({ getCurrentUser: async () => ({ role: 'admin' }) }));
vi.mock('@/contexts/ToastContext', () => ({ useToast: () => ({ confirm: vi.fn(), showToast: vi.fn() }) }));
vi.mock('@/components/PatientHeaderBar', () => ({ PatientHeaderBar: () => null }));
vi.mock('@/components/EpisodeProviderControl', () => ({ EpisodeProviderControl: () => null }));
vi.mock('@/components/EpisodeTreatmentPlanEditor', () => ({ EpisodeTreatmentPlanEditor: () => null }));

const patientId = crypto.randomUUID();
const closed = crypto.randomUUID();
const current = crypto.randomUUID();
const parallel = crypto.randomUUID();
const device = crypto.randomUUID();
const previous = crypto.randomUUID();
const pending = crypto.randomUUID();
const episodes = [
  { id: closed, status: 'closed', caseTitle: 'Régi epizód', openedAt: '2026-01-01' },
  { id: current, status: 'open', caseTitle: 'Mostani javítás', openedAt: '2026-02-01' },
];
const common = { prosthesis_id: device, documents: [], laboratory_tasks: [] };
const failed = 'A javítás nem teljesült · Egyéb · Megszakított kezelés';
const workspace = {
  episodes,
  prostheses: [
    { id: device, label: 'Felső lemez', jaw: 'felso', episode_id: closed, prosthesis_type: 'removable' },
  ],
  repairs: [
    { ...common, id: previous, episode_id: closed, reason: 'Korábbi sérülés' },
    { ...common, id: pending, episode_id: current, reason: 'Újabb törés' },
  ],
  closures: [
    {
      episode_id: closed,
      outcome: 'failed',
      goal_outcomes: [
        {
          kind: 'repair',
          id: previous,
          label: 'Korábbi sérülés',
          fulfilled: false,
          reason: 'other',
          detail: 'Megszakított kezelés',
        },
      ],
    },
  ],
  work: [
    {
      id: 'phase',
      episode_id: closed,
      repair_case_id: previous,
      custom_label: 'Régi munka',
      prosthesis_ids: [device],
      requires_phase_ids: [],
    },
  ],
  events: [],
  states: [],
  episodePlans: [],
  conflicts: [],
  closureReview: [],
  legacyEncounters: [],
  financingEvents: [],
  documents: [],
  appointments: [],
  tasks: [],
  pathways: [],
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('historical repair and later repair of the same device', () => {
  it.each([
    { active: true, message: 'A javítást új célként hozzáadjuk az aktív kezelés tervéhez.' },
    { active: false, message: 'Nincs aktív kezelés. A javítás önálló epizódot indít.' },
  ])('explains where the new repair will go (active episode: $active)', async ({ active, message }) => {
    const body = {
      ...workspace,
      episodes: active ? episodes : [episodes[0]],
      prostheses: [{ ...workspace.prostheses[0], delivery_date: '2026-01-03' }],
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json(body)),
    );
    render(<ProsthesisLifecycle patientId={patientId} selectedEpisodeId={closed} embedded canPlan onPlan={router.push} />);
    const tasks = within(await screen.findByRole('region', { name: 'Gyakori feladatok' }));
    fireEvent.click(tasks.getByRole('button', { name: /Javítás indítása/ }));
    expect(router.push).toHaveBeenCalledWith(`/patients/${patientId}/planner?action=repair`);
    expect(screen.queryByRole('form', { name: 'Javítás indítása' })).toBeNull();
    render(<FlowDeviceForm patientId={patientId} episodeId={active?current:undefined} action="repair" searchParams={{}} onClose={vi.fn()} />);
    const form = await screen.findByRole('form', { name: 'Javítás indítása' });
    expect(form.textContent).toContain(message);
    expect(form.textContent).not.toContain('A javítás saját kezelést indít');
  });

  it('shows the signed failure reason on the episode itself', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        Response.json(
          url.endsWith('/episodes')
            ? { episodes }
            : url.endsWith('/prosthesis-lifecycle')
              ? workspace
              : { patient: { id: patientId } },
        ),
      ),
    );
    render(<PatientEpisodeWorkspace patientId={patientId} initialEpisodeId={closed} />);
    fireEvent.click(await screen.findByText(/A kezelés részletei/));
    const section = within(screen.getByRole('region', { name: 'A kezeléshez tartozó fogpótlások' }));
    expect(section.getByText(failed)).toBeTruthy();
    expect(section.queryByText('Folyamatban')).toBeNull();
    expect(section.queryByRole('button', { name: 'Javítás eredménye' })).toBeNull();
  });

  it('keeps the previous repair and its work read-only, targeting the right open episode when two exist', async () => {
    const body = {
      ...workspace,
      episodes: [...episodes, { id: parallel, status: 'open', caseTitle: 'Régi párhuzamos' }],
    };
    const save = vi.fn();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        if (init?.method !== 'POST') return Response.json(body);
        save(JSON.parse(String(init.body)));
        return Response.json({ id: pending });
      }),
    );
    render(<ProsthesisLifecycle patientId={patientId} selectedEpisodeId={parallel} embedded canPlan onPlan={router.push} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Ellátások' }));
    expect(screen.getByText('Régi munka')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Kapcsolatok szerkesztése' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Javítások' }));
    const history = within(screen.getByText(failed).closest('article')!);
    expect(history.queryAllByRole('button')).toHaveLength(0);
    expect(history.getByRole('link').getAttribute('href')).toContain(closed);
    const active = within(screen.getByText('Javítás folyamatban').closest('article')!);
    expect(active.getAllByRole('button')).toHaveLength(3);
    fireEvent.click(active.getByRole('button',{name:'Javítási munkafázis'}));
    expect(router.push).toHaveBeenCalledWith(`/patients/${patientId}/planner?episodeId=${current}&action=work&repairCaseId=${pending}`);
    fireEvent.click(active.getByRole('button', { name: 'Lezárás eredménnyel' }));
    const form = within(await screen.findByRole('form', { name: 'Javítás lezárása' }));
    const episode = form.getByLabelText('Melyik aktív kezeléshez tartozik?') as HTMLSelectElement;
    const repair = form.getByLabelText('Javítási ügy') as HTMLSelectElement;
    expect(episode.value).toBe(current);
    expect(repair.value).toBe(pending);
    fireEvent.change(episode, { target: { value: parallel } });
    expect(repair.value).toBe('');
    fireEvent.change(episode, { target: { value: current } });
    expect(repair.value).toBe('');
    fireEvent.change(repair, { target: { value: pending } });
    fireEvent.change(form.getByLabelText('Eredmény és lezárás'), { target: { value: 'Rendben' } });
    fireEvent.change(form.getByLabelText('Mi alapján rögzíted?'), { target: { value: 'Vizit' } });
    fireEvent.click(form.getByRole('button', { name: 'Adatok ellenőrzése' }));
    expect(form.getByText('Javítás · Újabb törés')).toBeTruthy();
    fireEvent.click(form.getByRole('button', { name: 'Mentés a kartonba' }));
    await screen.findByText('Az ellátási adatokat elmentettük.');
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'repair_result',
        repairCaseId: pending,
        episodeId: current,
        result: 'Rendben',
      }),
    );
  });
});
