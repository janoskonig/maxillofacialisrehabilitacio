import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { PatientHeaderBar } from '@/components/PatientHeaderBar';
import type { Patient } from '@/lib/types';
import { StaffUserContext } from '@/contexts/StaffUserContext';

vi.mock('@/components/KezeloorvosDelegationWidget', () => ({
  KezeloorvosDelegationWidget: () => null,
}));

const patient = {
  id: 'a77ba197-8715-45ed-b595-6d7420fb8020',
  nev: 'Minta Anna',
  createdBy: 'regisztralo.orvos@example.com',
  createdAt: '2026-09-01T12:00:00Z',
} as Patient;

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => ({
    ok: true,
    json: async () => url.includes('completeness')
      ? { score: 100, clinicalMissing: 0, researchMissing: 0, recommendedMissing: 0 }
      : { items: [] },
  })));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('patient header registration visibility', () => {
  it('shows the recorded registrar and registration date by default', async () => {
    render(<PatientHeaderBar patient={patient} currentStage={null} />);
    await screen.findByText('Minden kötelező adat megvan');

    expect(screen.getByText('Más regisztrálta')).toBeTruthy();
    expect(screen.getByText('Regisztráló: regisztralo.orvos@example.com')).toBeTruthy();
    expect(screen.getByText('2026-09-01').closest('time')?.getAttribute('datetime'))
      .toBe(patient.createdAt);
  });

  it('hides registrar and registration date when access is denied, even with populated patient data', async () => {
    render(
      <PatientHeaderBar
        patient={patient}
        currentStage={null}
        canSeeRegistration={false}
      />,
    );
    await screen.findByText('Minden kötelező adat megvan');

    expect(screen.getByText('Minta Anna')).toBeTruthy();
    expect(screen.queryByText('Más regisztrálta')).toBeNull();
    expect(screen.queryByText(/regisztralo\.orvos@example\.com/)).toBeNull();
    expect(screen.queryByText(/Regisztráció:/)).toBeNull();
    expect(screen.queryByText('2026-09-01')).toBeNull();
    expect(screen.queryByText('Regisztráló nincs rögzítve')).toBeNull();
  });
});


