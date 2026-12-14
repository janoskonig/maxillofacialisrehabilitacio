"use client";

import { PreviousAppointmentTime } from "@/components/appointments/PreviousAppointmentTime";
import { useState } from "react";
import Link from "next/link";
import { Patient } from "@/lib/types";
import type { WorklistItemBackend } from "@/lib/worklist-types";
import { EpisodeStageCard } from "@/components/EpisodeStageCard";
import {
  CheckSquare,
  ClipboardList,
  MessageSquare,
  ArrowRight,
} from "lucide-react";
import { format } from "date-fns";
import { hu } from "date-fns/locale";
import { useRemoteData } from "@/hooks/useRemoteData";
import { RemoteDataState } from "@/components/ui/RemoteDataState";
import { PatientNextAction } from "@/components/PatientNextAction";
import { selectPatientNextStep } from "@/lib/patient-next-step";
import type { PatientChart } from '@/lib/patient-chart/model';
import { ChartHistory, ChartExams } from '@/components/patient-chart/ChartHistory';
import { episodeAnamnesisHref, episodeOverviewHref } from '@/lib/episode-overview';
import { calendarVisitHref, visitLabel, visitTime } from '@/lib/appointment-navigation';
import type { OutcomeAppointment } from '@/hooks/useAppointmentOutcomes';

type SelectedAppointment = Pick<OutcomeAppointment,
  'id'|'startTime'|'previousStartTime'|'durationMinutes'|'timePrecision'|'phaseLabels'|'typeLabel'|'appointmentType'|'stepLabel'|'episodeId'>;

type CommType = "message" | "phone" | "in_person" | "other";
const COMM_TYPE_LABELS: Record<CommType, string> = {
  message: "Üzenet",
  phone: "Telefonhívás",
  in_person: "Személyes",
  other: "Egyéb",
};

interface CommLogRow {
  id: string;
  communicationType: CommType;
  subject: string | null;
  content: string;
  createdAt: string;
}

interface TaskRow {
  id: string;
  title: string;
  dueAt: string | null;
  assigneeName: string | null;
}

interface PatientOverviewTabProps {
  episodeId?:string|null;
  selectedAppointment?:SelectedAppointment|null;
  patient: Patient;
  /** A beteg ablakai közti navigáció (deep-link más fülre). */
  onGoToTab: (tab: string) => void;
  /** Ugrás a kezeléshez foglalási jogosultsággal. */
  onGoToScheduling?: (episodeId?: string, workPhaseId?: string | null) => void;
  canSeeClinical?: boolean;
  canSeeTasks?: boolean;
  onPatientRefreshed?: (patient: Patient) => void;
}

function CardShell({
  icon,
  title,
  action,
  children,
}: {
  icon: React.ReactNode;
  title: string;
  action?: { label: string; onClick: () => void };
  children: React.ReactNode;
}) {
  return (
    <div className="bg-white dark:bg-gray-900 rounded-lg border border-gray-200 dark:border-gray-800 p-3.5 sm:p-4 flex flex-col">
      <div className="flex items-center gap-1.5 mb-2.5">
        <span className="text-slate-600 dark:text-slate-300">{icon}</span>
        <span className="text-sm font-medium text-slate-600 dark:text-slate-300">
          {title}
        </span>
        {action && (
          <button
            type="button"
            onClick={action.onClick}
            className="ml-auto min-h-[44px] py-1 text-sm text-teal-800 dark:text-teal-200 hover:underline inline-flex items-center gap-0.5"
          >
            {action.label}
            <ArrowRight className="w-3 h-3" />
          </button>
        )}
      </div>
      <div className="flex-1 min-h-0">{children}</div>
    </div>
  );
}

function SelectedVisit({visit,patientId,episodeId,title}:{
  visit:SelectedAppointment; patientId:string; episodeId?:string|null; title?:string;
}) {
  const {from,until,start} = visitTime(visit);
  const day = new Date(start).toLocaleDateString('hu-HU',{timeZone:'Europe/Budapest',dateStyle:'long'});
  const treatment = episodeOverviewHref(patientId,episodeId) + (episodeId?'&':'?') +
    new URLSearchParams({appointmentId:visit.id});
  return <div className="space-y-2">
    <h3 className="text-lg font-semibold">{visitLabel(visit)}</h3>
    <p>
      {visit.timePrecision !== 'day' && <PreviousAppointmentTime previousStartTime={visit.previousStartTime} startTime={visit.startTime} />}
      {day} · {from}{until && '–'+until}
    </p>
    <div className="flex flex-wrap gap-2">
      <Link className="btn-secondary min-h-[44px]" href={calendarVisitHref(visit)}>Naptár</Link>
      <Link className="inline-flex min-h-[44px] items-center gap-2 text-sm font-semibold hover:underline" href={treatment}>
        {title || 'Kezelés megnyitása'}<ArrowRight size={16} className="shrink-0"/>
      </Link>
    </div>
  </div>;
}

