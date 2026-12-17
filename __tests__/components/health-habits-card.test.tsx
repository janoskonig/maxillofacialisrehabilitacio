import { afterEach, describe, it, expect, vi } from 'vitest';
import { cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { HealthHabitsCard } from '@/components/patient-portal/HealthHabitsCard';

vi.mock('@/contexts/ToastContext', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
const first = {
  episodeId: crypto.randomUUID(),
  openedOn: '2026-11-01',
  editable: true,
  version: 4,
  answers: { dohanyzasSzam: 'korábbi válasz' },
};
const second = {
  ...first,
  episodeId: crypto.randomUUID(),
  openedOn: '2026-12-02',
  version: 0,
  answers: null,
};
const legacy = { dohanyzasSzam: 'eredeti karton' };
const reply = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState({}, '', '/');
});

describe('Portal self-fill card', () => {
  it('waits for a selection with multiple episodes, preserves the entered answer after closure and never changes the target', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(reply({ episodes: [first, second], legacy }))
      .mockResolvedValueOnce(reply({ error: 'Az epizód lezárult.' }, 409));
    vi.stubGlobal('fetch', fetch);
    render(<HealthHabitsCard />);
    const select = await screen.findByRole('combobox');
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByText('eredeti karton')).toBeTruthy();
    fireEvent.change(select, { target: { value: second.episodeId } });
    const input = screen.getByLabelText(/Dohányzik/) as HTMLInputElement;
    expect(input.value).toBe('');
    fireEvent.change(input, { target: { value: 'napi 3 szál' } });
    fireEvent.click(screen.getByRole('button', { name: 'Válaszaim mentése' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Az epizód lezárult.');
    expect(input.value).toBe('napi 3 szál');
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toMatchObject({
      episodeId: second.episodeId,
      version: 0,
      answers: { dohanyzasSzam: 'napi 3 szál' },
    });
  });

  it('does not reassign an old link to a single remaining active episode', async () => {
    window.history.replaceState({}, '', '/?habitsEpisode=' + first.episodeId);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(reply({ episodes: [{ ...first, editable: false }, second], legacy })),
    );
    render(<HealthHabitsCard />);
    expect((await screen.findByRole('alert')).textContent).toContain('már nem elérhető');
    expect(screen.getByText('korábbi válasz')).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('retains the request key across an uncertain delivery and uses the returned revision on the next change', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(reply({ episodes: [first], legacy }))
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(reply({ episode: { ...first, version: 5, answers: { dohanyzasSzam: 'nem' } } }))
      .mockResolvedValueOnce(
        reply({ episode: { ...first, version: 6, answers: { dohanyzasSzam: 'igen' } } }),
      );
    vi.stubGlobal('fetch', fetch);
    render(<HealthHabitsCard />);
    fireEvent.change(await screen.findByRole('combobox'), { target: { value: first.episodeId } });
    const button = screen.getByRole('button', { name: 'Válaszaim mentése' });
    fireEvent.change(screen.getByLabelText(/Dohányzik/), { target: { value: 'nem' } });
    fireEvent.click(button);
    await screen.findByRole('alert');
    fireEvent.click(button);
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
    expect(fetch.mock.calls[1][1].body).toBe(fetch.mock.calls[2][1].body);
    fireEvent.change(screen.getByLabelText(/Dohányzik/), { target: { value: 'igen' } });
    fireEvent.click(button);
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(4));
    expect(JSON.parse(fetch.mock.calls[3][1].body).version).toBe(5);
  });
});
