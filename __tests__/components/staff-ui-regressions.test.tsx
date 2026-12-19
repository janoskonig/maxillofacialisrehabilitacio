import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { UserManagementTab } from '@/app/admin/_components/UserManagementTab';
import { StaffUserContext } from '@/contexts/StaffUserContext';
import { AppShell } from '@/components/layout/AppShell';
import { FeedbackProvider } from '@/components/FeedbackContext';
import { CommandPalette } from '@/components/CommandPalette';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { CalendarFilters } from '@/components/CalendarFilters';
import { MonthView } from '@/components/MonthView';
import { WeekView } from '@/components/WeekView';
import { DayView } from '@/components/DayView';
import { MessagesShell } from '@/components/mobile/MessagesShell';
import { PatientTabsNav } from '@/components/PatientTabsNav';
import { APPOINTMENT_STATUS_VALUES } from '@/lib/appointment-status';
import { calendarStatus, groupCalendarHours, type CalendarAppointment } from '@/lib/calendar-view';
import { clinicDateKey, clinicTime } from '@/lib/datetime';
import { getCachedUser, getCurrentUser, resetUserSession } from '@/lib/auth';

const push = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }), usePathname: () => '/patients/new', useSearchParams: () => new URLSearchParams() }));
vi.mock('@/hooks/useBreakpoint', () => ({ useBreakpoint: () => 'mobile' }));

