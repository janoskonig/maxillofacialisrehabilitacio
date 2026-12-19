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
import { PatientBoard } from '@/components/patient-chart/board/PatientBoard';
import { CareSchedule } from '@/components/patient-chart/CareSchedule';
import { ClinicalSnapshot } from '@/components/patient-chart/ClinicalSnapshot';
import { ChartDocuments } from '@/components/patient-chart/ChartDocuments';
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

export interface CommLogRow {
  id: string;
  communicationType: CommType;
  direction?: string;
  patientId?: string;
  subject: string | null;
  content: string;
  createdAt: string;
}

interface TaskRow {
  id: string;
  title: string;
  description?: string | null;
  dueAt: string | null;
  assigneeName: string | null;
}

interface PatientOverviewTabProps {
  boardControls?: React.ReactNode;
  boardNavigation?: React.ReactNode;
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
    <div className="bg-white dark:bg-gray-900 rounded-xl border border-slate-200 dark:border-slate-700 p-3.5 sm:p-4 flex flex-col min-w-0">
      <div className="flex items-center gap-1.5 mb-2.5">
        <span className="text-teal-700 dark:text-teal-300">{icon}</span>
        <h2 className="text-base font-semibold">
          {title}
        </h2>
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
        {!!previous.length&&<div><h4 className="mt-2 text-sm font-semibold">Korábbi leírások</h4>
          {previous.map(({surgery:p},i)=><p key={i} className="whitespace-pre-wrap">
            {[p.occurredOn||p.approximateDate,p.procedure,p.institution,p.indication,p.source].filter(Boolean).join(' · ')}
          </p>)}
        </div>}
      </div>)}
    </CardShell>
    <CardShell title="Beutalók és leletek" icon={<ClipboardList size={18}/>}
      action={{label:'Dokumentumok',onClick:()=>onGoToTab('adminisztracio')}}>
      {!chart.referrals.length&&!chart.exams.length&&<p>Nincs rögzített beutaló vagy lelet.</p>}
      {chart.referrals.map((r,i)=><p key={i} className="mb-2 whitespace-pre-wrap">{[r.day,r.doctor,r.institution,r.indication].filter(Boolean).join(' · ')}</p>)}
      {chart.exams.map(exam=><Link className="block min-h-[44px] py-3 underline" key={exam.id}
        href={episodeAnamnesisHref(chart.patientId,exam.episodeId,exam.id)}>
        {exam.effectiveOn} · {exam.version}. változat · {exam.diagnosis||exam.source}
      </Link>)}
    </CardShell>
  </div>;
}

