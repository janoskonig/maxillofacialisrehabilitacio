import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PlanEditor } from '@/components/visit-plan/planner/flow/PlanEditor';
import type { FlowSnapshot, FlowStep } from '@/lib/treatment-flow/types';

const patient = { id: 'target', type: 'Felső kezelés', doctor: 'doc', name: 'Minta', priority: 1 };
const first: FlowStep = { id: 'one', patient: 'target', name: 'Próba', minutes: 30, gap: 7, completed: false, deps: [] };
const second: FlowStep = { ...first, id: 'two', name: 'Átadás' };
const other: FlowStep = { ...first, id: 'three', patient: 'other' };

function setup(steps: FlowStep[], previewSteps?: FlowStep[]) {
  const request = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ saved: true }));
  vi.stubGlobal('fetch', request);
  const onSaved = vi.fn();
  const onApply = vi.fn();
  const baseline: FlowSnapshot = {
    patients: [patient], doctors: [], appointments: [], assignments: [], steps: [...steps, other],
  };
  const data = previewSteps ? { ...baseline, steps: [...previewSteps, other] } : baseline;
  render(<PlanEditor data={data} patient={patient} preview={!!previewSteps}
    persist={{ patientId: 'patient-id', episodeId: 'episode-id', revision: 'r', baseline, onSaved }}
    onApply={onApply} onClose={vi.fn()} />);
  return { request, onSaved, onApply, save: screen.getByRole('button', { name: 'Terv mentése' }) };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Saving treatment visits from the Flow editor', () => {
  it('creates a first bookable phase with a pool and no appointment', async () => {
    const { request, save, onSaved } = setup([]);
    expect(save).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Alkalom hozzáadása' }));
    fireEvent.change(screen.getByLabelText('1. alkalom'), { target: { value: 'Első vizit' } });
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'consult' } });
    expect(request).not.toHaveBeenCalled();
    fireEvent.click(save);
    await waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
    expect(request).toHaveBeenCalledWith('/api/episodes/episode-id/visits/plan', expect.objectContaining({ method: 'PATCH' }));
    expect(JSON.parse(String(request.mock.calls[0][1]?.body))).toEqual({
      patientId: 'patient-id', revision: 'r', remove: [],
      rows: [{ id: null, pool: 'consult', name: 'Első vizit', gap: 0, minutes: 30 }],
    });
  });

  it('saves sparse updates and order from a preview for only the selected patient', async () => {
    const { request, save, onSaved, onApply } = setup([first, second], [{ ...second, gap: 5 }, first]);
    fireEvent.click(save);
    await waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
    expect(onApply).not.toHaveBeenCalled();
    expect(JSON.parse(String(request.mock.calls[0][1]?.body))).toMatchObject({
      rows: [{ id: 'two', gap: 5 }, { id: 'one' }], remove: [],
    });
  });

  it('requires explicit removal confirmation, leaves a stale edit visible and blocks retry', async () => {
    const { request, save, onSaved } = setup([first, second]);
    request.mockResolvedValueOnce(Response.json({ code: 'STALE_PLAN', error: 'A terv megváltozott.' }, { status: 409 }));
    fireEvent.click(screen.getByRole('button', { name: '1. alkalom törlése' }));
    expect(save).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: /Próba/ }));
    fireEvent.click(save);
    expect(await screen.findByRole('alert')).toHaveTextContent('A terv megváltozott.');
    expect(onSaved).not.toHaveBeenCalled();
    expect(save).toBeDisabled();
    expect(JSON.parse(String(request.mock.calls[0][1]?.body)).remove).toEqual(['one']);
  });

  it('keeps completed and merged visits intact', () => {
    setup([{ ...first, planLocked: true }, { ...second, keepGroup: true }]);
    expect(screen.getByLabelText('1. alkalom')).toBeDisabled();
    expect(screen.getByRole('button', { name: '2. alkalom előre' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '2. alkalom törlése' })).toBeDisabled();
  });
});
