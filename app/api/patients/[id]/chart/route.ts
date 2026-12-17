import { NextResponse } from 'next/server';
import { roleHandler } from '@/lib/api/route-handler';
import { isValidUUID } from '@/lib/validation';
import { chartCommand } from '@/lib/patient-chart/model';
import { getPatientChart, saveChartEntry } from '@/lib/patient-chart/service';
import { reconcileMissingDataTasksSilent } from '@/lib/missing-data-reminders';
import { logActivityWithAuth } from '@/lib/activity';

export const dynamic = 'force-dynamic';
const roles = ['admin','fogpótlástanász','beutalo_orvos'] as const;
const headers = {'Cache-Control':'private, no-store'};
const invalid = () => NextResponse.json({error:'Érvénytelen betegazonosító.'},{status:400});

export const GET = roleHandler([...roles], async (req,{params,auth})=>{
  if (!isValidUUID(params.id)) return invalid();
  const chart = await getPatientChart(params.id);
  await logActivityWithAuth(req,auth,'patient_viewed',`Betegkarton · ${params.id}`);
  return NextResponse.json(chart,{headers});
});

export const PATCH = roleHandler([...roles], async (req,{params,auth})=>{
  if (!isValidUUID(params.id)) return invalid();
  if (auth.restrictedView) return NextResponse.json({error:'Korlátozott nézetből nem módosítható a betegkarton.'},{status:403,headers});
  const command = chartCommand.safeParse(await req.json().catch(()=>null));
  if (!command.success) return NextResponse.json({error:command.error.issues.map(i=>i.message).join(' ')},{status:400});
  const result = await saveChartEntry(params.id,auth.userId,command.data);
  reconcileMissingDataTasksSilent(params.id);
  await logActivityWithAuth(req,auth,'patient_updated',`Betegkarton · ${params.id} · ${command.data.kind}`);
  return NextResponse.json(result,{headers});
});
