import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { PatientAppointmentsList } from '@/components/patient-portal/PatientAppointmentsList';
import { BookingModal } from '@/components/patient-portal/BookingModal';
import { CancellationModal } from '@/components/patient-portal/CancellationModal';
import { PortalDashboard } from '@/components/patient-portal/PortalDashboard';
import { PortalLogin } from '@/components/patient-portal/PortalLogin';
import { PatientDocumentsList } from '@/components/patient-portal/PatientDocumentsList';
import PatientPortalTasksPage from '@/app/patient-portal/tasks/page';
import { PatientProfileView } from '@/components/patient-portal/PatientProfileView';
import { ResearchConsentCard } from '@/components/patient-portal/ResearchConsentCard';
import { OHIP14Section } from '@/components/OHIP14Section';

const router = { push: vi.fn() };
const toast = vi.fn();
const confirm = vi.fn(async () => true);
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('@/contexts/ToastContext', () => ({ useToast: () => ({ showToast: toast, confirm }) }));
vi.mock('@/components/patient-portal/PortalLayout', () => ({ PortalLayout: ({ children }: { children: ReactNode }) => children }));
vi.mock('@/components/QuestionnaireReminderOptOutCard', () => ({ QuestionnaireReminderOptOutCard: () => null }));
vi.mock('@/components/patient-portal/PrivacyNoticeCard', () => ({ PrivacyNoticeCard: () => null }));
vi.mock('@/components/patient-portal/DisplayScaleCard', () => ({ DisplayScaleCard: () => null }));
vi.mock('@/components/patient-portal/HealthHabitsCard', () => ({ HealthHabitsCard: () => null }));

const patient = { id: 'test', nev: 'Teszt', nem: 'nem_ismert', szuletesiDatum: '1994-03-14T23:00:00.000Z' };
const file = (name: string) => new File(['mock'], name, { type: 'image/png' });
const failure = () => Response.json({ error: 'Hiba' }, { status: 500 });
const slot = {
  id: 'first', startTime: '2099-12-17T09:00:00Z', dentistName: 'Alfa',
  dentistEmail: 'alpha@example.test', cim: null, teremszam: '1',
};

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Patient portal account workflows', () => {
  it('continues to one form with guardian information for a minor and no guardian data for an adult', async () => {
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ exists: false }));
    vi.stubGlobal('fetch', fetch);
    render(<PortalLogin />);
    fireEvent.change(screen.getByLabelText('Email cím'), { target: { value: 'test@example.test' } });
    fireEvent.change(screen.getByLabelText('TAJ szám'), { target: { value: '123456789' } });
    fireEvent.click(screen.getByText('Folytatás'));
    const dob = await screen.findByLabelText(/Születési dátum/);
    expect(dob).toBeRequired();
    const minorDob = (new Date().getFullYear() - 3) + '-01-01';
    fireEvent.change(dob, { target: { value: minorDob } });
    const guardian = screen.getByLabelText(/Törvényes képviselő neve/);
    expect(guardian).toBeRequired();
    fireEvent.change(guardian, { target: { value: 'Test Guardian' } });
    fireEvent.change(dob, { target: { value: '1990-01-01' } });
    expect(screen.queryByLabelText(/Törvényes képviselő neve/)).toBeNull();
    fireEvent.change(screen.getByLabelText(/Név \*/), { target: { value: 'Test Adult' } });
    fireEvent.change(screen.getByLabelText(/^Nem \*/), { target: { value: 'nem_ismert' } });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Regisztráció' }));
    expect(await screen.findByRole('status')).toHaveTextContent('regisztráció sikerült');
    expect(fetch.mock.calls[1][0]).toBe('/api/patient-portal/auth/register');
    expect(JSON.parse(String(fetch.mock.calls[1][1]?.body))).not.toHaveProperty('torvenyesKepviseloNev');
  });

  it('uses the same birthday and sex in read and edit mode, including an older timestamp response', async () => {
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ patient }));
    vi.stubGlobal('fetch', fetch);
    render(<PatientProfileView />);
    expect(await screen.findByText('1994. március 15.')).toBeInTheDocument();
    expect(screen.getByText('Nem ismert')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Szerkesztés'));
    expect(screen.getByLabelText(/Születési dátum/)).toHaveValue('1994-03-15');
    expect(screen.getByLabelText(/^Nem \*/)).toHaveDisplayValue('Nem ismert');
    fireEvent.click(screen.getByText('Mentés'));
    await screen.findByText('Szerkesztés');
    const write = fetch.mock.calls.find(([, opts]) => opts?.method === 'PUT');
    expect(JSON.parse(String(write?.[1]?.body))).toMatchObject({ szuletesiDatum: '1994-03-15', nem: 'nem_ismert' });
  });

  it('requires a new deliberate choice after withdrawing research consent', async () => {
    let consentStatus = 'pending';
    vi.stubGlobal('fetch', vi.fn(async (_url, init) => {
      if (init.method === 'POST') consentStatus = JSON.parse(init.body).action === 'grant' ? 'granted' : 'withdrawn';
      return Response.json({ state: { consentStatus } });
    }));
    render(<ResearchConsentCard />);
    fireEvent.click(await screen.findByRole('checkbox'));
    fireEvent.click(screen.getByText('Hozzájárulás megadása'));
    fireEvent.change(await screen.findByLabelText(/Visszavonás indoka/), { target: { value: 'Teszt' } });
    fireEvent.click(screen.getByText('Hozzájárulás visszavonása'));
    expect(await screen.findByRole('status')).toHaveTextContent('Hozzájárulás visszavonva');
    expect(screen.getByRole('checkbox')).not.toBeChecked();
    expect(screen.getByText('Hozzájárulás megadása')).toBeDisabled();
  });
});