/** Read the same data in the old overview without mounting the chart editor. */
function LegacyHistory({chart,onGoToTab}:{chart:PatientChart;onGoToTab:(tab:string)=>void}) {
  return <div className="grid min-w-0 gap-4 [overflow-wrap:anywhere] sm:grid-cols-2">
    <CardShell title="Kórelőzmény" icon={<ClipboardList size={18}/>}
      action={{label:'Vizsgálatok',onClick:()=>onGoToTab('anamnezis')}}>
      <p className="mb-2 text-sm">A korábbi áttekintésben a karton csak olvasható.</p>
      <p className="font-semibold">{chart.reason||'Az érkezés indoka még nincs rögzítve.'}</p>
      {chart.summary&&<p className="mt-2 whitespace-pre-wrap">{chart.summary}</p>}
      <h3 className="mt-4 font-semibold" id="karton-mutetek">Műtéti előzmények</h3>
      {!chart.surgeries.length&&<p>Még nincs műtéti bejegyzés.</p>}
      {chart.surgeries.map(({surgery:s,previous})=><div key={s.id} className="mt-2 border-t py-2 dark:border-slate-700">
        <p className="text-sm">{s.occurredOn || s.approximateDate || 'Ismeretlen időpont'} · {s.source}</p>
        <p className="whitespace-pre-wrap">{[s.procedure,s.institution,s.indication].filter(Boolean).join(' · ')}</p>
        {!!previous.length&&<details><summary className="min-h-[44px] cursor-pointer py-3 text-sm">Korábbi leírások</summary>
          {previous.map(({surgery:p},i)=><p key={i} className="whitespace-pre-wrap">
            {[p.occurredOn||p.approximateDate,p.procedure,p.institution,p.indication,p.source].filter(Boolean).join(' · ')}
          </p>)}
        </details>}
      </div>)}
    </CardShell>
    <CardShell title="Beutalók és leletek" icon={<ClipboardList size={18}/>}
      action={{label:'Dokumentumok',onClick:()=>onGoToTab('adminisztracio')}}>
      {!chart.referrals.length&&!chart.exams.length&&<p>Nincs rögzített beutaló vagy lelet.</p>}
      {chart.referrals.map((r,i)=><p key={i} className="mb-2 whitespace-pre-wrap">{[r.day,r.doctor,r.institution,r.indication].filter(Boolean).join(' · ')}</p>)}
      {chart.exams.map(exam=><Link className="block min-h-[44px] py-3 underline" key={exam.id}
        href={episodeAnamnesisHref(chart.patientId,exam.episodeId)+'&clinicalReviewId='+exam.id+'#adatfelulvizsgalat'}>
        {exam.effectiveOn} · {exam.version}. változat · {exam.diagnosis||exam.source}
      </Link>)}
    </CardShell>
  </div>;
}

