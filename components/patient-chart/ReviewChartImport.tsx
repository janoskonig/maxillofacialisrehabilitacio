'use client';

import { useState } from 'react';
import { useRemoteData } from '@/hooks/useRemoteData';
import { RemoteDataState } from '@/components/ui/RemoteDataState';
import type { EpisodeClinicalContent } from '@/lib/episode-clinical/model';
import type { PatientChart, SurgeryEntry } from '@/lib/patient-chart/model';
import { canonical } from '@/lib/prosthesis-lifecycle/model';

// Compare the draft only to this operation's own source snapshots. A correction can
// change every visible field, and another procedure may share its date or wording.
function matchingLegacy(entry:SurgeryEntry, draft:EpisodeClinicalContent['anamnesis']) {
  const versions = [entry,...entry.previous].map(v=>v.surgery).filter(s=>s.id===entry.surgery.id);
  const primary = !!(draft.primerMutetLeirasa || draft.mutetIdeje) && versions.some(s=>
    s.source==='Korábbi primer műtéti leírás' && s.procedure===(draft.primerMutetLeirasa||'') &&
    (s.occurredOn||s.approximateDate)===(draft.mutetIdeje||''));
  const congenital = !!draft.veleszuletettMutetekLeirasa && versions.some(s=>
    s.source==='Korábbi veleszületett műtéti összefoglaló' && s.procedure===draft.veleszuletettMutetekLeirasa &&
    !s.occurredOn && !s.approximateDate);
  return {primary,congenital};
}

/** Review only the explicit selection, never copy the current chart into a past finding on load. */
export function ReviewChartImport({patientId,value,onChange}:{
  patientId:string; value:EpisodeClinicalContent; onChange:(next:EpisodeClinicalContent)=>void;
}) {
  const [opened,setOpened] = useState(false);
  const remote = useRemoteData<PatientChart>(opened ? `/api/patients/${patientId}/chart` : null);
  const chart = remote.data?.patientId===patientId ? remote.data : null;
  const legacy = [value.anamnesis.mutetIdeje,value.anamnesis.primerMutetLeirasa,value.anamnesis.veleszuletettMutetekLeirasa].filter(Boolean);
  function importOne(entry:SurgeryEntry) {
    const {surgery} = entry;
    const current = value.surgeries.find(s=>s.id===surgery.id);
    const {primary,congenital} = matchingLegacy(entry,value.anamnesis);
    if ((current || primary || congenital) && !window.confirm(
      'Lecseréled a korábbi műtéti leírást a karton változatára ebben a piszkozatban? A mentett leletek és a karton előzményei megmaradnak.'
    )) return;
    const a = {...value.anamnesis};
    if (primary) { a.primerMutetLeirasa=null; a.mutetIdeje=null; }
    if (congenital) a.veleszuletettMutetekLeirasa=null;
    onChange({...value,anamnesis:a,surgicalHistory:'documented',
      surgeries:current ? value.surgeries.map(s=>s.id===surgery.id?surgery:s) : [...value.surgeries,surgery]});
  }
  return <div className="space-y-2 rounded-xl bg-slate-50 p-4 text-sm dark:bg-slate-900">
    {legacy.length>0&&<p className="whitespace-pre-wrap">Korábbi leírás · {legacy.join(' · ')}</p>}
    <details onToggle={event=>{if(event.currentTarget.open)setOpened(true);}}>
      <summary className="min-h-[44px] cursor-pointer py-3 font-semibold">Adatok átvétele a betegkartonról</summary>
      {opened&&<RemoteDataState status={remote.status} label="A közös karton" onRetry={remote.retry}>
        {chart&&<>
          <p>Csak a vizsgálat napján már ismert adatokat vedd át. A korábbi vizsgálatok és a karton változatlanok maradnak.</p>
          {chart.summary&&chart.summary!==value.anamnesis.kortortenetiOsszefoglalo&&<div className="space-y-2 border-b py-3 dark:border-slate-700">
            <p className="whitespace-pre-wrap">{chart.summary}</p>
            <button type="button" className="btn-secondary" onClick={()=>{
              if (!value.anamnesis.kortortenetiOsszefoglalo || window.confirm('Lecseréled a piszkozat kórtörténeti összefoglalóját?'))
                onChange({...value,anamnesis:{...value.anamnesis,kortortenetiOsszefoglalo:chart.summary}});
            }}>Kórtörténeti összefoglaló átvétele</button>
          </div>}
          {chart.referrals.filter(r=>r.day).map((r,i)=><div className="space-y-2 border-b py-3 dark:border-slate-700" key={i}>
            <p className="whitespace-pre-wrap">{[r.day,r.doctor,r.institution,r.indication].filter(Boolean).join(' · ')}</p>
            <button type="button" className="btn-secondary" onClick={()=>{
              const a = value.anamnesis;
              if (!(a.beutaloOrvos||a.beutaloIndokolas||a.beutaloIntezmeny)||window.confirm('Lecseréled a piszkozat beutalási adatait?'))
                onChange({...value,anamnesis:{...a,beutaloOrvos:r.doctor||null,beutaloIntezmeny:r.institution||null,beutaloIndokolas:r.indication}});
            }}>Beutaló átvétele</button>
          </div>)}
          {!chart.surgeries.length&&<p className="py-2">A kartonon nincs műtéti bejegyzés.</p>}
          {chart.surgeries.map(entry=>{
            const s = entry.surgery;
            const {primary,congenital} = matchingLegacy(entry,value.anamnesis);
            const same = value.surgeries.some(prev=>canonical(prev)===canonical(s));
            const complete = same && !primary && !congenital;
            return <div key={s.id} className="space-y-2 border-b py-3 dark:border-slate-700">
              <p>{s.occurredOn||s.approximateDate||'Ismeretlen időpont'} · {s.source}</p>
              <p className="whitespace-pre-wrap">{s.procedure}</p>
              <button type="button" className="btn-secondary" disabled={!s.procedure||complete} onClick={()=>importOne(entry)}>
                {complete?'A piszkozatban szerepel':same?'Korábbi leírás összevonása':'Műtét átvétele'}
              </button>
            </div>;
          })}
        </>}
      </RemoteDataState>}
    </details>
  </div>;
}
