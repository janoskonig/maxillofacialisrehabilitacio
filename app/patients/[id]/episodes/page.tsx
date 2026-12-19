'use client';
import { LegacyPatientRoute } from '@/components/patient-chart/LegacyPatientRoute';
import { AppShell } from '@/components/layout/AppShell';
import { PatientEpisodeWorkspace } from '@/components/episode-overview/PatientEpisodeWorkspace';

type Params = {
  episodeId?:string; appointmentId?:string; edit?:string; new?:string;
  newReview?:string; clinicalReviewId?:string;
};

export default function PatientEpisodesPage({params,searchParams}:{params:{id:string};searchParams:Params}){
  // Route directly into the examination. A second hash redirect would lose the
  // requested review and appointment, or silently change an edit into a read.
  const exam = searchParams.newReview==='1' || !!searchParams.clinicalReviewId;
  return <LegacyPatientRoute panel={exam ? 'exam' : 'episodes'}>
    <AppShell title={exam ? 'Anamnézis és vizsgálat' : 'Kezelések'} backTo={`/patients/${params.id}/view`} maxWidth="xl">
    <PatientEpisodeWorkspace key={params.id+(exam?'-exam':'-episode')} patientId={params.id}
      initialEpisodeId={searchParams.episodeId} initialAppointmentId={searchParams.appointmentId}
      section={exam?'anamnesis':'episode'} initiallyEditing={!exam && searchParams.edit==='1'}
      initiallyCreating={!exam && searchParams.new==='1'}/>
  </AppShell>
  </LegacyPatientRoute>;
}