export function PatientOverviewTab({
  episodeId: requestedEpisode,
  selectedAppointment,
  patient,
  onGoToTab,
  onGoToScheduling,
  canSeeClinical = true,
  canSeeTasks = canSeeClinical,
  onPatientRefreshed,
}: PatientOverviewTabProps) {
  const patientId = patient.id;
  const episodeId = selectedAppointment?.episodeId || requestedEpisode;
  const clinical = useRemoteData<PatientChart>(patientId && canSeeClinical ? `/api/patients/${patientId}/chart` : null);
  const [saved, setSaved] = useState<PatientChart|null>(null);
  const [showStage, setShowStage] = useState(false);
  const chart = (saved?.patientId === patientId ? saved : clinical.data?.patientId === patientId ? clinical.data : null);
  const legacy = !!chart?.legacyView;
  const active = chart?.episodes.filter(ep=>ep.status==='open') ?? [];
  const selected = episodeId ? chart?.episodes.find(ep=>ep.id===episodeId) : active.length===1 ? active[0] : null;
  const nextSteps = useRemoteData<{ items: WorklistItemBackend[] }>(
    patientId && canSeeClinical && !selectedAppointment
      ? `/api/worklists/wip-next-appointments?patientId=${encodeURIComponent(patientId)}`
      : null,
  );
  const taskData = useRemoteData<{ tasks: TaskRow[] }>(
    patientId && canSeeTasks ? `/api/patients/${patientId}/tasks` : null,
  );
  const logData = useRemoteData<{ logs: CommLogRow[] }>(
    patientId && canSeeClinical ? `/api/communication-logs?patientId=${patientId}` : null,
  );
  const nextStep = selectPatientNextStep(
    (nextSteps.data?.items ?? []).filter(item=>!episodeId||item.episodeId===episodeId),
    patientId ?? "",
  );
  const tasks = taskData.data?.tasks ?? [];
  const logs = (logData.data?.logs ?? []).slice(0, 3);

  return (
    <div className="space-y-4 sm:space-y-6">
      {canSeeClinical && patientId && (
        <div className={legacy?'min-w-0':'grid min-w-0 items-start gap-4 lg:grid-cols-[minmax(0,1.8fr)_minmax(18rem,1fr)]'}>
          {!legacy && <div className="min-w-0">
            {!chart && <div className="card space-y-3 [overflow-wrap:anywhere]">
              <RemoteDataState status={clinical.status} label="A kórelőzmény" onRetry={clinical.retry}>{null}</RemoteDataState>
              {clinical.status==='error' && <p className="text-sm text-amber-900 dark:text-amber-200">A teljes előzmény jelenleg nem elérhető. Csak a korábbi karton adatai láthatók.</p>}
              {patient.kezelesreErkezesIndoka && <p><strong>Kezelésre érkezés indoka</strong><br/>{patient.kezelesreErkezesIndoka}</p>}
              {(patient.primerMutetLeirasa || patient.veleszuletettMutetekLeirasa) && <p className="whitespace-pre-wrap"><strong>Korábbi műtéti leírás</strong><br/>{[patient.primerMutetLeirasa,patient.veleszuletettMutetekLeirasa].filter(Boolean).join('\n')}</p>}
            </div>}
            {chart && <ChartHistory key={patientId} chart={chart} patient={patient} onSaved={result=>{
              setSaved(result.chart);
              onPatientRefreshed?.(result.patient);
            }}/>}
          </div>}
          <div className="min-w-0 space-y-4 [overflow-wrap:anywhere]">
            <section aria-label={selectedAppointment?'Kiválasztott időpont':'Következő teendő'} className="rounded-xl border border-teal-200 bg-teal-50 p-4 dark:border-teal-900 dark:bg-teal-950/40 sm:p-5">
              <h2 className="mb-2 text-sm font-semibold text-teal-900 dark:text-teal-100">
                {selectedAppointment?'Kiválasztott időpont':selected?.status==='closed'?'Lezárt kezelés':active.length>1&&!selected?'Jelenlegi kezelések':'Következő teendő'}
              </h2>
              {selected && !selectedAppointment && <Link className="mb-2 flex min-h-[44px] items-center gap-2 text-base font-semibold hover:underline"
                href={episodeOverviewHref(patientId,selected.id)}>{selected.title}<ArrowRight size={16} className="shrink-0"/></Link>}
              {chart && episodeId && !selected ? <p role="alert">A megadott kezelés nem található ezen a kartonon.</p> :
              selectedAppointment ? <SelectedVisit patientId={patientId} visit={selectedAppointment} episodeId={episodeId} title={episodeId?selected?.title:undefined}/> :
              <RemoteDataState status={nextSteps.status} label="A következő teendő" onRetry={nextSteps.retry}>
                {active.length>1 && !episodeId ? active.map(ep=>{
                  const item=selectPatientNextStep((nextSteps.data?.items??[]).filter(i=>i.episodeId===ep.id),patientId);
                  return <Link key={ep.id} href={episodeOverviewHref(patientId,ep.id)} className="block min-h-[44px] border-t border-teal-200 py-3 hover:underline dark:border-teal-800">
                    <span className="block font-semibold">{ep.title}</span>
                    {item?.bookedAppointmentStartTime && (
                      <PreviousAppointmentTime previousStartTime={item.bookedAppointmentPreviousStartTime} startTime={item.bookedAppointmentStartTime} />
                    )}
                    <span className="text-sm">{item?.stepLabel} {item?.bookedAppointmentStartTime ? new Date(item.bookedAppointmentStartTime).toLocaleString('hu-HU',{timeZone:'Europe/Budapest',dateStyle:'short',timeStyle:'short'}) : 'Nincs foglalás'}</span>
                  </Link>;
                }) : <PatientNextAction item={nextStep} doctor={patient.kezeleoorvos}
                  onGoToScheduling={onGoToScheduling && (() => onGoToScheduling(nextStep?.episodeId, nextStep?.workPhaseId))}
                  compact={!legacy}/>}
              </RemoteDataState>}
            </section>
            {chart && !legacy && <ChartExams chart={chart} episodeId={selected?.status==='open'?selected.id:undefined} onReview={()=>onGoToTab("anamnezis")} onDocuments={()=>onGoToTab("adminisztracio")}/>}
          </div>
        </div>
      )}
      {canSeeClinical && patientId && (!episodeId||selected) && <details open={legacy||undefined} className="rounded-xl border border-slate-200 bg-white px-4 dark:border-slate-700 dark:bg-slate-900"
          onToggle={event=>setShowStage(event.currentTarget.open)}>
        <summary className="min-h-[44px] cursor-pointer py-3 text-sm font-medium">Kezelések és stádiumok</summary>
        {showStage && (active.length>1 && !episodeId ? active : [selected]).map(ep=>
          <EpisodeStageCard key={ep?.id??'new'} episodeId={ep?.id} patientId={patientId} patientName={patient.nev}
            patientReason={patient.kezelesreErkezesIndoka} isDeceased={Boolean(patient.halalDatum)}
            onStageChanged={()=>{setSaved(null);clinical.retry();nextSteps.retry();}}/>
        )}
      </details>}
      {canSeeClinical && legacy && chart && <LegacyHistory chart={chart} onGoToTab={onGoToTab}/>}
      {!canSeeClinical && <div className="card">
        <h2 className="mb-3 text-lg font-semibold">Betegadatok</h2>
        <div className="flex flex-wrap gap-3">
          <button type="button" className="btn-secondary min-h-[44px]" onClick={()=>onGoToTab('torzsadatok')}>Törzsadatok</button>
          <button type="button" className="btn-primary min-h-[44px]" onClick={()=>onGoToTab('adminisztracio')}>Dokumentumok</button>
        </div>
      </div>}
      {canSeeClinical && <div className={canSeeTasks?'grid grid-cols-1 gap-4 sm:grid-cols-2':'min-w-0'}>
        {/* Nyitott feladatok */}
        {canSeeTasks && <CardShell
          icon={<CheckSquare className="w-4 h-4" />}
          title={`Nyitott feladatok${tasks.length ? ` (${tasks.length})` : ""}`}
          action={{
            label: "Feladatok",
            onClick: () => onGoToTab("adminisztracio"),
          }}
        >
          <RemoteDataState
            status={taskData.status}
            label="A feladatok"
            onRetry={taskData.retry}
          >
            {tasks.length > 0 ? (
              <ul className="space-y-1.5">
                {tasks.slice(0, 3).map((t) => (
                  <li
                    key={t.id}
                    className="flex items-start gap-2 text-sm text-gray-700 dark:text-gray-300"
                  >
                    <span className="mt-1.5 w-1.5 h-1.5 rounded-full bg-amber-400 dark:bg-amber-500 shrink-0" />
                    <span className="min-w-0">
                      <span className="block truncate">{t.title}</span>
                      {(t.dueAt || t.assigneeName) && (
                        <span className="text-sm text-slate-600 dark:text-slate-300">
                          {t.assigneeName ?? ""}
                          {t.dueAt
                            ? `${t.assigneeName ? " · " : ""}${format(new Date(t.dueAt), "MMM d.", { locale: hu })}`
                            : ""}
                        </span>
                      )}
                    </span>
                  </li>
                ))}
                {tasks.length > 3 && (
                  <li className="text-sm text-slate-600 dark:text-slate-300">
                    +{tasks.length - 3} további
                  </li>
                )}
              </ul>
            ) : (
              <p className="text-sm text-slate-600 dark:text-slate-300">
                Nincs nyitott feladat.
              </p>
            )}
          </RemoteDataState>
        </CardShell>}

        {/* Friss kommunikáció */}
        <CardShell
          icon={<MessageSquare className="w-4 h-4" />}
          title="Friss kommunikáció"
          action={{
            label: "Üzenetek",
            onClick: () => onGoToTab("kommunikacio"),
          }}
        >
          <RemoteDataState
            status={logData.status}
            label="A kommunikáció"
            onRetry={logData.retry}
          >
            {logs.length > 0 ? (
              <ul className="space-y-1.5">
                {logs.map((l) => (
                  <li
                    key={l.id}
                    className="text-sm text-gray-700 dark:text-gray-300"
                  >
                    <span className="font-medium text-gray-900 dark:text-gray-100">
                      {COMM_TYPE_LABELS[l.communicationType]}
                    </span>
                    {" — "}
                    <span className="text-gray-600 dark:text-gray-400">
                      {l.subject || l.content}
                    </span>
                    <span className="text-sm text-slate-600 dark:text-slate-300 ml-1">
                      ·{" "}
                      {format(new Date(l.createdAt), "MMM d.", { locale: hu })}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-slate-600 dark:text-slate-300">
                Nincs rögzített kommunikáció.
              </p>
            )}
          </RemoteDataState>
        </CardShell>
      </div>}
    </div>
  );
}
