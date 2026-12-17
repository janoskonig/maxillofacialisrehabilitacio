import '@testing-library/jest-dom/vitest';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { OHIP14Section } from '@/components/OHIP14Section';
import { PatientDocuments } from '@/components/PatientDocuments';

const toast = vi.hoisted(() => ({ confirm: vi.fn(), showToast: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/contexts/ToastContext', () => ({ useToast: () => toast }));
vi.mock('@/lib/auth', () => ({ getCurrentUser: vi.fn().mockResolvedValue({ role: 'admin' }) }));
vi.mock('@/components/DocumentCard', () => ({ DocumentCard: () => <div>Mentett fájl</div> }));
vi.mock('@/components/DocumentRequestSendWizard', () => ({ DocumentRequestSendWizard: () => null }));

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

it('staff OHIP responses remain editable through a failed write and lock only after acknowledgement', async () => {
  const onDirtyChange = vi.fn();
  const onSaved = vi.fn();
  const onSubmit = vi.fn();
  let writes = 0;
  vi.stubGlobal('fetch', vi.fn(async (_url, init) => {
    if (init?.method !== 'POST') return Response.json({
      context: { activeEpisodeId: 'episode', stageCode: 'STAGE_0' }, responses: [],
    });
    expect(JSON.parse(init.body).episodeId).toBe('episode');
    writes++;
    if (writes === 1) return Response.json({ error: 'Sikertelen mentés' }, { status: 500 });
    return Response.json({ response: { ...JSON.parse(init.body), id: 'stored', completedAt: '2025-03-01' } });
  }));
  render(<form onSubmit={onSubmit}><OHIP14Section patientId="patient" episodeId="episode"
    onDirtyChange={onDirtyChange} onSaved={onSaved} /></form>);
  const answers = await screen.findAllByText('Soha');
  expect(answers).toHaveLength(14);
  expect(fetch).toHaveBeenCalledWith('/api/patients/patient/ohip14?episodeId=episode', { credentials: 'include' });
  for (const answer of answers) fireEvent.click(answer);
  expect(screen.queryByText(/^kitöltve$/i)).not.toBeInTheDocument();
  expect(screen.getByText(/még nincsenek mentve/)).toBeInTheDocument();
  expect(onDirtyChange).toHaveBeenLastCalledWith(true);
  expect(screen.queryByText('Részletes nézet')).not.toBeInTheDocument();
  const submit = screen.getByRole('button', { name: 'OHIP-14 mentése' });
  fireEvent.click(submit);
  await waitFor(() => expect(toast.showToast).toHaveBeenCalledWith('Sikertelen mentés', 'error'));
  expect(answers[0]).toBeEnabled();
  fireEvent.click(screen.getAllByText('Ritkán')[0]);
  fireEvent.click(submit);
  await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
  expect(onDirtyChange).toHaveBeenLastCalledWith(false);
  expect(screen.getByText('Kitöltve')).toBeInTheDocument();
  expect(answers[0]).toBeDisabled();
  expect(onSubmit).not.toHaveBeenCalled();
  expect(writes).toBe(2);
});

it('never silently substitutes the next window for an expired staff OHIP task', async () => {
  window.history.replaceState({}, '', '/patients/p/anamnesis?episodeId=closed&timepoint=T1#section-ohip14');
  try {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      context: { activeEpisodeId: 'closed', episodeStatus: 'closed', deliveryDate: new Date(Date.now() - 45 * 86400000) },
      responses: [],
    })));
    render(<OHIP14Section patientId="p" episodeId="closed" />);
    expect(await screen.findByText(/hivatkozott OHIP-14 kérdőív már nem aktuális/)).toBeVisible();
    expect(screen.queryByText('Soha')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /T2/ }));
    expect(screen.getAllByText('Soha')).toHaveLength(14);
  } finally {
    window.history.replaceState({}, '', '/');
  }
});

it('explains why a pre-delivery questionnaire is unavailable', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({
    context: { activeEpisodeId: 'episode', stageCode: 'STAGE_5', deliveryDate: null }, responses: [],
  })));
  render(<OHIP14Section patientId="patient" />);
  expect(await screen.findByText(/az átadás rögzítése után/)).toBeInTheDocument();
  expect(screen.queryByText('Soha')).not.toBeInTheDocument();
});

