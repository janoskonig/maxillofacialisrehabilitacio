import { NextResponse } from 'next/server';
import { roleHandler } from '@/lib/api/route-handler';
import { isValidUUID } from '@/lib/validation';
import { reviewCommandSchema } from '@/lib/episode-clinical/model';
import { commandSchema } from '@/lib/episode-clinical/guide-data';
import { guidedReady,loadGuided,saveGuided } from '@/lib/episode-clinical/guide-service';
import { saveEpisodeReview } from '@/lib/episode-clinical/service';
export const dynamic='force-dynamic';
const roles=['admin','fogpótlástanász','beutalo_orvos'] as const;
const valid=(params:Record<string,string>)=>isValidUUID(params.id)&&isValidUUID(params.episodeId);
export const GET=roleHandler([...roles],async(_req,{params,auth})=>{
  if(auth.restrictedView)return NextResponse.json({error:'Nincs hozzáférés.'},{status:403});
  if(!valid(params))return NextResponse.json({error:'Érvénytelen beteg- vagy epizódazonosító.'},{status:400});
  return NextResponse.json(await loadGuided(params.id,params.episodeId),{headers:{'Cache-Control':'private, no-store'}});
});
export const POST=roleHandler([...roles],async(req,{params,auth})=>{
  if(!valid(params))return NextResponse.json({error:'Érvénytelen beteg- vagy epizódazonosító.'},{status:400});
  if(auth.restrictedView)return NextResponse.json({error:'Nincs hozzáférés.'},{status:403});
  const body=await req.json().catch(()=>null);
  if(await guidedReady()){
    if(!body?.action)return NextResponse.json({error:'A vizsgálat mentéséhez nyisd meg a vezetett kartont.'},{status:409});
    const command=commandSchema.safeParse(body);
    if(!command.success)return NextResponse.json({error:command.error.issues.map(i=>i.path.join('.')+' – '+i.message).join(' · ')},{status:400});
    return NextResponse.json(await saveGuided(params.id,params.episodeId,auth.userId,command.data),{headers:{'Cache-Control':'private, no-store'}});
  }
  const parsed=reviewCommandSchema.safeParse(body);
  if(!parsed.success)return NextResponse.json({error:parsed.error.issues.map(i=>i.message).join(' ')},{status:400});
  return NextResponse.json(await saveEpisodeReview(params.id,params.episodeId,auth.userId,parsed.data),{headers:{'Cache-Control':'private, no-store'}});
});
