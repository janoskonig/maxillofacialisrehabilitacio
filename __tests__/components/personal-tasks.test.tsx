import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import Tasks from '@/app/tasks/page';
import { groupTasks, taskGroup, taskTime, type PersonalTask } from '@/lib/task-list';

const { router } = vi.hoisted(() => ({ router: { replace: vi.fn() } }));
let params = new URLSearchParams();
vi.mock('next/navigation', () => ({ useSearchParams: () => params, useRouter: () => router }));
vi.mock('@/hooks/useUnsavedNavigation', () => ({ useUnsavedNavigation: vi.fn() }));
vi.mock('@/lib/auth', () => ({ getCurrentUser: async () => ({ id: 'me', role: 'technikus' }) }));
vi.mock('@/components/layout/AppShell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }));
const now = Date.parse('2026-03-29T00:00:00Z');
const sample: PersonalTask = {
  id: 't1', patientId: 'patient', patientName: 'Minta Ágnes', taskType: 'meeting_action',
  title: 'Próba egyeztetése', description: 'Külön kérés', createdAt: '2026-03-22T00:00:00Z',
  metadata: { source: 'work_phase', presentationPath: '//example.test/external' },
};
const dated = (dueAt: string) => ({ ...sample, dueAt });
const request = vi.fn();

beforeEach(() => {
  params = new URLSearchParams();
  vi.stubGlobal('fetch', request);
  request.mockImplementation(async (url: string) => url === '/api/user-tasks'
    ? Response.json({tasks: [sample, {id:'t2', title:'Másik', taskType:'manual', createdAt:sample.createdAt}]})
    : Response.json({success:true}));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); localStorage.clear(); });

describe('personal tasks', () => {
  it.each([
    { episodeId: '4bf254e8-53b7-4e31-b32c-ae467574dacc', timepoint: 'T2', valid: true },
    { episodeId: undefined, timepoint: 'T2', valid: false },
    { episodeId: 'not-an-episode', timepoint: 'T2', valid: false },
    { episodeId: '4bf254e8-53b7-4e31-b32c-ae467574dacc', timepoint: 'T8', valid: false },
  ])('links an OHIP escalation only to its own episode and timepoint ($episodeId, $timepoint)', async ({episodeId, timepoint, valid}) => {
    request.mockResolvedValueOnce(Response.json({ tasks: [{
      ...sample, viewedAt: sample.createdAt, taskType: 'missing_data', metadata: { source: 'ohip_escalation', episodeId, timepoint },
    }] }));
    render(<Tasks />);
    fireEvent.click(await screen.findByText(sample.title));
    const link = screen.queryByRole('link', {name: /OHIP-14/});
    if (valid) expect(link).toHaveAttribute('href', '/patients/patient/anamnesis?episodeId=' + episodeId + '&timepoint=T2#section-ohip14');
    else expect(link).toBeNull();
  });

  it('uses the clinic day at DST boundaries and the precise deadline earlier today', () => {
    expect(taskGroup(dated('2026-03-28T23:59:00Z'), now)).toBe('late');
    expect(taskGroup(dated('2026-03-29T21:59:00Z'), now)).toBe('today');
    expect(taskGroup(dated('2026-03-29T22:00:00Z'), now)).toBe('future');
    expect(taskTime('2026-03-29T21:59:00Z', now)).toBe('Ma 23:59');
    expect(groupTasks([sample, dated('2026-03-29T22:00:00Z'), dated('2026-03-29T00:05:00Z'),
      dated('2026-03-28T12:00:00Z')], '', '', now).map(g=>g.key)).toEqual(['late','today','future','undated']);
  });

  it('finds a patient by accent-free terms, and only marks a task viewed upon opening it', async () => {
    render(<Tasks />);
    await screen.findByText('Másik');
    const search = screen.getByRole('searchbox');
    fireEvent.change(search, {target:{value:'AGNES proba'}});
    expect(screen.queryByText('Másik')).not.toBeInTheDocument();
    expect(screen.queryByText('Vezetői nézet')).not.toBeInTheDocument();
    expect(request).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByText(sample.title));
    await waitFor(() => expect(request).toHaveBeenCalledWith('/api/user-tasks/mark-viewed?taskId=t1', expect.objectContaining({method:'POST'})));
    expect(screen.getByText('Külön kérés')).toBeVisible();
    expect(screen.getByRole('link',{name:'Üzenetek'})).toHaveAttribute('href','/messages?tab=doctor-patient&patientId=patient');
    expect(screen.queryByText('Vetítés megnyitása')).toBeNull();
    expect(router.replace).not.toHaveBeenCalled();
    expect(localStorage.length).toBe(0);
  });

  it('never pretends a failed initial load or refresh is an empty list', async () => {
    request.mockRejectedValueOnce(new Error());
    render(<Tasks />);
    fireEvent.click(await screen.findByText('Újrapróbálás'));
    await screen.findByText(sample.title);
    request.mockResolvedValueOnce(Response.json({error:'error'},{status:500}));
    fireEvent.click(screen.getByRole('button',{name:'Lista frissítése'}));
    await screen.findByText('Újrapróbálás');
    expect(screen.getByText(sample.title)).toBeVisible();
    expect(screen.queryByText('Nincs nyitott feladat.')).toBeNull();
  });

  it('keeps a failed completion visible and protects against duplicate submits', async () => {
    render(<Tasks />);
    fireEvent.click(await screen.findByText(sample.title));
    await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    request.mockResolvedValueOnce(Response.json({},{status:500}));
    const finish = screen.getByRole('button',{name:'Kész'});
    fireEvent.click(finish);
    fireEvent.click(finish);
    await screen.findByText(/Nem sikerült lezárni/);
    expect(screen.getByText(sample.title)).toBeVisible();
    expect(request.mock.calls.filter(([url])=>url.endsWith('/t1'))).toHaveLength(1);
    fireEvent.click(finish);
    await screen.findByText('Feladat lezárva.');
    expect(screen.queryByText(sample.title)).toBeNull();
  });

  it('shows completed history without mark-viewed or write actions', async () => {
    render(<Tasks />);
    await screen.findByText('Másik');
    request.mockResolvedValueOnce(Response.json({tasks:[{...sample, title:'Elvégezve', completedAt:'2026-10-28T15:00:00Z'}]}));
    fireEvent.click(screen.getByRole('button',{name:'Lezárt'}));
    fireEvent.click(await screen.findByText('Elvégezve'));
    expect(screen.queryByText('Másik')).toBeNull();
    expect(screen.queryByRole('button',{name:'Kész'})).toBeNull();
    expect(screen.queryByRole('button',{name:'Átadás'})).toBeNull();
    expect(request.mock.calls.map(([url])=>url)).toEqual(['/api/user-tasks','/api/user-tasks?status=done']);
  });
});