export function PatientOverviewTab({
  boardControls,
  boardNavigation,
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

  const chart = (saved?.patientId === patientId ? saved : clinical.data?.patientId === patientId ? clinical.data : null);
  const legacy = !!chart?.legacyView;
  const active = chart?.episodes.filter(ep=>ep.status==='open') ?? [];
  const selected = episodeId ? chart?.episodes.find(ep=>ep.id===episodeId) : active.length===1 ? active[0] : null;
  const nextSteps = useRemoteData<{ items: WorklistItemBackend[] }>(
    patientId && canSeeClinical && !selectedAppointment
      ? `/api/worklists/wip-next-appointments?patientId=${encodeURIComponent(patientId)}&readOnly=1`
      : null,
  );
  const taskData = useRemoteData<{ tasks: TaskRow[] }>(
    patientId && canSeeClinical && canSeeTasks ? `/api/patients/${patientId}/tasks` : null,
  );
  const logData = useRemoteData<{ logs: CommLogRow[] }>(
    patientId && canSeeClinical ? `/api/communication-logs?patientId=${patientId}` : null,
  );
  const items = (nextSteps.data?.items ?? []).filter(item=>item.patientId===patientId && (!episodeId||item.episodeId===episodeId));
  const nextStep = selectPatientNextStep(
    items,
    patientId ?? "",
  );
  const tasks = taskData.data?.tasks ?? [];
  const logs = (logData.data?.logs ?? []).filter(l => !l.patientId || l.patientId === patientId);

  const board = !!(boardControls && patientId && canSeeClinical && !selectedAppointment);
  const contextValid = !episodeId || !!selected;
  return (
    <div className="min-w-0 space-y-4 [overflow-wrap:anywhere]">
      {board && chart && <PatientBoard navigation={boardNavigation} key={chart.patientId} chart={chart} patient={patient}
        episode={selected} requested={episodeId} plan={nextSteps} messages={logData}
        onGoToTab={onGoToTab}>{boardControls}</PatientBoard>}
      {board && !chart && <div className="space-y-3 px-3 sm:px-5">
        <div className="-mx-3 flex min-h-[87px] items-center bg-[#132e38] pl-5 pr-16 text-xl font-bold text-white sm:-mx-5">
          {patient.nev || 'Betegkarton'}
        </div>
        {boardNavigation}
        {clinical.status !== 'loading' && boardControls}
      </div>}
      <div className={board ? "space-y-4 px-3 sm:px-5" : "space-y-4"}>
      {canSeeClinical && patientId && <>
        {!board && <section aria-label={selectedAppointment?'Kiválasztott időpont':'Következő teendő'} className="rounded-xl border border-teal-200 bg-teal-50/80 p-4 dark:border-teal-900 dark:bg-teal-950/40 md:grid md:grid-cols-[minmax(12rem,1fr)_minmax(0,2fr)] md:gap-5">
              <div><h2 className="mb-1 text-sm font-semibold text-teal-900 dark:text-teal-100">
                {selectedAppointment?'Kiválasztott időpont':selected?.status==='closed'?'Lezárt kezelés':active.length>1&&!selected?'Jelenlegi kezelések':'Következő teendő'}
              </h2>
              {selected && !selectedAppointment && <Link className="mb-1 flex min-h-8 items-center gap-2 text-base font-semibold hover:underline"
                href={episodeOverviewHref(patientId,selected.id)}>{selected.title}<ArrowRight size={16} className="shrink-0"/></Link>}
              {selected?.openedOn && <p className="text-sm text-slate-700 dark:text-slate-300">
                {selected.reason && selected.reason !== selected.title && <span className="block">{selected.reason}</span>}
                Kezdés · {selected.openedOn.replace(/-/g, '. ')}.
              </p>}</div>
              <div className="min-w-0 pt-2 md:pt-0">
              {chart && episodeId && !selected ? <p role="alert">A megadott kezelés nem található ezen a kartonon.</p> :
              selectedAppointment ? <SelectedVisit patientId={patientId} visit={selectedAppointment} episodeId={episodeId} title={episodeId?selected?.title:undefined}/> :
              patient.halalDatum ? <p>Az ellátás lezárult.</p> :
              selected?.status==='closed' ? <p>A kiválasztott kezelés lezárult.</p> :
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
                  onGoToScheduling={!patient.halalDatum && selected?.status!=='closed' && onGoToScheduling ? (() => onGoToScheduling(nextStep?.episodeId, nextStep?.workPhaseId)) : undefined}
                  compact={false}/>}
              </RemoteDataState>}</div>
            </section>}
        {!chart && <div className="card space-y-3 [overflow-wrap:anywhere]">
              <RemoteDataState status={clinical.status} label="A kórelőzmény" onRetry={clinical.retry}>{null}</RemoteDataState>
              {clinical.status==='error' && <p className="text-sm text-amber-900 dark:text-amber-200">A teljes előzmény jelenleg nem elérhető. Csak a korábbi karton adatai láthatók.</p>}
              {patient.kezelesreErkezesIndoka && <p><strong>Kezelésre érkezés indoka</strong><br/>{patient.kezelesreErkezesIndoka}</p>}
              {(patient.primerMutetLeirasa || patient.veleszuletettMutetekLeirasa) && <p className="whitespace-pre-wrap"><strong>Korábbi műtéti leírás</strong><br/>{[patient.primerMutetLeirasa,patient.veleszuletettMutetekLeirasa].filter(Boolean).join('\n')}</p>}
            </div>}
        {(!board || !chart) && contextValid && (chart || clinical.status === "error") && <ClinicalSnapshot key={patientId} patient={patient} chart={chart} episodeId={episodeId}/>}
        {(!board || !chart) && (chart || clinical.status === "error") && contextValid && !selectedAppointment && <CareSchedule
          patientId={patientId} episodeId={episodeId} items={items} deceased={!!patient.halalDatum}
          episodeTitles={Object.fromEntries((chart?.episodes ?? []).map(ep=>[ep.id,ep.title]))}
          planStatus={nextSteps.status}
        />}
        {legacy && chart && <LegacyHistory chart={chart} onGoToTab={onGoToTab}/>}
        {chart && <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
          {!legacy && <ChartHistory key={patientId} episodeId={episodeId} chart={chart} patient={patient} onSaved={result=>{
            setSaved(result.chart);
            onPatientRefreshed?.(result.patient);
          }}/>}
          <div className="min-w-0 space-y-4">
            {contextValid && (active.length>1 && !episodeId ? active : [selected]).map(ep=>
              <EpisodeStageCard dashboard key={ep?.id??'new'} episodeId={ep?.id} patientId={patientId} patientName={patient.nev}
                patientReason={patient.kezelesreErkezesIndoka} isDeceased={Boolean(patient.halalDatum)}
                onStageChanged={()=>{setSaved(null);clinical.retry();nextSteps.retry();}}/>
            )}
            {!legacy && <ChartExams chart={chart} episodeId={selected?.status==='open'?selected.id:undefined}
              onReview={()=>onGoToTab("anamnezis")} onDocuments={()=>onGoToTab("adminisztracio")}/>}
          </div>

        </div>}
        {(!board || !chart) && <ChartDocuments patientId={patientId} onDocuments={()=>onGoToTab("adminisztracio")}/>}
      </>}
      {!canSeeClinical && <div className="card">
        <h2 className="mb-3 text-lg font-semibold">Betegadatok</h2>
        <div className="flex flex-wrap gap-3">
          <button type="button" className="btn-secondary min-h-[44px]" onClick={()=>onGoToTab('torzsadatok')}>Törzsadatok</button>
          <button type="button" className="btn-primary min-h-[44px]" onClick={()=>onGoToTab('adminisztracio')}>Dokumentumok</button>
        </div>
      </div>}
      {canSeeClinical && <div className={canSeeTasks && (!board || !chart)?'grid grid-cols-1 gap-4 sm:grid-cols-2':'min-w-0'}>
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
                {tasks.map((t) => (
                  <li
                    key={t.id}
                    className="flex items-start gap-2 text-sm text-gray-700 dark:text-gray-300"
                  >
                    <span className="mt-1.5 w-1.5 h-1.5 rounded-full bg-amber-400 dark:bg-amber-500 shrink-0" />
                    <span className="min-w-0">
                      <span className="block whitespace-pre-wrap">{t.title}</span>
                      {t.description && t.description !== t.title && <span className="block whitespace-pre-wrap">{t.description}</span>}
                      {(t.dueAt || t.assigneeName) && (
                        <span className="text-sm text-slate-600 dark:text-slate-300">
                          {t.assigneeName ?? ""}
                          {t.dueAt
                            ? `${t.assigneeName ? " · " : ""}${format(new Date(t.dueAt), "yyyy. MMM d.", { locale: hu })}`
                            : ""}
                        </span>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-slate-600 dark:text-slate-300">
                Nincs nyitott feladat.
              </p>
            )}
          </RemoteDataState>
        </CardShell>}

        {(!board || !chart) && <CardShell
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
                      {COMM_TYPE_LABELS[l.communicationType] || "Egyéb"}
                      {l.direction === 'patient_to_doctor' ? ' · bejövő' : l.direction === 'doctor_to_patient' ? ' · kimenő' : ''}
                    </span>
                    <span className="ml-1 text-sm text-slate-600 dark:text-slate-300">
                      · {format(new Date(l.createdAt), "yyyy. MMM d. HH:mm", { locale: hu })}
                    </span>
                    {l.subject && <strong className="block">{l.subject}</strong>}
                    {l.content && l.content !== l.subject && <span className="block whitespace-pre-wrap">{l.content}</span>}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-slate-600 dark:text-slate-300">
                Nincs rögzített kommunikáció.
              </p>
            )}
          </RemoteDataState>
        </CardShell>}
      </div>}
      </div>
    </div>
  );
}
