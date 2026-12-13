import { describe, expect, it } from 'vitest';
import { composePatientChart } from '@/lib/patient-chart/compose';
import { chartCommand, parseSurgeryDate } from '@/lib/patient-chart/model';
import { clinicalTemplate, type EpisodeClinicalReview } from '@/lib/episode-clinical/model';
import type { Patient } from '@/lib/types';

const patient = {id:crypto.randomUUID(),primerMutetLeirasa:'Korábbi műtét',mutetIdeje:'2012-01-15'} as Patient;
const op = {id:crypto.randomUUID(),procedure:'Műtét',occurredOn:'2013-01-01',approximateDate:'',indication:'',institution:'',source:'Műtéti leírás'};
function review(day:string,version:number,procedure='Műtét'):EpisodeClinicalReview{
  return {id:crypto.randomUUID(),patientId:patient.id!,episodeId:crypto.randomUUID(),version,effectiveOn:day,source:'Vizsgálat',
    recorder:'Orvos',recordedBy:crypto.randomUUID(),recordedAt:'2026-03-01T10:00:00Z',sourceReviewId:null,note:'',
    content:{...clinicalTemplate(patient,'traumás sérülés'),surgicalHistory:'documented',surgeries:[{...op,procedure}]}};
}

describe('chart projection',()=>{
  it('keeps distinct same-day procedures while combining only identical copies with shared origin',()=>{
    const first=review('2025-03-01',1), second=review('2025-03-02',1);
    second.content.surgeries.push({...op,id:crypto.randomUUID()});
    const chart=composePatientChart(patient,[],[first,second],[],true);
    expect(chart.reason).toBeNull();
    expect(chart.surgeries).toHaveLength(3);
    expect(chart.surgeries.find(s=>s.surgery.id===op.id)?.sources).toHaveLength(2);
    expect(chart.surgeries.find(s=>s.surgery.procedure==='Korábbi műtét')?.sources).toHaveLength(3);
    expect(first.content.surgeries).toEqual([op]);
  });
  it('compares same-day reviews across treatments by the recording time before the version',()=>{
    const morning=review('2025-03-01',10,'Korábbi állapot');
    const afternoon=review('2025-03-01',1,'Későbbi állapot');
    morning.recordedAt='2025-03-01T08:30:00Z';
    afternoon.recordedAt='2025-03-01T14:00:00Z';
    const chart=composePatientChart(patient,[],[morning,afternoon],[],true);
    expect(chart.exams.map(e=>e.id)).toEqual([afternoon.id,morning.id]);
    expect(chart.surgeries[0].surgery.procedure).toBe('Későbbi állapot');
  });
  it('breaks equal exam date and time ties by version, preserving corrections and negative findings',()=>{
    const backdated=review('2025-01-01',9,'Korábbi állapot');
    backdated.recordedAt='2026-06-01T10:00:00Z';
    const current=review('2025-03-01',2,'Pontosítás');
    const negative=review('2025-03-02',1);
    negative.content.surgeries=[];
    negative.content.surgicalHistory='none';
    const unknown=review('2025-03-03',1);
    unknown.content.surgeries=[];
    unknown.content.surgicalHistory='unknown';
    const chart=composePatientChart(patient,[],[backdated,current,negative,unknown,review('2025-03-01',1)],[],true);
    expect(chart.exams.map(e=>e.surgicalHistory)).toEqual(['unknown','none','documented','documented','documented']);
    expect(chart.surgeries[0].surgery.procedure).toBe('Pontosítás');
    expect(chart.surgeries[0].previous.map(i=>i.surgery.procedure)).toEqual(['Műtét','Korábbi állapot']);
  });
  it('retains the original snapshot when a legacy form later changes its own field',()=>{
    const first=composePatientChart(patient,[],[],[],true);
    const previous=first.surgeries[0].surgery;
    const corrected={...previous,procedure:'Pontosított műtét'};
    const next=composePatientChart({...patient,primerMutetLeirasa:'Másik leírás'},[],[],[{
      command:{kind:'surgery',requestKey:crypto.randomUUID(),expected:first.expected,isNew:false,surgery:corrected},
      previous, recorder:'Tesztelő', recordedAt:'2026-03-01T10:00:00Z'
    }],true);
    expect(next.surgeries).toHaveLength(2);
    expect(next.surgeries.find(s=>s.surgery.id===corrected.id)?.previous[0].surgery).toEqual(previous);
  });
  it('does not replace a partial finding with a different visit',()=>{
    const current=review('2025-03-01',1), earlier=review('2025-02-01',2);
    current.content.dental={...current.content.dental!,meglevoFogak:{11:{status:'M'}}};
    earlier.content.dental={...earlier.content.dental!,meglevoFogak:{11:{status:'M'},12:{status:'M'}}};
    const chart=composePatientChart(patient,[],[current,earlier],[],true);
    expect(chart.exams.map(e=>e.teeth)).toEqual([1,2]);
  });
  it('accepts a calendar day or a period, disallows malformed days, future dates and unrelated fields',()=>{
    expect(parseSurgeryDate('2012. 03. 01.')).toEqual({occurredOn:'2012-03-01',approximateDate:''});
    expect(parseSurgeryDate('2012')).toEqual({occurredOn:null,approximateDate:'2012'});
    expect(parseSurgeryDate('')).toEqual({occurredOn:null,approximateDate:''});
    expect(()=>parseSurgeryDate('2013-02-29')).toThrow();
    const command={kind:'surgery',isNew:true,surgery:op,requestKey:crypto.randomUUID(),expected:'a'.repeat(64)};
    expect(chartCommand.safeParse(command).success).toBe(true);
    expect(chartCommand.safeParse({...command,dental:{}}).success).toBe(false);
    expect(chartCommand.safeParse({...command,surgery:{...op,occurredOn:'2999-01-01'}}).success).toBe(false);
  });
});