it('distinguishes document retrieval failure from a successfully loaded empty list', async () => {
  let attempts = 0;
  vi.stubGlobal('fetch', vi.fn(async url => {
    if (url.endsWith('tags')) return Response.json({ tags: [] });
    if (++attempts === 1) return new Response(null, { status: 500 });
    return Response.json({ documents: [] });
  }));
  render(<PatientDocuments patientId="patient" />);
  expect(await screen.findByRole('alert')).toHaveTextContent('nem tölthető be');
  expect(screen.queryByText('Nincsenek dokumentumok')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Újrapróbálás' }));
  expect(await screen.findByText('Nincsenek dokumentumok')).toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

it('opening the chooser does not submit the chart and retry includes only failed files with their metadata', async () => {
  const onSubmit = vi.fn();
  const requests: FormData[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url, init) => {
    if (url.endsWith('tags')) return Response.json({ tags: ['Egyéb'] });
    if (init?.method !== 'POST') return Response.json({ documents: [] });
    requests.push(init.body);
    if (requests.length === 2) return Response.json({ error: 'Hiba' }, { status: 500 });
    return Response.json({ document: { id: String(requests.length), mimeType: 'text/plain' } });
  }));
  render(<form onSubmit={onSubmit}><PatientDocuments patientId="patient" canUpload /></form>);
  await screen.findByText('Nincsenek dokumentumok');
  const input = document.querySelector<HTMLInputElement>('input[type=file]')!;
  const click = vi.spyOn(input, 'click');
  fireEvent.click(screen.getByRole('button', { name: 'Feltöltés' }));
  expect(click).toHaveBeenCalledTimes(1);
  fireEvent.change(input, { target: { files: [new File(['1'], 'a.txt'), new File(['2'], 'b.txt')] } });
  fireEvent.change(screen.getByPlaceholderText('Dokumentum leírása...'), { target: { value: 'Leírás' } });
  fireEvent.click(screen.getByTitle('Egyéb címke hozzáadása'));
  fireEvent.click(screen.getByRole('button', { name: 'Feltöltés (2 fájl)' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('b.txt');
  expect(screen.getByDisplayValue('Leírás')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Újrapróbálás (1 fájl)' }));
  await waitFor(() => expect(screen.getAllByText('Mentett fájl')).toHaveLength(2));
  expect(requests.map(form => (form.get('file') as File).name)).toEqual(['a.txt', 'b.txt', 'b.txt']);
  expect(requests[2].get('description')).toBe('Leírás');
  expect(requests[2].get('tags')).toBe('["Egyéb"]');
  expect(onSubmit).not.toHaveBeenCalled();
});

it('separates clinical closure and OHIP follow-up, requiring justification before a manual date change', async () => {
  let confirmed = false;
  const fetch = vi.fn(async (_url, init) => {
    if (init?.method === 'POST') {
      expect(JSON.parse(init.body)).toEqual({ episodeId: 'closed', deliveryDate: '2025-04-04', revision: 'v1', overrideReason: 'Átadási lap.' });
      confirmed = true;
      return Response.json({ anchor: { episodeId: 'closed' } });
    }
    return Response.json({
      context: {
        activeEpisodeId: 'closed', episodeStatus: 'closed', canConfirm: true, isRepair: false, deceased: false,
        anchor: { status: confirmed ? 'confirmed' : 'ready', revision: 'v1', suggestedDate: '2025-04-03',
          deliveryDate: confirmed ? '2025-04-04' : null, devices: [] },
        deliveryDate: confirmed ? '2025-04-04' : null,
      }, responses: [],
    });
  });
  vi.stubGlobal('fetch', fetch);
  render(<OHIP14Section patientId="p" episodeId="closed" />);
  const button = await screen.findByRole('button', { name: 'Kezdőnap megerősítése' });
  expect(screen.getByText('Lezárt')).toBeInTheDocument();
  expect(screen.getByText('Megerősítésre vár')).toBeInTheDocument();
  expect(screen.queryByText('Soha')).toBeNull();
  fireEvent.change(screen.getByLabelText('Az utánkövetés kezdőnapja'), { target: { value: '2025-04-04' } });
  expect(button).toBeDisabled();
  fireEvent.change(screen.getByLabelText(/Orvosi indoklás/), { target: { value: 'Átadási lap.' } });
  fireEvent.click(button);
  expect(await screen.findByText('T1–T5 közös kezdőnapja')).toBeInTheDocument();
  expect(screen.queryByText('Kezdőnap megerősítése')).toBeNull();
  expect(screen.getAllByText('Soha')).toHaveLength(14);
});