afterEach(() => {
  cleanup();
  resetUserSession();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('Budapest clinic time', () => {
  it.each([
    ['2026-03-28T23:15:00Z', '2026-03-29', '00:15'],
    ['2026-03-29T22:15:00Z', '2026-03-30', '00:15'],
    ['2026-10-24T22:30:00Z', '2026-10-25', '00:30'],
    ['2026-10-25T22:30:00Z', '2026-10-25', '23:30'],
  ])('keeps the clinic day at %s', (instant, day, time) => {
    expect(clinicDateKey(new Date(instant))).toBe(day);
    expect(clinicTime(instant)).toBe(time);
  });
});

describe('Patient selection and modal navigation', () => {
  it('resets the selected portal account as soon as the admin changes the search, including on failure', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn(async (url: string) => ({
      ok: !url.includes('q=missing'),
      json: async () => ({ patients: [{ id: 'one', nev: 'Első beteg' }] }),
    })));
    await act(async () => {
      render(<StaffUserContext.Provider value={{ id: 'staff', role: 'admin', email: 'staff@example.test' }}>
        <UserManagementTab />
      </StaffUserContext.Provider>);
    });
    const input = screen.getByLabelText(/Beteg keresése/);
    const enter = screen.getByRole('button', { name: 'Belépés betegként' });
    fireEvent.change(input, { target: { value: 'first' } });
    await act(() => vi.advanceTimersByTimeAsync(350));
    fireEvent.change(screen.getByLabelText('Válasszon beteget'), { target: { value: 'one' } });
    expect(enter).toBeEnabled();
    fireEvent.change(input, { target: { value: 'missing' } });
    expect(enter).toBeDisabled();
    expect(screen.queryByText('Első beteg')).not.toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(350));
    expect(screen.getByRole('alert')).toHaveTextContent('A betegkeresés nem sikerült');
    expect(enter).toBeDisabled();
    expect(screen.queryByText('Nincs találat')).not.toBeInTheDocument();
  });

  it('removes stale patient results during debounce and on failure, and exposes the active option', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ patients: [{ id: 'one', nev: 'Első beteg' }] }) })
      .mockResolvedValueOnce({ ok: false }));
    render(<CommandPalette role="admin" onNavigate={push} />);
    fireEvent.keyDown(window, { ctrlKey: true, key: 'k' });
    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'első beteg' } });
    await act(() => vi.advanceTimersByTimeAsync(310));
    const option = screen.getByRole('option', { name: /Első beteg/ });
    expect(input).toHaveAttribute('aria-activedescendant', option.id);
    fireEvent.change(input, { target: { value: 'másik beteg' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.queryByText('Első beteg')).not.toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(310));
    expect(screen.getByRole('alert')).toHaveTextContent('sikertelen');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(push).not.toHaveBeenCalled();
  });

  it('checks unsaved work before mobile navigation, a palette action or signing out', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({}) })));
    const check = vi.fn().mockResolvedValue(false);
    await act(async () => {
      render(<FeedbackProvider><AppShell title="Új beteg" beforeLeaveRef={{ current: check }}
        authenticatedUser={{ id: 'staff', role: 'admin', email: 'staff@example.test' }}>
        Űrlap
      </AppShell></FeedbackProvider>);
    });
    const today = screen.getByRole('button', { name: 'Mai nap' });
    await act(async () => { fireEvent.click(today); });
    fireEvent.keyDown(window, { ctrlKey: true, key: 'k' });
    await act(async () => { fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' }); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Kijelentkezés' })); });
    expect(check).toHaveBeenCalledTimes(3);
    expect(check).toHaveBeenLastCalledWith('logout');
    expect(push).not.toHaveBeenCalled();
    check.mockResolvedValue(true);
    await act(async () => { fireEvent.click(today); });
    expect(push).toHaveBeenCalledWith('/today');
  });

  it('starts on cancel, handles Escape and restores focus', () => {
    const cancel = vi.fn();
    const dialog = (open: boolean) => <><button>Megnyitás</button>
      <ConfirmDialog title="Törlés" message="Biztosan?" isOpen={open} onCancel={cancel} onConfirm={vi.fn()} /></>;
    const { rerender } = render(dialog(false));
    const trigger = screen.getByText('Megnyitás');
    trigger.focus();
    rerender(dialog(true));
    expect(screen.getByRole('alertdialog')).toHaveAccessibleName('Törlés');
    expect(screen.getByText('Mégse')).toHaveFocus();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(cancel).toHaveBeenCalledOnce();
    rerender(dialog(false));
    expect(trigger).toHaveFocus();
  });

  it.each(['stadiumok', 'epizod', 'aftercare', 'anamnezis'] as const)(
    'highlights the exam on %s and keeps the selected episode', activeTab => {
      render(<PatientTabsNav patientId="p" activeTab={activeTab} episodeId="e2" />);
      expect(screen.getByRole('link', { current: 'page' })).toHaveAccessibleName('Anamnézis és vizsgálat');
      expect(screen.getByRole('link', { current: 'page' })).toHaveAttribute('href', '/patients/p/view?panel=exam&episodeId=e2');
      expect(screen.getByRole('link', { name: 'Alapadatok' })).toHaveAttribute('href', '/patients/p/view?episodeId=e2');
    },
  );

  it('limits chart tabs to permitted views and carries the caller’s layout classes', () => {
    render(<PatientTabsNav patientId="p" activeTab="attekintes" showStadiumok={false} className="mb-2" />);
    const nav = screen.getByRole('navigation', { name: 'Betegkarton fülei' });
    expect(nav).toHaveClass('mb-2');
    expect(within(nav).getAllByRole('link').map(link => link.textContent)).toEqual(['Alapadatok', 'Dokumentumok']);
  });

  it('uses the unsaved-changes hooks and preserves encoded episode and appointment context', () => {
    const onTabChange = vi.fn();
    const onNavigate = vi.fn();
    const props = { patientId: 'patient/a', episodeId: 'a+b', appointmentId: 'v 1', activeTab: 'attekintes' as const, onNavigate };
    const { rerender } = render(<PatientTabsNav {...props} onTabChange={onTabChange} />);
    fireEvent.click(screen.getByRole('link', { name: 'Anamnézis és vizsgálat' }));
    fireEvent.click(screen.getByRole('link', { name: 'Dokumentumok' }));
    expect(onTabChange.mock.calls).toEqual([['anamnezis'], ['adminisztracio']]);
    expect(onNavigate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('link', { name: 'Kezelési terv és időpont' }));
    expect(onNavigate).toHaveBeenLastCalledWith('/patients/patient%2Fa/planner?episodeId=a%2Bb&appointmentId=v+1');
    rerender(<PatientTabsNav {...props} />);
    fireEvent.click(screen.getByRole('link', { name: 'Dokumentumok' }));
    expect(onNavigate).toHaveBeenLastCalledWith('/patients/patient%2Fa/view?panel=documents&episodeId=a%2Bb&appointmentId=v+1');
  });

  it('switches the compact inbox between the list and the selected thread', () => {
    const back = vi.fn();
    const start = vi.fn();
    const shell = (id?: string) => <MessagesShell listTitle="Orvosok" conversationsList="Lista"
      onNewChat={start} onBack={back} detailHeader={<span>{id}</span>} showDetail={!!id} detailContent="Üzenetek" />;
    const { rerender } = render(shell());
    fireEvent.click(screen.getByRole('button', { name: 'Új beszélgetés' }));
    expect(start).toHaveBeenCalledOnce();
    rerender(shell('Alfa'));
    fireEvent.click(screen.getByRole('button', { name: 'Vissza' }));
    expect(back).toHaveBeenCalledOnce();
    rerender(shell());
    expect(screen.getByText('Lista')).toBeInTheDocument();
    rerender(shell('Béta'));
    expect(screen.getByText('Béta')).toBeInTheDocument();
    expect(screen.queryByText('Lista')).not.toBeInTheDocument();
  });

  it('shares in-flight identity requests and ignores responses from the previous session', async () => {
    let finish!: (value: Response) => void;
    const pending = new Promise<Response>(resolve => { finish = resolve; });
    const fetcher = vi.fn().mockReturnValueOnce(pending)
      .mockResolvedValueOnce({ ok: true, json: async () => ({ user: { id: 'new' } }) });
    vi.stubGlobal('fetch', fetcher);
    const first = getCurrentUser();
    expect(getCurrentUser()).toBe(first);
    expect(fetcher).toHaveBeenCalledOnce();
    resetUserSession();
    await getCurrentUser();
    finish(new Response(JSON.stringify({ user: { id: 'old' } })));
    expect(await first).toBeNull();
    expect(getCachedUser()?.id).toBe('new');
  });
});

