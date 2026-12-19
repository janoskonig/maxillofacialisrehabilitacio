import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FlowDeviceForm } from '@/components/treatment-flow/FlowDeviceForm';

const mocks = vi.hoisted(() => ({ replace:vi.fn(), confirm:vi.fn(), initial:vi.fn(), user:vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace:mocks.replace }) }));
vi.mock('@/contexts/ToastContext', () => ({ useToast: () => ({ confirm:mocks.confirm, showToast:vi.fn() }) }));
vi.mock('@/contexts/StaffUserContext', () => ({ useStaffUser:mocks.user }));
vi.mock('@/components/prosthesis-lifecycle/ClinicalEntryForm', () => ({
  ClinicalEntryForm: ({ initial, onSave, onDirtyChange, onCancel }: any) => {
    mocks.initial(initial);
    return <><button onClick={()=>onDirtyChange(true)}>Módosítás</button>
      <button onClick={()=>void onSave(initial)}>Mentés</button><button onClick={onCancel}>Mégse</button></>;
  },
}));

const workspace = { episodes:[{ id:'e', status:'open' }], prostheses:[{id:'p', episode_id:'e', origin:'local', delivery_date:'2026-01-01'}], repairs:[], work:[] };
const props = { patientId:'patient', episodeId:'e', searchParams:{ episodeId:'e' }, onClose:vi.fn() };
beforeEach(()=>{
  mocks.user.mockReturnValue({role:'admin'});
  vi.stubGlobal('fetch', vi.fn(async (_url:string, init?:RequestInit) => Response.json(init?.method==='POST'?{ id:'saved', episodeId:'new' }:workspace)));
});
afterEach(()=>{cleanup();vi.unstubAllGlobals();vi.clearAllMocks();});

it('limits new local appliances to the chosen episode and guards unsaved edits', async () => {
  render(<FlowDeviceForm {...props} action="register"/>);
  fireEvent.click(await screen.findByText('Módosítás'));
  expect(mocks.initial).toHaveBeenLastCalledWith({action:'register',episodeId:'e',episodeMode:'existing',origin:'local'});
  mocks.confirm.mockResolvedValue(false);
  fireEvent.click(screen.getByText('Mégse'));
  await waitFor(()=>expect(mocks.confirm).toHaveBeenCalledOnce());
  expect(props.onClose).not.toHaveBeenCalled();
});
it('opens the episode returned by a standalone repair and submits only once', async ()=>{
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({...workspace, episodes:[]}));
  render(<FlowDeviceForm {...props} episodeId={undefined} action="repair" searchParams={{prosthesisId:'p'}}/>);
  const save = await screen.findByText('Mentés');
  fireEvent.click(save);
  fireEvent.click(save);
  await waitFor(()=>expect(mocks.replace).toHaveBeenCalledWith('/patients/patient/planner?episodeId=new&section=clinical'));
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(mocks.initial).toHaveBeenLastCalledWith(expect.objectContaining({ action:'repair', episodeId:null, prosthesisId:'p' }));
});
it.each([{role:'beutalo_orvos'}, {role:'admin', restrictedView:true}])('prevents plan editing for %o', async user=>{
  mocks.user.mockReturnValue(user);
  render(<FlowDeviceForm {...props} action="work"/>);
  expect(screen.getByRole('alert')).toBeTruthy();
  expect(fetch).not.toHaveBeenCalled();
});
it.each([{status:'completed'}, {status:'scheduled'}, {status:'pending',appointment_id:'a'}, {status:'pending',visit_booked:true},
  {status:'pending',episode_id:'other'}])('blocks an invalid work edit for %o',async state=>{
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({...workspace, work:[{ id:'w', episode_id:'e', ...state }]}));
  render(<FlowDeviceForm {...props} action="work" searchParams={{workPhaseId:'w'}}/>);
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(mocks.initial).not.toHaveBeenCalled();
  expect(fetch).toHaveBeenCalledTimes(1);
});
it('keeps phase identity and dependencies when editing pending work',async()=>{
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({...workspace, work:[{ id:'w', episode_id:'e', status:'pending',
    clinical_scope:'prosthesis', custom_label:'Próba', prosthesis_ids:['p'], requires_phase_ids:['first'] }]}));
  render(<FlowDeviceForm {...props} action="work" searchParams={{workPhaseId:'w'}}/>);
  await screen.findByText('Mentés');
  expect(mocks.initial).toHaveBeenLastCalledWith(expect.objectContaining({ workPhaseId:'w', episodeId:'e',
    scope:'prosthesis', label:'Próba', prosthesisIds:['p'], requiresPhaseIds:['first'] }));
});
