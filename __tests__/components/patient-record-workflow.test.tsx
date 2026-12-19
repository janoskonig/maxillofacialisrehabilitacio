import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { canNavigateAway } from '@/hooks/useUnsavedNavigation';
import { PatientForm } from '@/components/PatientForm';
import PatientViewPage from '@/app/patients/[id]/view/page';
import { ApiError, savePatient } from '@/lib/storage';
import { type Patient, patientSchema } from '@/lib/types';
import { calendarDate, civilDay, formatPatientPhone } from '@/lib/patient-form-values';

const toast = vi.hoisted(() => ({ confirm: vi.fn(), showToast: vi.fn() }));
const navigation = vi.hoisted(() => ({
  router: { push: vi.fn(), replace: vi.fn(), back: vi.fn() },
  search: new URLSearchParams('tab=torzsadatok&episodeId=current'),
  role: 'admin',
}));
vi.mock('next/navigation', () => ({
  useRouter: () => navigation.router, useParams: () => ({ id: 'test-record' }), useSearchParams: () => navigation.search,
}));
vi.mock('@/components/layout/AppShell', () => ({ AppShell: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock('@/components/PatientCommunicationTab', () => ({
  PatientCommunicationTab: ({ patientEmail }: { patientEmail: string | null }) => <div>{patientEmail}</div>,
}));
vi.mock('@/components/KezeloorvosDelegationWidget', () => ({ KezeloorvosDelegationWidget: () => null }));
vi.mock('@/components/PatientRegistrationDetails', () => ({ PatientRegistrationDetails: () => null }));
vi.mock('@/components/EpisodeStageCard', () => ({ EpisodeStageCard: () => null }));
vi.mock('@/contexts/ToastContext', () => ({ useToast: () => toast }));
vi.mock('@/lib/auth', () => ({ getCurrentUser: async () => ({ role: navigation.role }) }));
vi.mock('@/lib/storage', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/storage')>(), savePatient: vi.fn(),
}));

const original = patientSchema.parse({
  id: 'test-record', nev: 'Teszt', updatedAt: '2025-11-04T08:00:00.000Z',
  szuletesiDatum: '1999-12-14', nem: 'no', taj: '123-456-789', beutaloIndokolas: 'Korábbi indoklás',
});
const savedAt = '2025-11-04T09:00:00.000Z';

beforeEach(() => {
  navigation.role = 'admin';
  navigation.search = new URLSearchParams('tab=torzsadatok&episodeId=current');
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({
    patient: original, items: [], logs: [], tasks: [], users: [], institutions: [], episodes: [], quoteRequests: [], treatmentTypes: [], matches: [],
  })));
  vi.mocked(savePatient).mockImplementation(async patient => ({ ...patient, updatedAt: savedAt }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

function open(patient: Patient | null = original) {
  const beforeLeaveRef = { current: null as null | (() => Promise<boolean>) };
  const rendered = render(<PatientForm patient={patient} onSave={vi.fn()} onCancel={vi.fn()}
    minimalNewPatient={!patient} beforeLeaveRef={beforeLeaveRef}
    showOnlySections={patient ? ['alapadatok', 'szemelyes', 'beutalo'] : ['alapadatok', 'szemelyes']} />);
  const leave = async () => {
    let allowed = false;
    await act(async () => { allowed = await beforeLeaveRef.current!(); });
    return allowed;
  };
  return { ...rendered, leave };
}

it('keeps the selected local day at both DST boundaries', () => {
  for (const date of [new Date(2026, 2, 29), new Date(2026, 9, 25), new Date(2026, 11, 14)]) {
    expect(calendarDate(civilDay(date))).toEqual(date);
  }
  expect(civilDay(new Date(2026, 11, 14))).toBe('2026-12-14');
});

it('normalizes pasted and typed domestic phone numbers and rejects a bare prefix', () => {
  for (const number of ['06 20 123 4567', '+36 (20) 123-4567', '0036201234567', '201234567']) {
    expect(formatPatientPhone(number)).toBe('+36201234567');
  }
  expect(Array.from('06201234567').reduce((prev, digit) => formatPatientPhone(prev + digit), '')).toBe('+36201234567');
  expect(patientSchema.safeParse({ telefonszam: '+36' }).success).toBe(false);
  expect(patientSchema.safeParse({ telefonszam: '' }).success).toBe(true);
});

it.each([
  ['Telefonszám', '06 20 123 4567', 'telefonszam', '+36201234567'],
  ['TAJ', '987654321', 'taj', '987-654-321'],
  ['Születési dátum', '1999-12-15', 'szuletesiDatum', '1999-12-15'],
])('flushes a single %s change before leaving, preserving a reason-only referral', async (label, value, field, expected) => {
  const { leave } = open();
  expect(screen.getByLabelText('Van beutaló?')).toBeChecked();
  expect(screen.getByDisplayValue('Korábbi indoklás')).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
  expect(await leave()).toBe(true);
  expect(savePatient).toHaveBeenCalledTimes(1);
  expect(vi.mocked(savePatient).mock.calls[0][0]).toMatchObject({
    [field]: expected, beutaloIndokolas: original.beutaloIndokolas,
  });
  expect(await leave()).toBe(true);
  expect(savePatient).toHaveBeenCalledTimes(1);
});

it('opens all profile and referral fields directly and scopes a manual save', async () => {
  // Exercise the real request serializer against the mocked fetch. The schema
  // re-applies default arrays after validation, before storage narrows the body.
  const storage = await vi.importActual<typeof import('@/lib/storage')>('@/lib/storage');
  vi.mocked(savePatient).mockImplementationOnce(storage.savePatient);
  const { leave } = open({
    ...original, primerMutetLeirasa: 'Megőrzendő műtét',
    kezelesiTervFelso: [{ treatmentTypeCode: 'zarolemez', elkeszult: false }],
  });
  expect(screen.queryByRole('button', {name:'Szerkesztés'})).toBeNull();
  expect(screen.getByLabelText('Név')).toHaveValue('Teszt');
  expect(screen.getByLabelText('Város')).toBeEnabled();
  fireEvent.change(screen.getByLabelText('Beutaló orvos'), { target: { value: 'Minta Orvos' } });
  fireEvent.change(screen.getByLabelText('Beutaló intézmény'), { target: { value: 'Minta Klinika' } });
  fireEvent.click(screen.getByRole('button', { name: 'Beteg frissítése' }));
  await waitFor(() => expect(savePatient).toHaveBeenCalledOnce());
  const [saved, options] = vi.mocked(savePatient).mock.calls[0];
  expect(options).toMatchObject({ scope: 'profile-referral', source: 'manual' });
  expect(saved).toMatchObject({ beutaloOrvos: 'Minta Orvos', beutaloIntezmeny: 'Minta Klinika', beutaloIndokolas: 'Korábbi indoklás' });
  expect(saved).not.toHaveProperty('primerMutetLeirasa');
  const request = vi.mocked(fetch).mock.calls.find(([, init]) => init?.method === 'PUT')?.[1];
  expect(request?.headers).toMatchObject({ 'x-patient-section': 'profile-referral' });
  const body = JSON.parse(String(request?.body));
  expect(body).toMatchObject({ beutaloOrvos: 'Minta Orvos', beutaloIndokolas: 'Korábbi indoklás' });
  for (const field of ['kezelesiTervFelso', 'kezelesiTervAlso', 'kezelesiTervArcotErinto']) {
    expect(body).not.toHaveProperty(field);
  }
  expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes('/api/treatment-types'))).toBe(false);
  expect(await leave()).toBe(true);
});

it('removes referral values only after confirmation', async () => {
  const { leave } = open();
  const toggle = screen.getByLabelText('Van beutaló?');
  toast.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  await act(async () => { fireEvent.click(toggle); });
  expect(toggle).toBeChecked();
  expect(savePatient).not.toHaveBeenCalled();
  await act(async () => { fireEvent.click(toggle); });
  expect(toggle).not.toBeChecked();
  expect(await leave()).toBe(true);
  expect(savePatient).toHaveBeenCalledWith(
    expect.objectContaining({ beutaloOrvos: null, beutaloIntezmeny: null, beutaloIndokolas: null }),
    expect.objectContaining({ scope: 'profile-referral', source: 'auto' }),
  );
});

it('sends an undo after a previously acknowledged save and uses its new version', async () => {
  const { leave } = open();
  const field = screen.getByLabelText('Név');
  fireEvent.change(field, { target: { value: 'Módosított' } });
  await waitFor(() => expect(savePatient).toHaveBeenCalledTimes(1), { timeout: 2500 });
  fireEvent.change(field, { target: { value: original.nev } });
  await waitFor(() => expect(savePatient).toHaveBeenCalledTimes(2), { timeout: 2500 });
  expect(await leave()).toBe(true);
  expect(savePatient).toHaveBeenCalledTimes(2);
  expect(vi.mocked(savePatient).mock.calls[1][0]).toMatchObject({ nev: original.nev, updatedAt: savedAt });
});

it('retains the draft and blocks navigation when the write fails', async () => {
  const { leave } = open();
  vi.mocked(savePatient).mockRejectedValueOnce(new Error('Hálózati hiba'));
  fireEvent.change(screen.getByLabelText('Név'), { target: { value: 'Módosított' } });
  expect(await leave()).toBe(false);
  expect(screen.getByLabelText('Név')).toHaveValue('Módosított');
  fireEvent.click(screen.getByRole('button', { name: 'Újrapróbálás' }));
  await waitFor(() => expect(savePatient).toHaveBeenCalledTimes(2));
  expect(await leave()).toBe(true);
});

it('only sends the death date with a separate confirmation, never on a city change', async () => {
  const { leave } = open();
  fireEvent.change(screen.getByLabelText('Halál dátuma'), { target: { value: '2025-12-14' } });
  fireEvent.change(screen.getByLabelText('Város'), { target: { value: 'Tesztváros' } });
  expect(await leave()).toBe(true);
  expect(vi.mocked(savePatient).mock.calls[0][0]).not.toHaveProperty('halalDatum');
  toast.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const closeCare = screen.getByRole('button', { name: 'Ellátás lezárása…' });
  fireEvent.click(closeCare);
  await waitFor(() => expect(closeCare).toBeEnabled());
  expect(toast.confirm.mock.calls[0][0]).toContain('Teszt');
  expect(toast.confirm.mock.calls[0][0]).toContain('2025-12-14');
  expect(savePatient).toHaveBeenCalledTimes(1);
  fireEvent.click(closeCare);
  await waitFor(() => expect(savePatient).toHaveBeenCalledTimes(2));
  expect(vi.mocked(savePatient).mock.calls[1][0].halalDatum).toBe('2025-12-14');
  expect(vi.mocked(savePatient).mock.calls[1][1]).toMatchObject({ source: 'manual', confirmedDeathDate: '2025-12-14' });
});

it('retains the date and other required fields after a failed intake save', async () => {
  const { container } = open(null);
  vi.mocked(savePatient).mockRejectedValueOnce(new Error('Sikertelen mentés'));
  fireEvent.change(screen.getByLabelText('Név'), { target: { value: 'Teszt' } });
  fireEvent.change(screen.getByLabelText('TAJ'), { target: { value: '123456789' } });
  fireEvent.change(screen.getByLabelText('Nem'), { target: { value: 'no' } });
  fireEvent.change(screen.getByLabelText('Születési dátum'), { target: { value: '1999-12-14' } });
  fireEvent.submit(container.querySelector('#patient-form')!);
  await waitFor(() => expect(toast.showToast).toHaveBeenCalledWith(expect.stringContaining('Sikertelen mentés'), 'error'));
  expect(screen.getByLabelText('Születési dátum')).toHaveValue('1999-12-14');
  expect(screen.getByLabelText('Név')).toHaveValue('Teszt');
  expect(screen.getByLabelText('Nem')).toHaveValue('no');
  expect(screen.getByLabelText('TAJ')).toHaveValue('123-456-789');
});


it('does not replace conflicting edits until staff explicitly discard them', async () => {
  const { leave } = open();
  vi.mocked(savePatient).mockRejectedValueOnce(new ApiError({ message: 'Conflict', status: 409, code: 'STALE_WRITE' }));
  fireEvent.change(screen.getByLabelText('Név'), { target: { value: 'Módosított' } });
  expect(await leave()).toBe(false);
  toast.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const refresh = screen.getByRole('button', { name: /Helyi módosítások elvetése/ });
  fireEvent.click(refresh);
  await waitFor(() => expect(toast.confirm).toHaveBeenCalledTimes(1));
  expect(toast.confirm.mock.calls[0][0]).toContain('Név');
  expect(screen.getByLabelText('Név')).toHaveValue('Módosított');
  fireEvent.click(refresh);
  await waitFor(() => expect(screen.getByLabelText('Név')).toHaveValue('Teszt'));
  expect(await leave()).toBe(true);
  expect(savePatient).toHaveBeenCalledTimes(1);
});

it('does not overwrite a newer edit when a manual request finishes', async () => {
  const { container, leave } = open();
  let resolveSave!: (patient: Patient) => void;
  vi.mocked(savePatient).mockImplementationOnce(() => new Promise(resolve => { resolveSave = resolve; }));
  const name = screen.getByLabelText('Név');
  fireEvent.change(name, { target: { value: 'Első' } });
  fireEvent.submit(container.querySelector('#patient-form')!);
  await waitFor(() => expect(savePatient).toHaveBeenCalledTimes(1));
  fireEvent.change(name, { target: { value: 'Második' } });
  await act(async () => { resolveSave({ ...original, nev: 'Első', updatedAt: savedAt }); });
  expect(name).toHaveValue('Második');
  expect(await leave()).toBe(true);
  expect(vi.mocked(savePatient).mock.calls[1][0]).toMatchObject({ nev: 'Második', updatedAt: savedAt });
});


it('waits for a slow chart write before switching tabs and uses the saved email and selected episode', async () => {
  let resolveSave!: (patient: Patient) => void;
  vi.mocked(savePatient).mockImplementationOnce(() => new Promise(resolve => { resolveSave = resolve; }));
  const page = render(<PatientViewPage />);
  const [editContact] = await screen.findAllByRole('button', { name: 'Szerkesztés' });
  fireEvent.click(editContact);
  const email = await screen.findByLabelText(/^Email/);
  fireEvent.change(email, { target: { value: 'sample@example.test' } });
  fireEvent.click(screen.getByRole('link', { name: 'Üzenetek' }));
  await waitFor(() => expect(savePatient).toHaveBeenCalledTimes(1));
  expect(email).toBeInTheDocument();
  expect(navigation.router.push).not.toHaveBeenCalled();
  await act(async () => { resolveSave({ ...original, email: 'sample@example.test', updatedAt: savedAt }); });
  expect(navigation.router.push).toHaveBeenCalledWith('/patients/test-record/view?tab=kommunikacio&episodeId=current');
  expect(vi.mocked(savePatient).mock.calls[0][1]?.scope).toBe('profile');
  navigation.search = new URLSearchParams('tab=kommunikacio&episodeId=current');
  page.rerender(<PatientViewPage />);
  expect(await screen.findByText('sample@example.test')).toBeInTheDocument();
  expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith('/completeness'))).toHaveLength(2);
});