describe('patient dashboard header', () => {
  const full = {
    ...patient, nem: 'no', szuletesiDatum: '1980-03-01', telefonszam: '+36 30 123 4567',
    email: 'minta@example.test', taj: '123456789', iranyitoszam: '1111', varos: 'Budapest',
    cim: 'Minta utca 5.', felvetelDatuma: '2026-03-03', beutaloOrvos: 'Dr. Példa',
    beutaloIntezmeny: 'Mintakórház', kezeleoorvos: 'Dr. Minta',
  } as Patient;
  const stage = {
    id: 'stage', patientId: patient.id!, episodeId: 'case', stageCode: 'STAGE_5',
    at: '2026-04-04T22:30:00Z', note: 'Próbára vár',
  };

  it('displays details and missing field destinations immediately, without a second next-step lookup', async () => {
    const fetcher = vi.fn(async () => Response.json({
      score: 77, clinicalMissing: 1, recommendedMissing: 1, researchMissing: 1,
      allergy: { day: '2026-04-10', status: 'Gyanú', detail: 'Latex' },
      clinicalMissingItems: [{ key: 'bno', label: 'BNO' }, { key: 'ohipT0', label: 'OHIP-14', severity: 'warning' }],
      researchMissingItems: [{ key: 'alkohol', label: 'Alkoholfogyasztás' }],
    }));
    vi.stubGlobal('fetch', fetcher);
    const onEdit = vi.fn();
    const onPlan = vi.fn();
    const onAdmin = vi.fn();
    const { container } = render(<StaffUserContext.Provider value={{ role: 'admin', email: 'admin@example.test' }}>
      <PatientHeaderBar dashboard patient={full} episodeId="case" currentStage={stage}
        onEditDetails={onEdit} onOpenPlan={onPlan} onImpersonate={onAdmin} />
    </StaffUserContext.Provider>);
    expect(await screen.findByText('Adatteljesség · 77%')).toBeVisible();
    const header = screen.getByRole('region', { name: 'Betegadatok' });
    expect(container.querySelector('summary,details')).toBeNull();
    expect(header).toHaveTextContent('Minta Anna');
    expect(header).toHaveTextContent('Nő');
    expect(header).toHaveTextContent('1980-03-01');
    expect(header).toHaveTextContent('TAJ ••• ••• 789');
    expect(header).not.toHaveTextContent('123456789');
    expect(header).toHaveTextContent('Protetikai fázis folyamatban');
    expect(header).toHaveTextContent('2026-04-05');
    expect(header).toHaveTextContent('Próbára vár');
    expect(header).toHaveTextContent('1111 Budapest, Minta utca 5.');
    expect(header).toHaveTextContent('Dr. Minta');
    expect(header).toHaveTextContent('Dr. Példa · Mintakórház');
    expect(header).toHaveTextContent('Felvétel · 2026-03-03');
    expect(header).toHaveTextContent('Regisztráció · 2026-09-01');
    expect(header).toHaveTextContent(patient.createdBy!);
    expect(header).toHaveTextContent('Latex · Gyanú');
    expect(header).toHaveTextContent('1 kötelező adat hiányzik');
    expect(screen.getByRole('link', { name: full.email! })).toHaveAttribute('href', 'mailto:minta@example.test');
    expect(screen.getByRole('link', { name: full.telefonszam! })).toHaveAttribute('href', 'tel:+36301234567');
    for (const name of ['BNO', 'OHIP-14', 'Alkoholfogyasztás']) {
      expect(screen.getByRole('link', { name })).toBeVisible();
    }
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(onAdmin).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Törzsadatok' }));
    fireEvent.click(screen.getByRole('button', { name: 'Kezelési terv' }));
    fireEvent.click(screen.getByRole('button', { name: 'Belépés betegként' }));
    for (const handler of [onEdit, onPlan, onAdmin]) expect(handler).toHaveBeenCalledTimes(1);
  });

  it.each([{ role: 'technikus' }, { role: 'admin', restrictedView: true }] as const)(
    'hides sensitive dashboard data and actions when the staff context disallows them (%j)', user => {
      render(<StaffUserContext.Provider value={{ ...user, email: 'staff@example.test' }}>
        <PatientHeaderBar dashboard patient={full} currentStage={stage} onImpersonate={vi.fn()} canAssignDoctor />
      </StaffUserContext.Provider>);
      const header = screen.getByRole('region', { name: 'Betegadatok' });
      expect(header).toHaveTextContent('Minta Anna');
      expect(header).not.toHaveTextContent(/regisztralo|123 4567|1111 Budapest|minta@example|Próbára vár/);
      expect(screen.queryByRole('button')).toBeNull();
      expect(fetch).not.toHaveBeenCalled();
    }
  );

  it('keeps the active episode separate and never shows the prior patient’s alert while fetching a new row', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(Response.json({ score: 100, allergy: { status: 'Igazolt', day: '2026-04-01', detail: 'Latex' } }))
      .mockResolvedValueOnce(Response.json({}, { status: 500 })));
    const { rerender } = render(<PatientHeaderBar dashboard patient={full} currentStage={stage} episodeId="other" />);
    expect(await screen.findByText(/Latex/)).toBeVisible();
    expect(screen.queryByText('Próbára vár')).toBeNull();
    rerender(<PatientHeaderBar dashboard patient={{ ...full, id: 'new' }} currentStage={null} />);
    expect(screen.queryByText(/Latex/)).toBeNull();
    expect(await screen.findByText(/nem sikerült betölteni/)).toBeVisible();
    expect(screen.queryByText(/Minden kötelező/)).toBeNull();
  });
});
