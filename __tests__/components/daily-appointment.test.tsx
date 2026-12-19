import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AppointmentOutcomeList } from '@/components/appointments/AppointmentOutcomeList';
import { PatientTabsNav } from '@/components/PatientTabsNav';
import TodaysAppointmentsPage from '@/app/today/page';
import type { ReactNode } from 'react';

const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('@/lib/auth', () => ({ getCurrentUser: async () => ({ id: 'test-user', role: 'admin' }) }));
vi.mock('@/components/layout/AppShell', () => ({ AppShell: ({ children }: { children: ReactNode }) => <main>{children}</main> }));
vi.mock('@/components/Dashboard', () => ({ Dashboard: () => null }));
vi.mock('@/components/staff/ReferredPatientsPanel', () => ({ ReferredPatientsPanel: () => null }));
vi.mock('@/contexts/ToastContext', () => ({ useToast: () => ({confirm:vi.fn(),showToast:vi.fn()}) }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });
const appointment = {
  id:'visit', rowVersion:'132', episodeId:'episode', patientId:'patient', patientName:'Minta Anna',
  startTime:'2026-12-13T09:00:00Z', durationMinutes:45, patientTaj:null, cim:null, teremszam:null,
  phaseLabels:['Lenyomatvétel','Színválasztás'], completionNotes:'Megőrzendő bejegyzés',
};

