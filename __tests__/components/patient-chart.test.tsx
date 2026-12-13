import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { PatientOverviewTab } from '@/components/PatientOverviewTab';
import { ReviewChartImport } from '@/components/patient-chart/ReviewChartImport';
import { clinicalTemplate } from '@/lib/episode-clinical/model';
import { patientSchema } from '@/lib/types';
import { composePatientChart } from '@/lib/patient-chart/compose';
import type { ChartCommand } from '@/lib/patient-chart/model';

vi.mock('@/components/EpisodeStageCard',()=>({EpisodeStageCard:()=>null}));
afterEach(()=>{cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals();});

const patient = patientSchema.parse({id:crypto.randomUUID(),nev:'Teszt Elek',
  primerMutetLeirasa:'Korábbi műtét',mutetIdeje:'2019-01-01'});
const initial = composePatientChart(patient,[],[],[],true);
const json = (body:unknown,status=200) => ({ok:status<300,status,json:async()=>body});

it.each([false,true])('a kijelölt alkalomhoz tartozó időt, fázisokat és hivatkozásokat tartja meg, régi nézet: %s',async legacyView=>{
  const episodeId = crypto.randomUUID();
  const appointment = {id:crypto.randomUUID(),episodeId,startTime:'2026-04-04T10:00:00Z',durationMinutes:30,
    phaseLabels:['Lenyomat','Próba']};
  const episodes = [{id:episodeId,status:'open',title:'Kiválasztott kezelés',openedOn:'2026-03-01'}];
  const surgery = {...initial.surgeries[0].surgery,id:crypto.randomUUID(),procedure:'Új kartonműtét'};
  const revised = composePatientChart(patient,[],[],[{
    command:{kind:'surgery',isNew:true,surgery,requestKey:crypto.randomUUID(),expected:initial.expected},
    previous:null,recordedAt:'2026-04-04T10:00:00Z',recorder:'Tesztelő'
  }],true);
  const request = vi.fn(async(url:string)=>json(url.endsWith('/chart')?{...revised,episodes,legacyView}:{tasks:[],logs:[]}));
  vi.stubGlobal('fetch',request);
  render(<PatientOverviewTab patient={patient} selectedAppointment={appointment} onGoToTab={vi.fn()}/>);
  await screen.findByText('Új kartonműtét');
  expect(screen.getByText('Korábbi műtét')).toBeTruthy();
  expect(screen.getByText(/12:00–12:30/)).toBeTruthy();
  expect(screen.getByText('Lenyomat, Próba')).toBeTruthy();
  expect(screen.getByRole('link',{name:'Naptár'}).getAttribute('href')).toBe(
    '/calendar?view=day&date=2026-04-04&appointmentId='+appointment.id);
  expect(screen.getByRole('link',{name:'Kiválasztott kezelés'}).getAttribute('href')).toBe(
    `/patients/${patient.id}/episodes?episodeId=${episodeId}&appointmentId=${appointment.id}`);
  expect(request).not.toHaveBeenCalledWith(expect.stringContaining('/worklists/'),expect.anything());
  expect(!!screen.queryByRole('button',{name:'Műtét hozzáadása'})).toBe(!legacyView);
});

it('a böngésző Vissza gombja a kartonablak piszkozatát csak megerősítés után hagyja el',async()=>{
  history.replaceState({__NA:true},'', '/patients');
  history.pushState({__NA:true},'', '/patients/chart');
  const prompt = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
  vi.stubGlobal('confirm',prompt);
  vi.stubGlobal('fetch',vi.fn(async(url:string)=>json(url.endsWith('/chart')?initial:{items:[],tasks:[],logs:[]})));
  render(<PatientOverviewTab patient={patient} onGoToTab={vi.fn()}/>);
  fireEvent.click(await screen.findByRole('button',{name:'1. műtéti leírás szerkesztése'}));
  const field = screen.getByLabelText('Műtéti leírás') as HTMLTextAreaElement;
  fireEvent.change(field,{target:{value:'Piszkozat'}});
  history.back();
  await waitFor(()=>expect(prompt).toHaveBeenCalledOnce());
  expect(location.pathname).toBe('/patients/chart');
  expect(field.value).toBe('Piszkozat');
  history.back();
  await waitFor(()=>expect(prompt).toHaveBeenCalledTimes(2));
  await waitFor(()=>expect(location.pathname).toBe('/patients'));
});

