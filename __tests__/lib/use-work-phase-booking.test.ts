import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useWorkPhaseBooking } from '@/hooks/useWorkPhaseBooking';
import type { WorklistItemBackend } from '@/lib/worklist-types';

const item: WorklistItemBackend = {
  patientId: 'patient', episodeId: 'episode', workPhaseId: 'phase',
  currentStage: 'STAGE_5', stepSeq: 2, nextStep: 'Próba', stepCode: 'proba',
  pool: 'work', durationMinutes: 45, requiresPrecommit: true,
  windowStart: '2027-01-11T08:00:00Z', windowEnd: '2027-01-15T16:00:00Z',
  priorityScore: 0, noShowRisk: 0, overdueByDays: 0,
};

async function setup(items = [item]) {
  const worklist = vi.fn(async () => Response.json({ items }));
  const post = vi.fn(async (_body: unknown) => Response.json({ appointment: { id: 'booked' } }, { status: 201 }));
  const onChanged = vi.fn();
  vi.stubGlobal('alert', vi.fn());
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url.startsWith('/api/worklists/wip-next-appointments?')) return worklist();
    if (url === '/api/appointments' && init?.method === 'POST') return post(JSON.parse(String(init.body)));
    if (url.endsWith('/attempt-outcome') && init?.method === 'PATCH') return Response.json({});
    throw new Error(`Unexpected request: ${url}`);
  });
  const { result } = renderHook(() => useWorkPhaseBooking({ patientId: 'patient', episodeId: 'episode', onChanged }));
  await waitFor(() => expect(result.current.hasItems).toBe(true));
  return { result, worklist, post, onChanged };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('useWorkPhaseBooking', () => {
  it('books directly without a picker and locks the phase until the worklist refresh completes', async () => {
    const { result, worklist, post, onChanged } = await setup();
    const changed = vi.fn();
    window.addEventListener('appointments-changed', changed, { once: true });
    let finishRefresh!: (response: Response) => void;
    worklist.mockImplementationOnce(() => new Promise((resolve) => { finishRefresh = resolve; }));
    let pending!: ReturnType<typeof result.current.bookSlotFor>;
    await act(async () => {
      pending = result.current.bookSlotFor(item, 'slot');
      await expect(result.current.bookSlotFor(item, 'slot')).resolves.toBe('interrupted');
    });
    expect(result.current.slotPickerItem).toBeNull();
    expect(result.current.rowStateFor(item)).toBe('BOOKING_IN_PROGRESS');
    expect(worklist).toHaveBeenCalledTimes(2);
    expect(onChanged).not.toHaveBeenCalled();
    expect(post).toHaveBeenCalledOnce();
    expect(post).toHaveBeenCalledWith({
      patientId: 'patient', episodeId: 'episode', timeSlotId: 'slot', workPhaseId: 'phase',
      expectedAppointmentId: null,
      stepCode: 'proba', stepSeq: 2, pool: 'work', requiresPrecommit: true, createdVia: 'worklist',
    });
    await act(async () => {
      finishRefresh(Response.json({ items: [{ ...item, bookedAppointmentId: 'booked' }] }));
      await expect(pending).resolves.toBe('booked');
    });
    expect(result.current.rowStateFor(result.current.itemByWorkPhaseId.get('phase')!)).toBe('BOOKED');
    expect(onChanged).toHaveBeenCalledOnce();
    expect(changed).toHaveBeenCalledOnce();
  });

  it.each([[409, 'SLOT_ALREADY_BOOKED'], [400, 'SLOT_ALREADY_BOOKED'], [409, 'SLOT_CONFLICT']] as const)(
    'reports a lost slot (%i %s) without an alert and permits another booking',
    async (status, code) => {
      const { result, worklist, post, onChanged } = await setup();
      post.mockResolvedValueOnce(Response.json({ code }, { status }));
      await act(async () => {
        await expect(result.current.bookSlotFor(item, 'gone')).rejects.toThrow('már foglalt');
      });
      expect(alert).not.toHaveBeenCalled();
      expect(worklist).toHaveBeenCalledTimes(2);
      expect(onChanged).not.toHaveBeenCalled();
      expect(result.current.rowStateFor(item)).toBe('READY');
      await act(async () => {
        await expect(result.current.bookSlotFor(item, 'new')).resolves.toBe('booked');
      });
    }
  );

  it('does not submit a phase from a different episode or patient', async () => {
    const { result, post } = await setup();
    for (const change of [{ episodeId: 'other' }, { patientId: 'other' }]) {
      await expect(result.current.bookSlotFor({ ...item, ...change }, 'slot')).rejects.toThrow('kezeléshez');
    }
    expect(post).not.toHaveBeenCalled();
  });

  it('refreshes plan and worklist when a move would replace another operator’s booking', async () => {
    const previous = { ...item, bookedAppointmentId: 'old' };
    const { result, worklist, post, onChanged } = await setup([previous]);
    post.mockResolvedValueOnce(Response.json({ code: 'APPOINTMENT_CHANGED' }, { status: 409 }));
    worklist.mockResolvedValueOnce(Response.json({ items: [{ ...item, bookedAppointmentId: 'newer' }] }));
    await act(async () => {
      await expect(result.current.bookSlotFor(previous, 'slot')).rejects.toThrow('megváltozott');
    });
    expect(post).toHaveBeenCalledWith(expect.objectContaining({ expectedAppointmentId: 'old' }));
    expect(post).toHaveBeenCalledOnce();
    expect(onChanged).toHaveBeenCalledOnce();
    expect(result.current.itemByWorkPhaseId.get('phase')?.bookedAppointmentId).toBe('newer');
    expect(result.current.rowStateFor(previous)).toBe('BOOKED');
  });

  it('retries the same phase and sequence with the override reason after explicit confirmation', async () => {
    const { result, post, onChanged } = await setup();
    post.mockResolvedValueOnce(Response.json({ code: 'ONE_HARD_NEXT_VIOLATION' }, { status: 409 }));
    await act(async () => {
      await expect(result.current.bookSlotFor(item, 'slot')).resolves.toBe('interrupted');
    });
    expect(onChanged).not.toHaveBeenCalled();
    expect(result.current.rowStateFor(item)).toBe('OVERRIDE_REQUIRED');
    await act(async () => { await result.current.handleOverrideConfirm('Beteg kérésére'); });
    expect(post).toHaveBeenLastCalledWith(expect.objectContaining({
      workPhaseId: 'phase', timeSlotId: 'slot', stepSeq: 2, expectedAppointmentId: null, overrideReason: 'Beteg kérésére',
    }));
    expect(result.current.override429).toBeNull();
    expect(onChanged).toHaveBeenCalledOnce();
  });

  it('directs a multi-phase conflict to chain booking and closes the picker', async () => {
    const { result, post } = await setup([item, { ...item, workPhaseId: 'next', stepCode: 'next' }]);
    post.mockResolvedValueOnce(Response.json({ code: 'ONE_HARD_NEXT_VIOLATION' }, { status: 409 }));
    act(() => result.current.openSlotPicker(item));
    await act(async () => { await result.current.handleSelectSlot('slot'); });
    expect(post).toHaveBeenLastCalledWith(expect.objectContaining({ expectedAppointmentId: null }));
    expect(result.current.slotPickerItem).toBeNull();
    expect(result.current.override429).toBeNull();
    expect(result.current.convertAllMessage?.text).toContain('egyszerre');
    expect(result.current.rowStateFor(item)).toBe('READY');
  });

  it('keeps the picker and retry context available on a failed submission, then clears both on success', async () => {
    const { result, post } = await setup();
    act(() => result.current.openMarkUnsuccessful({ ...item, bookedAppointmentId: 'old' }));
    await act(async () => {
      await result.current.confirmMarkUnsuccessful({ reason: 'Ismétlés', shouldOpenSlotPicker: true });
    });
    post.mockResolvedValueOnce(Response.json({ error: 'Csak a kijelölt orvoshoz adható időpont.' }, { status: 403 }));
    await act(async () => {
      await expect(result.current.handleSelectSlot('wrong')).rejects.toThrow('kijelölt orvoshoz');
    });
    expect(result.current.rowStateFor(item)).toBe('READY');
    expect(result.current.slotPickerRetryContext?.nextAttemptNumber).toBe(2);
    expect(result.current.slotPickerItem?.workPhaseId).toBe('phase');
    await act(async () => { await result.current.handleSelectSlot('slot'); });
    expect(result.current.slotPickerItem).toBeNull();
    expect(result.current.slotPickerRetryContext).toBeNull();
  });
});