describe('Portal documents and tasks', () => {
  it('keeps task totals and the questionnaire link in sync without another status request', async () => {
    const href = '/patient-portal/ohip14?episodeId=active&timepoint=T0';
    const items = [{ taskType: 'ohip14', description: 'T0 – Teszt', href }];
    const fetch = vi.fn(async (url: string) => url.endsWith('/tasks')
      ? Response.json({ items, ohipStatusKnown: true })
      : Response.json({ patient, appointments: [], messages: [] }));
    vi.stubGlobal('fetch', fetch);
    const overview = vi.fn();
    render(<PortalDashboard onOverviewChange={overview} />);
    expect(await screen.findByText('1 nyitott feladat.')).toBeInTheDocument();
    await waitFor(() => expect(overview).toHaveBeenLastCalledWith({ patientName: patient.nev, ohipPending: true }));
    expect(screen.getByText('Kitöltendő kérdőív: T0 – Teszt')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Kérdőív kitöltése' }));
    expect(router.push).toHaveBeenCalledWith(href);
    expect(fetch.mock.calls.filter(([url]) => url.endsWith('/tasks'))).toHaveLength(1);
    expect(fetch.mock.calls.some(([url]) => /ohip14|stages/.test(url))).toBe(false);
  });

  it('does not present a partial questionnaire lookup as a confirmed empty list', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(Response.json({ items: [], ohipStatusKnown: false }))
      .mockResolvedValueOnce(Response.json({ items: [], ohipStatusKnown: true })));
    render(<PatientPortalTasksPage />);
    expect(await screen.findByRole('alert')).toHaveTextContent('OHIP-14');
    expect(screen.queryByText('Jelenleg nincs nyitott feladat.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Újrapróbálás' }));
    expect(await screen.findByText('Jelenleg nincs nyitott feladat.')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('only shows empty states after a successful retry', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(failure()).mockResolvedValueOnce(Response.json({ items: [] })));
    render(<PatientPortalTasksPage />);
    expect(await screen.findByRole('alert')).toHaveTextContent('nem sikerült');
    expect(screen.queryByText(/Jelenleg nincs/)).toBeNull();
    fireEvent.click(screen.getByText('Újrapróbálás'));
    expect(await screen.findByText('Jelenleg nincs nyitott feladat.')).toBeInTheDocument();
  });

  it('fulfills the selected request even when two documents have the same tag', async () => {
    const task = (id: string) => ({
      id, title: 'OP ' + id, sourceMessageId: 'message-' + id, taskType: 'document_upload', metadata: { documentTag: 'op' },
    });
    let items = [task('a'), task('b')];
    const uploads: FormData[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url, init) => {
      if (init.method === 'POST') {
        uploads.push(init.body);
        items = items.slice(1);
        return Response.json({ success: true });
      }
      return Response.json({ items });
    }));
    render(<PatientPortalTasksPage />);
    fireEvent.click(await screen.findByRole('button', { name: /Feltöltés – OP a/ }));
    fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: [file('one.png')] } });
    fireEvent.click(screen.getByText('Feltöltés (1 fájl)'));
    await waitFor(() => expect(screen.queryByText('OP a')).toBeNull());
    expect(screen.getByText('OP b')).toBeInTheDocument();
    expect(uploads[0].get('sourceMessageId')).toBe('message-a');
    expect(uploads[0].get('tags')).toBe('["op"]');
  });

  it('retries only the failed file and keeps unrelated open drafts', async () => {
    const posts: string[] = [];
    let listReads = 0;
    vi.stubGlobal('fetch', vi.fn(async (url, opts) => {
      if (url.endsWith('patient')) return Response.json({ patient });
      if (opts.method === 'POST') {
        posts.push(opts.body.get('file').name + ':' + opts.body.get('description'));
        return posts.length === 2 ? failure() : Response.json({ success: true });
      }
      listReads++;
      return Response.json({ documents: [] });
    }));
    render(<PatientDocumentsList />);
    fireEvent.click(await screen.findByRole('button', { name: /Feltöltés – OP/ }));
    fireEvent.click(screen.getByRole('button', { name: /Feltöltés – Önarckép/ }));
    const inputs = document.querySelectorAll('input[type=file]');
    fireEvent.change(inputs[0], { target: { files: [file('one.png'), file('two.png')] } });
    fireEvent.change(inputs[1], { target: { files: [file('three.png')] } });
    fireEvent.change(screen.getAllByRole('textbox')[0], { target: { value: 'note' } });
    fireEvent.click(screen.getByText('Feltöltés (2 fájl)'));
    await screen.findByRole('alert');
    expect(screen.queryByText('one.png')).toBeNull();
    expect(screen.getByText('two.png')).toBeInTheDocument();
    expect(screen.getByText('three.png')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Újrapróbálás (1 fájl)'));
    await waitFor(() => expect(screen.queryByText('two.png')).toBeNull());
    expect(posts).toEqual(['one.png:note', 'two.png:note', 'two.png:note']);
    expect(listReads).toBe(3);
    expect(toast).toHaveBeenCalledOnce();
  });
});