it('kezelés nélkül megnyitja a korábbi műtétet, hiba után ugyanazt a mentést ismétli',async()=>{
  const requests: ChartCommand[] = [];
  const refreshed = vi.fn();
  vi.stubGlobal('fetch',vi.fn(async (url:string,options:RequestInit)=>{
    if (!url.endsWith('/chart')) return json({items:[],tasks:[],logs:[]});
    if (options.method!=='PATCH') return json(initial);
    const command: ChartCommand = JSON.parse(String(options.body));
    requests.push(command);
    if (requests.length===1) return json({error:'Átmeneti hiba'},500);
    return json({patient,chart:composePatientChart(patient,[],[],[{
      command,previous:initial.surgeries[0].surgery,recordedAt:'2026-04-04T10:00:00Z',recorder:'Tesztelő'
    }],true)});
  }));
  render(<PatientOverviewTab patient={patient} onGoToTab={vi.fn()} onPatientRefreshed={refreshed}/>);
  fireEvent.click(await screen.findByRole('button',{name:'1. műtéti leírás szerkesztése'}));
  const field = screen.getByLabelText('Műtéti leírás') as HTMLTextAreaElement;
  expect(field.value).toBe('Korábbi műtét');
  fireEvent.change(field,{target:{value:'Pontosított műtét'}});
  fireEvent.click(screen.getByText('Mentés'));
  await screen.findByText('Átmeneti hiba');
  expect(field.value).toBe('Pontosított műtét');
  fireEvent.click(screen.getByText('Újrapróbálás'));
  await waitFor(()=>expect(refreshed).toHaveBeenCalledWith(patient));
  expect(requests[0]).toEqual(requests[1]);
  expect(requests[0]).toMatchObject({kind:'surgery',isNew:false,surgery:{
    id:initial.surgeries[0].surgery.id,procedure:'Pontosított műtét',occurredOn:'2019-01-01'
  }});
  expect(screen.getByText('Pontosított műtét')).toBeTruthy();
  expect(screen.getByText('Korábbi műtét')).toBeTruthy();
});

it('klinikai jogosultság nélkül a törzsadatban meglévő leírás sem jelenik meg és a kartont sem kéri le',async()=>{
  const request = vi.fn(async()=>json({tasks:[],logs:[]}));
  vi.stubGlobal('fetch',request);
  render(<PatientOverviewTab patient={patient} onGoToTab={vi.fn()} canSeeClinical={false}/>);
  expect(request).not.toHaveBeenCalled();
  expect(screen.queryByText('Korábbi műtét')).toBeNull();
});

it('intézmény hiányában nem indít tiltott feladatlekérést',async()=>{
  const request = vi.fn(async(url:string)=>json(url.endsWith('/chart')?initial:{items:[],logs:[]}));
  vi.stubGlobal('fetch',request);
  render(<PatientOverviewTab patient={patient} onGoToTab={vi.fn()} canSeeTasks={false}/>);
  await screen.findByText('Korábbi műtét');
  expect(request).not.toHaveBeenCalledWith(expect.stringContaining('/tasks'),expect.anything());
});

it.each([1,2])('a kartonon %i aktív kezelésből közvetlenül a kiválasztott kezelést nyitja meg',async count=>{
  const episodes = Array.from({length:count},(_,i)=>({id:crypto.randomUUID(),status:'open',title:'Kezelés '+i,openedOn:'2026-03-01'}));
  vi.stubGlobal('fetch',vi.fn(async(url:string)=>json(url.endsWith('/chart')?{...initial,episodes}:{items:[],tasks:[],logs:[]})));
  render(<PatientOverviewTab patient={patient} onGoToTab={vi.fn()}/>);
  for (const ep of episodes) {
    const link=await screen.findByRole('link',{name:new RegExp(ep.title)});
    expect(link.getAttribute('href')).toBe(`/patients/${patient.id}/episodes?episodeId=${ep.id}`);
  }
});

it.each(['primerMutetLeirasa','veleszuletettMutetekLeirasa'] as const)(
  'a javított műtét a %s megfelelő előzményét csak jóváhagyással, csak a piszkozatban cseréli le',async field=>{
    const original = {...patient,primerMutetLeirasa:null,mutetIdeje:field==='primerMutetLeirasa'?'2019-01-01':null,
      [field]:'Korábbi műtét'};
    const first = composePatientChart(original,[],[],[],true);
    const previous = first.surgeries[0].surgery;
    const corrected = {...previous,procedure:'Javított műtét',source:'Zárójelentés',occurredOn:'2019-01-03'};
    const chart = composePatientChart(original,[],[],[{
      command:{kind:'surgery',isNew:false,surgery:corrected,requestKey:crypto.randomUUID(),expected:first.expected},
      previous,recordedAt:'2026-04-04T10:00:00Z',recorder:'Tesztelő'
    }],true);
    vi.stubGlobal('fetch',vi.fn(async()=>json(chart)));
    const confirm=vi.fn().mockReturnValueOnce(false).mockReturnValue(true);
    vi.stubGlobal('confirm',confirm);
    const onChange=vi.fn();
    const draft = clinicalTemplate(original,'traumás sérülés');
    const {rerender}=render(<ReviewChartImport patientId={patient.id!} value={draft} onChange={onChange}/>);
    const details=screen.getByText('Adatok átvétele a betegkartonról').closest('details')!;
    act(()=>{details.open=true;});
    const take=await screen.findByRole('button',{name:'Műtét átvétele'});
    fireEvent.click(take);
    expect(confirm).toHaveBeenCalledOnce();
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(take);
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({
      surgeries:[corrected],anamnesis:expect.objectContaining({[field]:null,mutetIdeje:null})
    }));
    expect(draft.anamnesis[field]).toBe('Korábbi műtét');
    expect(chart.surgeries[0].previous[0].surgery).toEqual(previous);
    const unrelated = {...draft,anamnesis:{...draft.anamnesis,[field]:'Másik műtét'}};
    rerender(<ReviewChartImport patientId={patient.id!} value={unrelated} onChange={onChange}/>);
    fireEvent.click(take);
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(onChange.mock.calls[1][0].anamnesis).toEqual(unrelated.anamnesis);
  });
