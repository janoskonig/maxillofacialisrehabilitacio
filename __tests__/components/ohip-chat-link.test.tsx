import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ToastProvider } from '@/contexts/ToastContext';
import { OHIP14Section } from '@/components/OHIP14Section';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));

function openFromChat(search: string, completed = false) {
  window.history.replaceState({}, '', '/patient-portal/ohip14?' + search);
  const fetch = vi.fn(async () => Response.json({
    episodeId: 'current', stageCode: 'STAGE_0', deliveryDate: null,
    pendingTimepoint: completed ? null : 'T0',
    responses: completed ? [{ timepoint: 'T0' }] : [],
  }));
  vi.stubGlobal('fetch', fetch);
  render(<ToastProvider><OHIP14Section patientId="patient" isPatientPortal /></ToastProvider>);
  return fetch;
}

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  window.history.replaceState({}, '', '/');
  vi.unstubAllGlobals();
});

describe('OHIP-14 chat link', () => {
  it.each(['episodeId=old&timepoint=T0', 'episodeId=current&timepoint=T3', 'timepoint=T0'])(
    'does not substitute the current form for stale link %s', async search => {
      openFromChat(search);
      expect(await screen.findByRole('status')).toHaveTextContent('már nem aktuális');
      expect(screen.queryByRole('radiogroup')).not.toBeInTheDocument();
    },
  );

  it('does not present a completed questionnaire for resubmission', async () => {
    openFromChat('episodeId=current&timepoint=T0', true);
    expect(await screen.findByText(/kérdőív már kitöltve/)).toBeInTheDocument();
    expect(screen.queryByRole('radiogroup')).not.toBeInTheDocument();
  });

  it('opens the intended form with a draft scoped to the current episode', async () => {
    const earlier = JSON.stringify({ timepoint: 'T0', q1_functional_limitation: 3 });
    window.localStorage.setItem('ohip14-draft-patient-old-T0', earlier);
    const fetch = openFromChat('episodeId=current&timepoint=T0');
    expect(await screen.findByRole('radiogroup')).toHaveAccessibleName('1. kérdés válaszai');
    expect(fetch).toHaveBeenCalledWith('/api/patient-portal/ohip14', { credentials: 'include' });
    expect(fetch).toHaveBeenCalledWith('/api/patient-portal/questionnaire-reminders', { credentials: 'include' });
    fireEvent.click(screen.getByRole('radio', { name: 'Néha' }));
    expect(window.localStorage.getItem('ohip14-draft-patient-old-T0')).toBe(earlier);
    expect(JSON.parse(window.localStorage.getItem('ohip14-draft-patient-current-T0')!)).toMatchObject({
      timepoint: 'T0', q1_functional_limitation: 2,
    });
  });
});
