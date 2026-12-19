import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { PatientTreatmentJourney } from '@/components/PatientTreatmentJourney';
import { careWorkspace, prosthesis, timelineEpisode, timelineStep } from '../fixtures/treatment-workspace';

const serverNow = '2026-01-20T09:00:00Z';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('Patient journey in the treatment workspace', () => {
  it('synchronizes markers with the visit picker and opens the exact phase or aftercare visit on request', () => {
    const onOpenStep = vi.fn();
    vi.stubGlobal('fetch', vi.fn());
    const care = careWorkspace({ prostheses: [prosthesis()], appointments: [
      { id: 'delivery', episodeId: 'upper', startTime: '2026-01-31T10:00:00Z', occurredOn: '2026-01-31', appointmentStatus: 'completed', clinician: 'Doctor' },
    ] });
    const first = timelineStep({ appointmentStart: '2026-01-18T08:30:00Z', workPhaseId: 'source' });
    const second = timelineStep({ status: 'planned', stepSeq: 1, windowStart: '2026-01-25', windowEnd: '2026-01-28', workPhaseId: 'repeat' });
    const episode = timelineEpisode({ steps: [first, second],
      stageIntervals: [{ stageCode: 'STAGE_5', label: 'Készítés', start: '2026-01-15', end: '2026-01-31' }],
    });
    render(<PatientTreatmentJourney {...{ episode, care, serverNow, onOpenStep }} />);
    expect(screen.getByText('Készítés')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Teljes GANTT nézet/ })).toHaveAttribute('href', '/treatment-plans?tplan_patient=patient&tplan_status=all&tplan_view=merged');
    const picker = screen.getByRole('combobox', { name: 'Kezelési lépés' });
    const open = screen.getByRole('button', { name: 'Alkalom megnyitása' });
    expect(picker).toHaveDisplayValue('2. Lenyomatvétel');
    const repeated = screen.getByRole('button', { name: /Lenyomatvétel · Tervezett/ });
    expect(repeated).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: /Fogpótlás átadása/ }));
    expect(picker).toHaveDisplayValue('3. Fogpótlás átadása');
    expect(repeated).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByText(/11:00/)).toBeInTheDocument();
    expect(onOpenStep).not.toHaveBeenCalled();
    fireEvent.click(open);
    expect(onOpenStep).toHaveBeenLastCalledWith(expect.objectContaining({ stepCode: 'care:delivery', appointmentId: 'delivery' }));
    fireEvent.click(repeated);
    fireEvent.click(open);
    expect(onOpenStep).toHaveBeenLastCalledWith(second);
    expect(screen.queryByText(/Foglalás/)).not.toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('keeps undated steps reachable and resolves the selection against refreshed data', () => {
    const onOpenStep = vi.fn();
    const planned = timelineStep({ status: 'planned', windowStart: '2026-01-23', workPhaseId: 'a' });
    const undated = timelineStep({ status: 'planned', stepSeq: 1, workPhaseId: 'b' });
    const episode = timelineEpisode({ steps: [planned, undated] });
    const props = { episode, care: null, serverNow, onOpenStep };
    const view = render(<PatientTreatmentJourney {...props} />);
    const picker = screen.getByRole('combobox');
    fireEvent.change(picker, { target: { value: screen.getAllByRole<HTMLOptionElement>('option')[1].value } });
    expect(screen.getByText('Nincs megadott dátum')).toBeInTheDocument();
    const refreshed = { ...undated, durationMinutes: 45 };
    view.rerender(<PatientTreatmentJourney {...props} episode={{ ...episode, steps: [planned, refreshed] }} />);
    expect(screen.getByText(/45 perc/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Alkalom megnyitása' }));
    expect(onOpenStep).toHaveBeenCalledWith(refreshed);
    view.rerender(<PatientTreatmentJourney {...props} episode={{ ...episode, steps: [] }} />);
    expect(screen.getByText('Nincs lépés')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Alkalom megnyitása' })).not.toBeInTheDocument();
  });
});
