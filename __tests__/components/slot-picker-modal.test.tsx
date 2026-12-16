import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SlotPickerModal, type SlotPickerModalProps } from '@/components/SlotPickerModal';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const create = () => click('Új szabad időpont kiírása és lefoglalása');
const submit = () => click('Kiírás és lefoglalás');
const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

async function setup(props: Partial<SlotPickerModalProps> = {}, initialResponse?: Promise<Response>) {
  vi.setSystemTime(new Date('2026-12-15T23:15:00Z')); // December 16 in Budapest
  const queries: { params: URLSearchParams; signal?: AbortSignal | null }[] = [];
  const posts: unknown[] = [];
  const onSelectSlot = vi.fn();
  const onClose = vi.fn();
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url.includes('slots-for-booking')) {
      const params = new URL(url, 'https://test.local').searchParams;
      queries.push({ params, signal: init?.signal });
      if (initialResponse && queries.length === 1) return initialResponse;
      const early = { id: 'early', startTime: '2027-01-05T07:30:00Z', dentistName: 'Dr. Minta' };
      return Response.json({ slots: params.get('windowStart')! < '2027-01-05' ? [early] : [] });
    }
    if (url.includes('/api/users/doctors')) return Response.json({ doctors: [{ id: 'doctor', name: 'Dr. Minta' }] });
    if (url === '/api/time-slots' && init?.method === 'POST') {
      posts.push(JSON.parse(String(init.body)));
      return Response.json({ timeSlot: { id: 'new' } }, { status: 201 });
    }
    return Response.json({});
  }));
  await act(async () => {
    render(<SlotPickerModal open patientId="patient" pool="work" durationMinutes={45}
      windowStart={new Date('2027-02-09T09:00:00Z')} windowEnd={new Date('2027-02-23T09:00:00Z')}
      onSelectSlot={onSelectSlot} onClose={onClose} {...props} />);
  });
  return { queries, posts, onSelectSlot, onClose };
}

describe('Detailed appointment picker', () => {
  it('creates and books an earlier clinic day without changing the recommendation', async () => {
    const { posts, onSelectSlot, onClose } = await setup();
    create();
    const date = screen.getByLabelText('Dátum');
    expect(date).toHaveValue('2027-02-09');
    expect(date).toHaveAttribute('min', '2026-12-16');
    change('Dátum', '2027-01-07');
    change('Idő', '11:30');
    expect(screen.getByRole('status')).toHaveTextContent(/korábbi az ajánlottnál/);
    expect(screen.getByText(/Ajánlott időszak/)).toHaveTextContent(/febr/);
    submit();
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(posts).toEqual([{ startTime: '2027-01-07T10:30:00.000Z', userId: 'doctor', slotPurpose: 'work', durationMinutes: 45 }]);
    expect(onSelectSlot).toHaveBeenCalledWith('new');
  });

  it('rejects elapsed times, but accepts a later time on the same Budapest day', async () => {
    const { posts, onSelectSlot } = await setup();
    create();
    change('Dátum', '2026-12-16');
    change('Idő', '00:15');
    submit();
    expect(screen.getByRole('alert')).toHaveTextContent(/jövőbeli/);
    expect(posts).toHaveLength(0);
    change('Idő', '00:30');
    submit();
    await waitFor(() => expect(onSelectSlot).toHaveBeenCalledWith('new'));
    expect(posts[0]).toMatchObject({ startTime: '2026-12-15T23:30:00.000Z' });
  });

  it('searches and books earlier free slots without dropping filters or accepting a stale result', async () => {
    let finish!: (response: Response) => void;
    const slow = new Promise<Response>(resolve => { finish = resolve; });
    const { queries, onSelectSlot, posts } = await setup({ providerId: 'doctor' }, slow);
    click('Legkorábbi időpont');
    const slot = await screen.findByRole('button', { name: /08:30.*Dr. Minta/ });
    expect(queries[0].signal?.aborted).toBe(true);
    expect(Object.fromEntries(queries[1].params)).toMatchObject({
      pool: 'work', durationMinutes: '45', providerId: 'doctor', windowStart: '2026-12-16', nearestFree: '1',
    });
    await act(async () => finish(Response.json({ slots: [] })));
    expect(slot).toBeInTheDocument();
    fireEvent.click(slot);
    await waitFor(() => expect(onSelectSlot).toHaveBeenCalledWith('early'));
    expect(posts).toHaveLength(0);
  });

  it('keeps the previous booking end as the lower bound for both search and creation', async () => {
    const previous = '2027-01-14T08:30:00.000Z';
    const { queries, posts, onSelectSlot } = await setup({ previousEnd: Date.parse(previous) });
    click('Legkorábbi időpont');
    expect(queries.at(-1)?.params.get('windowStart')).toBe(previous);
    click('Ajánlott dátum');
    expect(screen.getByLabelText('Keresés ettől')).toHaveValue('2027-02-09');
    change('Keresés ettől', '2027-01-14');
    create();
    expect(screen.getByLabelText('Dátum')).toHaveValue('2027-01-14');
    change('Idő', '09:15');
    submit();
    expect(screen.getByRole('alert')).toHaveTextContent(/előző foglalás/);
    expect(posts).toHaveLength(0);
    change('Idő', '09:30');
    submit();
    await waitFor(() => expect(onSelectSlot).toHaveBeenCalledWith('new'));
    expect(posts[0]).toMatchObject({ startTime: previous });
  });

  it('keeps exact search bounds in window-only mode', async () => {
    const { queries } = await setup({ useNearestFreeSlots: false });
    expect(queries[0].params.get('windowStart')).toBe('2027-02-09T09:00:00.000Z');
    expect(queries[0].params.get('windowEnd')).toBe('2027-02-23T09:00:00.000Z');
    expect(screen.queryByLabelText('Keresés ettől')).toBeNull();
    create();
    expect(screen.getByLabelText('Dátum')).toHaveAttribute('min', '2027-02-09');
  });
});