describe('Portal booking and questionnaires', () => {
  it('clears stale slots and retries the requested doctor', async () => {
    const doctors = [{ email: 'a', name: 'Alfa' }, { email: 'b', name: 'Béta' }];
    let attempts = 0;
    vi.stubGlobal('fetch', vi.fn(async url => {
      if (url.endsWith('appointments')) return Response.json({ appointments: [] });
      if (url.includes('dentistEmail=b')) {
        attempts++;
        return attempts === 1 ? failure() : Response.json({ timeSlots: [], doctors });
      }
      return Response.json({ timeSlots: [slot], doctors });
    }));
    render(<PatientAppointmentsList />);
    await screen.findByText('Foglalás');
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'b' } });
    await screen.findByRole('alert');
    expect(screen.queryByText('Foglalás')).toBeNull();
    fireEvent.click(screen.getByText('Újrapróbálás'));
    await screen.findByText(/Jelenleg nincs elérhető/);
    expect(screen.queryByText(/Foglaljon időpontot/)).toBeNull();
    expect(attempts).toBe(2);
  });

  it.each([['2099-01-15T09:00:00Z', '10:00'], ['2099-07-15T09:00:00Z', '11:00']])(
    'keeps clinic time in both dialogs for %s', (startTime, time) => {
      const row = { ...slot, startTime };
      const props = { onCancel: vi.fn(), onConfirm: vi.fn() };
      const { rerender } = render(<BookingModal timeSlot={row} {...props} />);
      expect(screen.getByRole('dialog')).toHaveTextContent(time);
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(props.onCancel).toHaveBeenCalledOnce();
      rerender(<CancellationModal appointment={row} {...props} />);
      expect(screen.getByRole('dialog')).toHaveTextContent(time);
    },
  );

  it('keeps cancelled visits in history and renders one dashboard card for the active visit', async () => {
    const appointments = [slot, { ...slot, id: 'cancelled', appointmentStatus: 'cancelled_by_patient', dentistName: 'Other' }];
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ appointments, patient })));
    const { unmount } = render(<PatientAppointmentsList />);
    const section = (await screen.findByText('Következő időpontok')).parentElement!;
    expect(within(section).queryByText(/Other/)).toBeNull();
    expect(screen.getByText('Lemondva')).toBeInTheDocument();
    unmount();
    render(<PortalDashboard />);
    await screen.findByText('Következő időpont');
    expect(screen.getByText('1. terem')).toBeInTheDocument();
    expect(screen.getByText('Lefoglalva')).toBeInTheDocument();
  });

  it.each([['Elfogadom', 'approve'], ['Elutasítom', 'reject']])(
    'separates pending offers and calls the existing %s action', async (label, action) => {
      let pending = true;
      const posts: string[] = [];
      vi.stubGlobal('fetch', vi.fn(async (url, init) => {
        if (init.method === 'POST') {
          posts.push(url);
          pending = false;
          return Response.json({ success: true });
        }
        if (url.endsWith('appointments')) return Response.json({ appointments: [
          { ...slot, approvalStatus: pending ? 'pending' : action === 'approve' ? 'approved' : 'rejected' },
        ] });
        return Response.json({ timeSlots: [] });
      }));
      render(<PatientAppointmentsList />);
      await screen.findByText('Válaszra váró időpontok');
      expect(screen.queryByText('Következő időpontok')).toBeNull();
      expect(screen.queryByText('Lemondás')).toBeNull();
      fireEvent.click(screen.getByText(label));
      await screen.findByText(action === 'approve' ? 'Elfogadva' : 'Elutasítva');
      expect(posts).toEqual(['/api/patient-portal/appointments/first/' + action]);
      expect(confirm).toHaveBeenCalledOnce();
    },
  );

  it('keeps all 14 answers editable through a failed write and refreshes the pending indicator only on success', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let writes = 0;
    vi.stubGlobal('fetch', vi.fn(async (url, init) => {
      if (init.method === 'POST') {
        writes++;
        return writes === 1 ? failure() : Response.json({ response: { timepoint: 'T0' } });
      }
      return Response.json({
        context: { episodeId: 'fake', episodeStatus: 'open', stageCode: 'STAGE_2', deliveryDate: null },
        responses: writes < 2 ? [] : [{ timepoint: 'T0' }],
      });
    }));
    const saved = vi.fn();
    window.addEventListener('portal-ohip-saved', saved, { once: true });
    render(<OHIP14Section patientId="fake" isPatientPortal />);
    fireEvent.click(await screen.findByText('Minden kérdés egy oldalon'));
    for (const answer of screen.getAllByText('Néha')) fireEvent.click(answer);
    expect(screen.queryByText('kitöltve')).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent('még nem küldte be');
    fireEvent.click(screen.getByText('OHIP-14 mentése'));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Hiba', 'error'));
    expect(saved).not.toHaveBeenCalled();
    const adjusted = screen.getAllByText('Soha')[0];
    fireEvent.click(adjusted);
    expect(adjusted).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByText('OHIP-14 mentése'));
    expect(await screen.findByText('kitöltve')).toBeInTheDocument();
    expect(saved).toHaveBeenCalledOnce();
    expect(window.localStorage.getItem('ohip14-draft-fake-fake-T0')).toBeNull();
  });

  it('shows a choice without loading an answer form for simultaneous episode windows', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      choices: [
        { episodeId: 'earlier', openedOn: '2025-01-02', deliveryDate: '2025-03-01', timepoint: 'T4' },
        { episodeId: 'later', openedOn: '2026-02-20', deliveryDate: null, timepoint: 'T0' },
      ], responses: [], context: null,
    })));
    render(<OHIP14Section patientId="fake" isPatientPortal />);
    const links = await screen.findAllByRole('link');
    expect(links.map(a => a.getAttribute('href'))).toEqual([
      '/patient-portal/ohip14?episodeId=earlier&timepoint=T4',
      '/patient-portal/ohip14?episodeId=later&timepoint=T0',
    ]);
    expect(screen.queryByRole('radiogroup')).toBeNull();
  });

  it('never replaces an expired linked follow-up with a later questionnaire', async () => {
    window.history.replaceState({}, '', '/patient-portal/ohip14?episodeId=prior&timepoint=T1');
    try {
      const fetch = vi.fn(async () => Response.json({
        context: { episodeId: 'prior', episodeStatus: 'closed', deliveryDate: new Date(Date.now() - 40 * 86400000) },
        responses: [],
      }));
      vi.stubGlobal('fetch', fetch);
      render(<OHIP14Section patientId="fake" isPatientPortal />);
      expect(await screen.findByText(/kérdőív már nem aktuális/)).toBeInTheDocument();
      expect(fetch).toHaveBeenCalledWith('/api/patient-portal/ohip14?episodeId=prior', { credentials: 'include' });
      expect(screen.queryByRole('radiogroup')).toBeNull();
    } finally {
      window.history.replaceState({}, '', '/');
    }
  });

  it('cancels the automatic OHIP advance on manual next and back', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      context: { episodeId: 'fake', episodeStatus: 'open', stageCode: 'STAGE_2', deliveryDate: null },
      responses: [],
    })));
    render(<OHIP14Section patientId="fake" isPatientPortal />);
    await screen.findByRole('radiogroup');
    vi.useFakeTimers();
    fireEvent.click(screen.getByRole('radio', { name: 'Néha' }));
    fireEvent.click(screen.getByText('Következő →'));
    act(() => { vi.advanceTimersByTime(400); });
    expect(screen.getByText('Kérdés 2 / 14')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: 'Néha' }));
    fireEvent.click(screen.getByText('← Előző'));
    act(() => { vi.advanceTimersByTime(400); });
    expect(screen.getByText('Kérdés 1 / 14')).toBeInTheDocument();
  });
});
