import { afterEach,expect,it,vi } from 'vitest';
import { cleanup,fireEvent,render,screen } from '@testing-library/react';
import { ProsthesisLifecycle } from '@/components/prosthesis-lifecycle/ProsthesisLifecycle';
vi.mock('@/contexts/ToastContext',()=>({useToast:()=>({confirm:vi.fn().mockResolvedValue(true)})}));
afterEach(()=>{cleanup();vi.unstubAllGlobals();localStorage.clear();});

it('routes episode planning to its dedicated page without duplicating the plan in the appliance registry',async()=>{
  localStorage.setItem('clinical-form-mode','expert');
  const data={patientName:'Tesztbeteg',episodes:[{id:'ep',case_title:'Felső epizód',status:'open'}],
    prostheses:[{id:'p',episode_id:'ep',label:'Felső végleges',jaw:'felso',role:'definitive',origin:'local'}],
    episodePlans:[{episodeId:'ep',jaw:'felso',treatmentPlanUpper:'Korábban mentett klinikai terv'}],
    events:[],repairs:[],conflicts:[],closureReview:[],episodeLinks:[{episode_id:'ep',prosthesis_id:'p',purpose:'construction'}],plans:[]};
  vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response(JSON.stringify(data),{headers:{'Content-Type':'application/json'}})));
  render(<ProsthesisLifecycle patientId="patient"/>);
  const link=await screen.findByRole('link',{name:'Kezelési terv megnyitása'});
  expect(link.getAttribute('href')).toBe('/patients/patient/planner?episodeId=ep&section=clinical');
  expect(screen.queryByRole('button',{name:'Új tervverzió'})).toBeNull();
  expect(screen.queryByRole('button',{name:/^Kezelési tervek$/})).toBeNull();
  expect(screen.queryByText('Korábban mentett klinikai terv')).toBeNull();
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(screen.queryByRole('group',{name:'Kitöltési mód'})).toBeNull();
  const details=screen.getByText('Státusz, előzmények és dokumentumok');
  expect(details.closest('details')?.open).toBe(false);
  fireEvent.click(details);
  expect(screen.getByRole('button',{name:'Klinikai idővonal'})).toBeTruthy();
});