it('does not request the staff task panel for technicians and renders a read-only chart', async () => {
  navigation.role = 'technikus';
  navigation.search = new URLSearchParams('tab=attekintes');
  const page = render(<PatientViewPage />);
  const details = await screen.findByRole('button', { name: 'Törzsadatok' });
  expect(screen.queryByText(/Nyitott feladatok/)).not.toBeInTheDocument();
  expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).endsWith('/tasks'))).toBe(false);
  expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).endsWith('/chart'))).toBe(false);
  fireEvent.click(details);
  await waitFor(() => expect(navigation.router.push).toHaveBeenCalledWith(
    '/patients/test-record/view?tab=torzsadatok', { scroll: false },
  ));
  navigation.search = new URLSearchParams('tab=torzsadatok');
  page.rerender(<PatientViewPage />);
  await screen.findByText('Alapadatok');
  expect(screen.queryByText('Szerkesztés')).not.toBeInTheDocument();
  expect(screen.queryByText('Beteg frissítése')).not.toBeInTheDocument();
  expect(screen.queryByRole('textbox', { name: 'Név' })).not.toBeInTheDocument();
});

it('pauses profile autosave while confirming a discard and never retries the discarded edit on Back', async () => {
  const close = vi.fn();
  let confirm!: (answer: boolean) => void;
  toast.confirm.mockImplementationOnce(() => new Promise(resolve => { confirm = resolve; }));
  render(<PatientForm patient={original} showOnlySections={['alapadatok', 'szemelyes']}
    onSave={vi.fn()} onCancel={close} />);
  fireEvent.click(screen.getAllByRole('button', { name: 'Szerkesztés' })[0]);
  fireEvent.change(screen.getByLabelText('Név'), { target: { value: 'Elvetendő' } });
  fireEvent.click(screen.getByRole('button', { name: 'Mégse' }));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 1100)); });
  expect(savePatient).not.toHaveBeenCalled();
  await act(async () => { confirm(true); });
  expect(close).toHaveBeenCalledOnce();
  expect(screen.getByLabelText('Név')).toHaveValue(original.nev);
  expect(await canNavigateAway()).toBe(true);
  expect(savePatient).not.toHaveBeenCalled();
});

it('blocks navigation and duplicate requests during intake and never automatically repeats a lost POST', async () => {
  const { container, leave } = open(null);
  let fail!: (reason: Error) => void;
  vi.mocked(savePatient).mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject; }));
  for (const [label, value] of [['Név', 'Teszt'], ['TAJ', '123456789'], ['Nem', 'no'], ['Születési dátum', '1999-12-14']]) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  }
  const form = container.querySelector('#patient-form')!;
  fireEvent.submit(form);
  await waitFor(() => expect(savePatient).toHaveBeenCalledOnce());
  expect(await leave()).toBe(false);
  expect(toast.confirm).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'Mégse' })).toBeDisabled();
  await act(async () => { fireEvent.submit(form); });
  await act(async () => { fail(new TypeError('Hálózati hiba')); });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Beteg mentése' })).toBeEnabled());
  expect(savePatient).toHaveBeenCalledOnce();
  expect(screen.getByLabelText('Név')).toHaveValue('Teszt');
});
