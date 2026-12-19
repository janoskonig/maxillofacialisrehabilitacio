import { z } from 'zod';
import type { OHIP14Timepoint } from '@/lib/types/ohip14';
import type { PatientEpisode } from '@/lib/types';
import type { ClinicalWorkspace } from '@/lib/prosthesis-lifecycle/service';

export const EPISODE_TRIGGER_LABELS:Record<string,string>={recidiva:'Recidíva',fogelvesztes:'Fogelvesztés',potlasvesztes:'Pótlásvesztés',kontrollbol_uj_panasz:'Kontroll során észlelt új panasz',egyeb:'Egyéb'};
export function episodeOverviewHref(patientId:string,episodeId?:string|null,section?:'plan'|'financing'){
  const query=new URLSearchParams();if(episodeId)query.set('episodeId',episodeId);
  if (section) query.set('section', section === 'plan' ? 'clinical' : 'financing');
  return `/patients/${encodeURIComponent(patientId)}/${section ? 'planner' : 'episodes'}${query.size ? '?' + query : ''}`;
}
export function episodeAnamnesisHref(patientId:string,episodeId?:string|null,clinicalReviewId?:string|null){
  const query=new URLSearchParams();if(episodeId)query.set('episodeId',episodeId);
  if (clinicalReviewId && episodeId) query.set('clinicalReviewId', clinicalReviewId);
  return `/patients/${patientId}/anamnesis${query.size?`?${query}`:''}${query.has('clinicalReviewId') ? '#adatfelulvizsgalat' : ''}`;
}
export function episodeOhipHref(patientId: string, episodeId?: string | null, timepoint?: OHIP14Timepoint) {
  const page = episodeAnamnesisHref(patientId, episodeId);
  return page + (episodeId && timepoint ? '&timepoint=' + timepoint : '') + '#section-ohip14';
}
// Open the editor in the selected treatment. Without an explicit selection the
// workspace must resolve one active episode or ask the user to choose.
export function newReviewHref(patientId:string, episodeId?:string|null, appointmentId?:string|null) {
  const params = new URLSearchParams();
  if (episodeId) params.set('episodeId',episodeId);
  if (appointmentId) params.set('appointmentId',appointmentId);
  params.set('newReview','1');
  return `/patients/${patientId}/episodes?${params}#adatfelulvizsgalat`;
}
export function episodeDevices(data:Pick<ClinicalWorkspace,'prostheses'|'episodeLinks'>,episodeId:string){
  const links=(data.episodeLinks??[]).filter(l=>l.episode_id===episodeId);
  return data.prostheses.filter(p=>links.some(l=>l.prosthesis_id===p.id)||p.episode_id===episodeId);
}
/** Never infer an episode from device presence, recency or list order. */
export function resolveTreatment(
  episodes: PatientEpisode[],
  requested?: string | null,
  appointmentId?: string | null,
  appointments: Array<{id: string; episodeId?: string | null}> = [],
): {episode: PatientEpisode | null; issue?: 'appointment' | 'episode' | 'choose'} {
  let target = requested;
  if (appointmentId) {
    const appointment = appointments.find(a => a.id === appointmentId);
    if (!appointment || (target && appointment.episodeId && target !== appointment.episodeId)) {
      return {episode: null, issue: 'appointment'};
    }
    target = appointment.episodeId ?? target;
    if (!target) return {episode: null, issue: 'choose'};
  }
  if (target) {
    const episode = episodes.find(e => e.id === target);
    return episode ? {episode} : {episode: null, issue: 'episode'};
  }
  const active = episodes.filter(e => e.status === 'open');
  if (active.length === 1) return {episode: active[0]};
  if (episodes.length === 1) return {episode: episodes[0]};
  return episodes.length ? {episode: null, issue: 'choose'} : {episode: null};
}
export function selectEpisode(episodes:PatientEpisode[],_data:Pick<ClinicalWorkspace,'prostheses'|'episodeLinks'>,requested?:string|null){
  return resolveTreatment(episodes, requested).episode;
}
const contextFields={chiefComplaint:z.string().trim().max(10000).nullable(),caseTitle:z.string().trim().max(500).nullable(),triggerType:z.enum(['recidiva','fogelvesztes','potlasvesztes','kontrollbol_uj_panasz','egyeb']).nullable()};
export const episodeContextSchema=z.object({requestKey:z.string().uuid(),expected:z.object({...contextFields,chiefComplaint:z.string().max(10000).nullable()}),...contextFields});
export type EpisodeContextCommand=z.infer<typeof episodeContextSchema>;
export type EpisodeContext=Pick<PatientEpisode,'chiefComplaint'|'caseTitle'|'triggerType'>;
export function episodeContext(value:EpisodeContext){return{chiefComplaint:value.chiefComplaint??'',caseTitle:value.caseTitle?.trim()||null,triggerType:value.triggerType||null};}
