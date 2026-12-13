'use client';
import { AppShell } from '@/components/layout/AppShell';
import { PatientEpisodeWorkspace } from '@/components/episode-overview/PatientEpisodeWorkspace';
export default function PatientEpisodesPage({params,searchParams}:{params:{id:string};searchParams:{episodeId?:string;appointmentId?:string;edit?:string;new?:string}}){
  return <AppShell title="Kezelések" backTo={`/patients/${params.id}/view`} maxWidth="xl"><PatientEpisodeWorkspace key={params.id} patientId={params.id} initialEpisodeId={searchParams.episodeId} initialAppointmentId={searchParams.appointmentId} initiallyEditing={searchParams.edit==='1'} initiallyCreating={searchParams.new==='1'}/></AppShell>;
}
