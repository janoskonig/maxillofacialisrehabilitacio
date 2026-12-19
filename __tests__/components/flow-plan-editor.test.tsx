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
  render(<PlanEditor canEditScope devices={[{id:'dev',label:'Próba pótlás',jaw:'felso',positions:[],assignable:true},
    {id:'old',label:'Korábbi pótlás',jaw:'felso',positions:[],assignable:false}]} data={data} patient={patient} preview={!!previewSteps}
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

  it('saves only the changed teeth and selected construction device, preserving the other visit', async () => {
    const { request, save, onSaved } = setup([{ ...first, scope: { teeth: [], jaw: 'felso' } }, second]);
    const input = screen.getByLabelText('1. alkalom foghelyei');
    fireEvent.change(input, { target: { value: '11, 12 13' } });
    expect(screen.queryByText(/Korábbi pótlás/)).toBeNull();
    fireEvent.click(screen.getByRole('button', {name:'Próba pótlás · felső'}));
    fireEvent.click(save);
    await waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
    expect(JSON.parse(String(request.mock.calls[0][1]?.body)).rows).toEqual([
      { id: 'one', teeth: ['11', '12', '13'], prosthesisIds: ['dev'] }, { id: 'two' },
    ]);
  });

  it('rejects invalid tooth numbers, duplicates and the opposite jaw, and allows explicit clearing', async () => {
    const { request, save, onSaved } = setup([{ ...first, scope: { teeth: ['11'], jaw: 'felso', prosthesisIds: ['dev'] } },
      { ...second, scope: { teeth: ['32'], readOnly: true } }]);
    expect(screen.queryByLabelText('2. alkalom foghelyei')).toBeNull();
    const input = screen.getByLabelText('1. alkalom foghelyei');
    for (const value of ['19', '21, 21', '33']) {
      fireEvent.change(input, {target: {value}});
      expect(save).toBeDisabled();
      expect(input).toHaveAttribute('aria-invalid', 'true');
    }
    fireEvent.change(input, {target: {value:''}});
    fireEvent.click(screen.getByRole('button', {name:'Közös lépés'}));
    fireEvent.click(save);
    await waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
    expect(JSON.parse(String(request.mock.calls[0][1]?.body)).rows).toEqual([
      { id: 'one', teeth: [], prosthesisIds: [] }, { id: 'two' },
    ]);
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
