import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { PatientEpisodeForm } from '@/components/PatientEpisodeForm';
import { EpisodeContextEditor } from '@/components/episode-overview/EpisodeContextEditor';
import type { PatientEpisode } from '@/lib/types';

vi.mock('@/contexts/ToastContext', () => ({ useToast: () => ({ showToast: vi.fn() }) }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('starts an episode with the optional title alone', async () => {
  const request = vi.fn().mockResolvedValue(new Response(JSON.stringify({ episode: { id: 'episode' } })));
  vi.stubGlobal('fetch', request);
  const onEpisodeCreated = vi.fn();
  render(<PatientEpisodeForm patientId="patient" embedded onEpisodeCreated={onEpisodeCreated} />);
  expect(screen.queryByText(/indító esemény/i)).toBeNull();
  expect(screen.queryByRole('combobox')).toBeNull();
  fireEvent.change(screen.getByRole('textbox'), { target: { value: ' Felső fogpótlás ' } });
  fireEvent.click(screen.getByRole('button', { name: 'Kezelés indítása' }));
  await waitFor(() => expect(onEpisodeCreated).toHaveBeenCalledWith({ id: 'episode' }));
  expect(JSON.parse(request.mock.calls[0][1].body)).toEqual({ caseTitle: 'Felső fogpótlás' });
});

it('keeps the existing event on edits and the latest saved event on a retry', async () => {
  const episode: PatientEpisode = {
    id: 'episode', patientId: 'patient', status: 'open', openedAt: '2026-09-01',
    reason: null, chiefComplaint: 'Foghiány', caseTitle: null, triggerType: 'fogelvesztes',
  };
  const current = { chiefComplaint: episode.chiefComplaint, caseTitle: null, triggerType: 'egyeb' };
  const updated = { ...current, caseTitle: 'Felső fogpótlás' };
  const request = vi.fn()
    .mockResolvedValueOnce(new Response(JSON.stringify({
      _errorMeta: { code: 'EPISODE_CONTEXT_CONFLICT', details: { context: current } },
    }), { status: 409 }))
    .mockResolvedValueOnce(new Response(JSON.stringify({ context: updated })));
  vi.stubGlobal('fetch', request);
  const onSaved = vi.fn();
  render(<EpisodeContextEditor episode={episode} onSaved={onSaved} onStateChange={vi.fn()} />);
  expect(screen.queryByText(/indító esemény/i)).toBeNull();
  expect(screen.queryByRole('combobox')).toBeNull();
  fireEvent.change(screen.getByLabelText(/Kezelés megnevezése/), { target: { value: updated.caseTitle } });
  fireEvent.click(screen.getByRole('button', { name: 'Mentés' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Áttekintett alapadatok mentése' }));
  await waitFor(() => expect(onSaved).toHaveBeenLastCalledWith(updated));
  expect(JSON.parse(request.mock.calls[0][1].body).triggerType).toBe(episode.triggerType);
  expect(JSON.parse(request.mock.calls[1][1].body)).toMatchObject({ ...updated, expected: current });
});
