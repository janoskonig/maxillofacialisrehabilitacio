import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { PatientForm } from '@/components/PatientForm';
import { savePatient } from '@/lib/storage';
import { patientSchema } from '@/lib/types';

// A valódi PatientForm és autosave hook fut; a környező felületrészek nem
// szükségesek az implantátum önálló módosításának mentési regressziójához.
vi.mock('@/components/patient-form', async () => {
  const { ImplantatumokSection } = await import('@/components/patient-form/ImplantatumokSection');
  const { StickySubmitBar } = await import('@/components/patient-form/StickySubmitBar');
  return {
    ImplantatumokSection,
    BetegvizsgalatSection: () => null,
    AlapadatokSection: ({register}:any) => <input aria-label="Név" {...register('nev')} />, SzemelyesAdatokSection: () => null,
    BeutaloSection: () => null, AnamnezisSection: () => null,
    MeltanyossagiSection: () => null, ArajanlatkeroSection: () => null,
    ResearchConsentSection: () => null, ConflictModal: () => null,
    DuplicateWarningCard: () => null, StickySubmitBar,
    getToothState: () => 'empty',
  };
});
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), back: vi.fn() }) }));
vi.mock('@/contexts/ToastContext', () => {
  const context = { confirm: vi.fn(), showToast: vi.fn() };
  return { useToast: () => context };
});
vi.mock('@/lib/auth', () => ({ getCurrentUser: vi.fn().mockResolvedValue({ role: 'admin' }) }));
vi.mock('@/lib/storage', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/storage')>(),
  savePatient: vi.fn(),
}));

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ users: [], institutions: [], episodes: [], quoteRequests: [], treatmentTypes: [], matches: [] }) }));
  vi.mocked(savePatient).mockImplementation(async patient => ({ ...patient, updatedAt: '2026-11-04T09:00:00.000Z' }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

it('a személyes adatok mentősávja és a navigációvédelem csak tényleges módosításkor jelenik meg', async () => {
  const patient = patientSchema.parse({id:crypto.randomUUID(),nev:'Teszt',updatedAt:'2026-11-04T08:00:00.000Z',
    kezelesreErkezesIndoka:'traumás sérülés',meglevoImplantatumok:{'11':'Megmarad'}});
  const pending = {current:null} as {current:(()=>boolean)|null};
  const region = () => screen.queryByRole('region',{name:'Űrlap mentése'});
  const props = {patient, onSave:vi.fn(), onCancel:vi.fn(), showOnlySections:['alapadatok','szemelyes'], unsavedChangesRef:pending};
  const {rerender} = render(<PatientForm {...props}/>);
  expect(region()).toBeNull();
  expect(pending.current?.()).toBe(false);
  fireEvent.change(screen.getByLabelText('Név'),{target:{value:'Új név'}});
  expect(region()).toBeTruthy();
  expect(pending.current?.()).toBe(true);
  await waitFor(()=>expect(savePatient).toHaveBeenCalledWith(
    expect.objectContaining({nev:'Új név'}),expect.objectContaining({scope:'profile'})
  ),{timeout:3000});
  rerender(<PatientForm {...props} patient={{...patient,nev:'Új név',updatedAt:'2026-11-04T09:00:00.000Z'}}/>);
  await waitFor(()=>expect(region()).toBeNull());
  expect(pending.current?.()).toBe(false);
});

it('egyedül az implantátumleírás kiürítése is automatikusan ment, a pozíció és a többi szöveg megmarad', async () => {
  const patient = patientSchema.parse({ id: 'implant-save-test', nev: 'Teszt', updatedAt: '2026-11-04T08:00:00.000Z',
    meglevoImplantatumok: { '11': 'Korábbi leírás', '36': 'Másik implantátum' },
    nemIsmertPoziciokbanImplantatumRészletek: 'Régi szabadszavas megjegyzés',
  });
  render(<PatientForm patient={patient} onSave={vi.fn()} onCancel={vi.fn()} showOnlySections={['betegvizsgalat']} />);
  expect(savePatient).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('11. pozíció'), { target: { value: '' } });
  await waitFor(() => expect(savePatient).toHaveBeenCalled(), { timeout: 3000 });
  const saved = vi.mocked(savePatient).mock.calls.at(-1)![0];
  expect(saved.meglevoImplantatumok).toEqual({ '11': '', '36': 'Másik implantátum' });
  expect(saved.nemIsmertPoziciokbanImplantatumRészletek).toBe('Régi szabadszavas megjegyzés');
  expect((screen.getByRole('checkbox', { name: 'Implantátum: 11. pozíció' }) as HTMLInputElement).checked).toBe(true);
});

it.each([
  { tooth: 24, expected: { '11': 'Korábbi leírás', '24': '' } },
  { tooth: 11, expected: {} },
])('a pozíció ($tooth) kapcsolása más mező szerkesztése nélkül is automatikusan ment', async ({ tooth, expected }) => {
  const patient = patientSchema.parse({ id: 'implant-toggle-test', nev: 'Teszt', meglevoImplantatumok: { '11': 'Korábbi leírás' } });
  render(<PatientForm patient={patient} onSave={vi.fn()} onCancel={vi.fn()} showOnlySections={['betegvizsgalat']} />);
  fireEvent.click(screen.getByRole('checkbox', { name: `Implantátum: ${tooth}. pozíció` }));
  await waitFor(() => expect(savePatient).toHaveBeenCalled(), { timeout: 3000 });
  expect(vi.mocked(savePatient).mock.calls.at(-1)![0].meglevoImplantatumok).toEqual(expected);
});
