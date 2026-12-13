import { describe, expect, it, vi } from 'vitest';
import { researchObservations } from '@/lib/research-registry/chart-observations';

describe('research observation units',()=>{
  it('counts one eligible patient, two treatments, three examinations without cross-products or free-text fields',async()=>{
    const patient={id:crypto.randomUUID(),nev:'Tiltott név',source_day:'2023-02-01'};
    const first=crypto.randomUUID(),second=crypto.randomUUID();
    const row=(id:string)=>({patient_id:patient.id,source_id:id,source_day:'2025-01-05'});
    const query=vi.fn().mockResolvedValueOnce({rows:[row(first),row(second)]})
      .mockResolvedValueOnce({rows:[...([first,second,first].map((episode_id,i)=>({
        ...row(crypto.randomUUID()),episode_id,version:i+1,
      }))),{...row(crypto.randomUUID()),patient_id:'ineligible'}]});
    const p=await researchObservations({query},[patient],'patient');
    const t=await researchObservations({query},[patient],'treatment');
    const x=await researchObservations({query},[patient],'examination');
    expect(p.rows).toHaveLength(1);
    expect(p.rows[0]).toMatchObject({observationUnit:'patient',sourceDay:patient.source_day});
    expect(t.rows).toHaveLength(2);
    expect(x.rows).toHaveLength(3);
    expect(x.patientIds).toEqual([patient.id]);
    expect(x.rows[2]).toMatchObject({sourceDay:'2025-01-05',reviewVersion:3,treatmentKey:t.rows[0].observationKey});
    expect(JSON.stringify(x.rows)).not.toContain(patient.id);
    expect(JSON.stringify(x.rows)).not.toContain(patient.nev);
  });
});