describe('Mai nap', () => {
  it('uses the new time for the upcoming card and repeats the crossed-out slot in the daily list', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-13T08:30:00Z'));
    const moved = { ...appointment, previousStartTime: '2026-12-13T07:00:00Z' };
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ appointments: [moved] })));
    render(<TodaysAppointmentsPage />);
    const card = (await screen.findByRole('heading', { name: 'Következő beteg' })).closest('section')!;
    expect(card.querySelector('s')?.textContent).toContain('08:00');
    expect(card.textContent).toMatch(/08:00.*10:00.*10:45.*45 perc/);
    expect(screen.getByRole('listitem').querySelector('s')?.textContent).toBe('08:00');
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
  });


  it('shows a crossed-out earlier slot above the current time without changing the calendar destination', () => {
    const moved = { ...appointment, previousStartTime: '2026-12-12T07:30:00Z' };
    const { rerender } = render(<AppointmentOutcomeList appointments={[moved]} />);
    const link = screen.getByRole('link', { name: /megnyitása a naptárban/ });
    expect(link.getAttribute('href')).toBe('/calendar?view=day&date=2026-12-13&appointmentId=visit');
    expect(link.querySelector('s')?.textContent).toBe('12.12. 08:30');
    expect(link.textContent).toMatch(/08:30.*10:00.*10:45/);
    expect(screen.getByText('10:00').closest('s')).toBeNull();

    rerender(<AppointmentOutcomeList appointments={[appointment]} />);
    expect(screen.getByRole('link', { name: /megnyitása a naptárban/ }).querySelector('s')).toBeNull();
  });

  it('opens the correct chart and never releases a slot on one tap', async () => {
    const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({appointment:{...appointment, appointmentStatus:'no_show'}}) });
    vi.stubGlobal('fetch', fetch);
    render(<AppointmentOutcomeList appointments={[appointment]}/>);
    expect(screen.getByText('Minta Anna').closest('a')?.getAttribute('href')).toBe('/patients/patient/view?appointmentId=visit&episodeId=episode');
    expect(screen.getByText('Lenyomatvétel, Színválasztás')).toBeTruthy();
    fireEvent.click(screen.getByRole('button',{name:/Kimenetel és részletek/}));
    fireEvent.click(screen.getByRole('button',{name:'Nem jelent meg'}));
    expect(fetch).not.toHaveBeenCalled();
    expect(screen.getByDisplayValue(appointment.completionNotes)).toBeTruthy();
    fireEvent.click(screen.getByRole('button',{name:'Mentés'}));
    await waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toMatchObject({appointmentStatus:'no_show',expectedVersion:'132',completionNotes:appointment.completionNotes});
  });
  it('keeps the clinical draft after an update conflict', async () => {
    const alert = vi.fn();
    vi.stubGlobal('alert',alert);
    vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response(JSON.stringify({error:'Ütközés'}), {status:409,headers:{'Content-Type':'application/json'}})));
    render(<AppointmentOutcomeList appointments={[appointment]}/>);
    fireEvent.click(screen.getByRole('button',{name:/Kimenetel és részletek/}));
    fireEvent.click(screen.getByRole('button',{name:'Teljesült'}));
    const input=screen.getByRole('textbox',{name:'Megjegyzés'});
    fireEvent.change(input, {target:{value:'Új megjegyzés'}});
    fireEvent.click(screen.getByRole('button',{name:'Mentés'}));
    await waitFor(() => expect(alert).toHaveBeenCalled());
    expect(screen.getByDisplayValue('Új megjegyzés')).toBeTruthy();
  });
  it.each(['Teljesült','Sikertelen próba'])('pins the original version after a refresh during %s', async label => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({error:'Ütközés'}), {status:409}));
    vi.stubGlobal('alert',vi.fn());
    vi.stubGlobal('fetch', fetch);
    const scheduled = {...appointment, stepCode:'phase'};
    const {rerender} = render(<AppointmentOutcomeList appointments={[scheduled]} />);
    fireEvent.click(screen.getByRole('button',{name:/Kimenetel és részletek/}));
    fireEvent.click(screen.getByRole('button',{name:label}));
    if (label === 'Sikertelen próba') {
      fireEvent.change(screen.getByLabelText('Sikertelen próba indoka'), {target:{value:'Új próba szükséges'}});
    }
    rerender(<AppointmentOutcomeList appointments={[{...scheduled,rowVersion:'251',completionNotes:'Másik mentés'}]} />);
    fireEvent.click(screen.getByRole('button',{name:/^Mentés/}));
    await waitFor(() => expect(window.alert).toHaveBeenCalled());
    expect(JSON.parse(fetch.mock.calls[0][1].body).expectedVersion).toEqual('132');
  });
  it('limits technicians to reading', () => {
    render(<AppointmentOutcomeList appointments={[appointment]} canEdit={false}/>);
    fireEvent.click(screen.getByRole('button',{name:/Részletek/}));
    expect(screen.queryByRole('button',{name:'Státusz és típus'})).toBeNull();
    expect(screen.queryByRole('button',{name:'Nem jelent meg'})).toBeNull();
  });
  it('keeps the same appointment across the chart and Treatment Flow', () => {
    render(<PatientTabsNav patientId="patient" episodeId="episode" appointmentId="visit" activeTab="torzsadatok"/>);
    const links = screen.getAllByRole('link');
    expect(links.map(link => link.textContent)).toEqual([
      'Alapadatok', 'Anamnézis és vizsgálat', 'Dokumentumok', 'Kezelési terv és időpont',
    ]);
    expect(links.map(link => link.getAttribute('href'))).toEqual([
      '/patients/patient/view?episodeId=episode&appointmentId=visit',
      '/patients/patient/view?panel=exam&episodeId=episode&appointmentId=visit',
      '/patients/patient/view?panel=documents&episodeId=episode&appointmentId=visit',
      '/patients/patient/planner?episodeId=episode&appointmentId=visit',
    ]);
    expect(screen.getByRole('link', { current: 'page' })).toBe(links[0]);
  });
  it('keeps an unmatched appointment on the record without opening another treatment in the planner', () => {
    render(<PatientTabsNav patientId="patient" appointmentId="unmatched" activeTab="adminisztracio" />);
    expect(screen.queryByRole('link', { name: 'Kezelési terv és időpont' })).toBeNull();
    const links = screen.getAllByRole('link');
    expect(links).toHaveLength(3);
    expect(links.every(link => link.getAttribute('href')?.includes('appointmentId=unmatched'))).toBe(true);
    expect(screen.getByRole('link', { current: 'page' }).textContent).toBe('Dokumentumok');
  });
});
