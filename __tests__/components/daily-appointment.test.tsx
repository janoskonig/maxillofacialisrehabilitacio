import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AppointmentOutcomeList } from '@/components/appointments/AppointmentOutcomeList';
import { PatientTabsNav } from '@/components/PatientTabsNav';

vi.mock('next/navigation', () => ({ useRouter: () => ({push: vi.fn()}) }));
vi.mock('@/contexts/ToastContext', () => ({ useToast: () => ({confirm:vi.fn(),showToast:vi.fn()}) }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const appointment = {
  id:'visit', rowVersion:'132', episodeId:'episode', patientId:'patient', patientName:'Minta Anna',
  startTime:'2026-12-13T09:00:00Z', durationMinutes:45, patientTaj:null, cim:null, teremszam:null,
  phaseLabels:['Lenyomatvétel','Színválasztás'], completionNotes:'Megőrzendő bejegyzés',
};

describe('Mai nap', () => {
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
  it('has four chart destinations with a stable appointment context', () => {
    render(<PatientTabsNav patientId="patient" episodeId="episode" appointmentId="visit" activeTab="torzsadatok"/>);
    expect(screen.getAllByRole('link')).toHaveLength(4);
    expect(screen.getByRole('link',{name:'Karton'}).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('link',{name:'Kezelések'}).getAttribute('href')).toBe('/patients/patient/episodes?episodeId=episode&appointmentId=visit');
  });
});