const now = new Date(2026, 11, 14, 12);
const visit = (time: string): CalendarAppointment => ({
  id: time, startTime: '2026-12-14T' + time + ':00+01:00',
  patientName: 'Minta ' + time, patientTaj: null, dentistEmail: 'demo@example.test',
});
const visits = ['09:05', '09:20', '09:35', '10:00', '18:15', '06:50'].map(visit);
const props = { currentDate: now, appointments: visits, appointmentsByDate: { '2026-12-14': visits } };

describe('Calendar behavior', () => {
  it('includes early, concurrent and evening starts, keeping adjacent hours in separate rows', () => {
    const open = vi.fn();
    render(<WeekView {...props} onAppointmentClick={open} />);
    expect(screen.getAllByRole('button')).toHaveLength(6);
    const nine = screen.getByText('09:00').parentElement!;
    expect(within(nine).getAllByRole('button')).toHaveLength(3);
    expect(within(nine).queryByText(/10:00/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /18:15/ }));
    expect(open).toHaveBeenCalledWith(visits[4]);
  });

  it('groups actual instants in Budapest across summer and winter', () => {
    const winter = { ...visit('01:00'), startTime: '2026-12-13T23:15:00Z' };
    const summer = { ...visit('02:00'), startTime: '2026-07-14T22:15:00Z' };
    expect(groupCalendarHours([winter, summer]).get(0)).toHaveLength(2);
  });

  it('shows one empty day message, and still allows a full-day view on populated dates', () => {
    const { rerender } = render(<DayView currentDate={now} appointments={[]} appointmentsByDate={{}} />);
    expect(screen.getAllByText(/Nincs időpont/)).toHaveLength(1);
    expect(screen.queryByText('00:00')).not.toBeInTheDocument();
    rerender(<DayView {...props} />);
    expect(screen.getByText('18:15')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Teljes nap' }));
    expect(screen.getByText('00:00')).toBeVisible();
  });

  it('keeps month visit and date actions independent', () => {
    const open = vi.fn(), date = vi.fn();
    render(<MonthView {...props} onAppointmentClick={open} onDateClick={date} />);
    fireEvent.click(screen.getByRole('button', { name: /Minta 09:05/ }));
    expect(open).toHaveBeenCalledOnce();
    expect(date).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /6 időpont/ }));
    expect(date).toHaveBeenCalledOnce();
  });

  it('does not apply until confirmed and exposes all outcome and approval states', () => {
    const apply = vi.fn();
    render(<CalendarFilters dentists={[]} selectedDentist={null} selectedStatus={null}
      onStatusChange={apply} onDentistChange={vi.fn()} onClear={vi.fn()} />);
    const trigger = screen.getByRole('button', { name: 'Szűrők' });
    fireEvent.click(trigger);
    const select = screen.getByLabelText('Státusz');
    for (const appointmentStatus of APPOINTMENT_STATUS_VALUES) {
      expect(screen.getByRole('option', { name: calendarStatus({ ...visit('12:00'), appointmentStatus }).label }))
        .toHaveValue(appointmentStatus);
    }
    fireEvent.change(select, { target: { value: 'unsuccessful' } });
    fireEvent.click(screen.getByText('Mégse'));
    expect(apply).not.toHaveBeenCalled();
    fireEvent.click(trigger);
    expect(screen.getByLabelText('Státusz')).toHaveValue('');
    fireEvent.change(screen.getByLabelText('Státusz'), { target: { value: 'approval_pending' } });
    fireEvent.click(screen.getByText('Alkalmaz'));
    expect(apply).toHaveBeenCalledWith('approval_pending');
    expect(calendarStatus({ ...visit('12:00'), approvalStatus: 'pending' }).label).toBe('Válaszra vár');
  });
});
