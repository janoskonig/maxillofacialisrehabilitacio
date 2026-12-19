// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { GET, POST } from '@/app/api/episodes/[id]/work-phases/route';

const m = vi.hoisted(() => ({
  query: vi.fn(), release:vi.fn(), audit:vi.fn(), slide:vi.fn(), repair:vi.fn(), project:vi.fn(),
  treatment:{toothNumber:12, treatmentCode:'korona'},
}));
vi.mock('@/lib/db',()=>({ getDbPool:()=>({query:m.query,connect:async()=>({query:m.query, release:m.release})}) }));
vi.mock('@/lib/schema-probe',()=>({probeColumnExists:async()=>true}));
vi.mock('@/lib/work-phase-audit',()=>({insertWorkPhaseAudit:m.audit}));
vi.mock('@/lib/scheduling-events',()=>({emitSchedulingEvent:vi.fn()}));
vi.mock('@/lib/scheduling-integrity',()=>({autoRepairSchedulingIntegrity:m.repair,getLostAppointmentWorkPhaseIds:async()=>[]}));
vi.mock('@/lib/visit-appointment-sync',()=>({
  slidePlanOntoAppointmentsTx:m.slide,planSlideChanged:()=>false,renumberPhasesByVisitOrder:vi.fn(),
  syncVisitAppointment:vi.fn(),listUnattachedAppointments:async()=>[],
}));
vi.mock('@/lib/slot-intent-projector',()=>({projectRemainingSteps:m.project}));
vi.mock('@/lib/episode-work-phase-select',()=>({getFullWorkPhaseQuery:async()=>({rows:[{id:'phase'}]})}));
vi.mock('@/lib/episode-visits',()=>({listEpisodeVisits:async()=>[],createEpisodeVisit:async()=>({id:'visit',seq:1})}));
vi.mock('@/lib/legal/patient-data-access-log',()=>({maybeLogPatientAccess:vi.fn()}));
vi.mock('@/lib/auth-server',async original=>{
  const auth=async()=>({userId:'user',email:'doctor@example.test',role:'admin'});
  return {...await original<typeof import('@/lib/auth-server')>(),requireAuth:auth,requireRole:auth};
});

const id='11111111-2222-4333-8444-555555555555';
const url='http://test.local/api/episodes/'+id+'/work-phases';
function transfer(code:string){
  return POST(new NextRequest(url,{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({label:'Korona – 12',visitId:'visit',planTreatment:{...m.treatment,treatmentCode:code}})}),{params:{id}});
}
beforeEach(()=>{
  vi.clearAllMocks();
  m.query.mockImplementation(async (sql:string)=>{
    const rows = sql.includes('FROM patient_episodes') ? [{id,status:'open'}]
      : sql.includes('MAX(') ? [{max_seq:0,max_idx:0}]
      : sql.includes('FROM prosthesis_plan_versions') ? [{version:7,content:{treatments:[m.treatment]}}]
      : sql.includes('FROM episode_visits') ? [{id:'visit'}]
      : sql.includes('INSERT INTO episode_work_phases') ? [{id:'phase'}] : [];
    return {rows,rowCount:rows.length};
  });
});

describe('Clinical plan to visit',()=>{
  it.each(['header', 'readOnly', 'simulation'])('does not reassign bookings or repair records when opening the workspace via %s',async mode=>{
    const request = mode === 'header'
      ? new NextRequest(url,{headers:{'X-Plan-Read-Only':'1'}})
      : new NextRequest(url+'?'+mode+'=1');
    const result=await GET(request,{params:{id}});
    expect(result.status).toBe(200);
    expect(m.slide).not.toHaveBeenCalled();
    expect(m.repair).not.toHaveBeenCalled();
    expect(m.audit).not.toHaveBeenCalled();
    expect(m.query.mock.calls.every(([sql])=>sql.trim().startsWith('SELECT'))).toBe(true);
  });
  it('copies a procedure into the requested visit atomically with the tooth and audit entry',async()=>{
    expect((await transfer('korona')).status).toBe(201);
    expect(m.query).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO episode_work_phase_teeth'),['phase','12']);
    expect(m.audit).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({reason:expect.stringContaining('7. változatából')}));
    const statements=m.query.mock.calls.map(([sql])=>sql);
    expect(statements.at(-1)).toBe('COMMIT');
    expect(statements.join(' ')).not.toMatch(/INSERT INTO (?:clinical_dental_states|prosthesis_plan_versions|appointments)/);
  });
  it('rolls back stale interventions without creating a visit or work phase',async()=>{
    expect((await transfer('huzas')).status).toBe(409);
    expect(m.query).toHaveBeenCalledWith('ROLLBACK');
    expect(m.audit).not.toHaveBeenCalled();
    expect(m.query.mock.calls.some(([sql])=>sql.includes('INSERT'))).toBe(false);
  });
});
