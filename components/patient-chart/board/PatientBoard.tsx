'use client';

import Link from 'next/link';
import { ArrowLeft, ArrowUpRight } from 'lucide-react';
import type { ReactNode } from 'react';
import { useRemoteData } from '@/hooks/useRemoteData';
import { RemoteDataState } from '@/components/ui/RemoteDataState';
import type { CommLogRow } from '@/components/PatientOverviewTab';
import type { Workspace } from '@/lib/episode-clinical/guide-data';
import type { ChartEpisode, PatientChart } from '@/lib/patient-chart/model';
import type { Patient } from '@/lib/types';
import type { WorklistItemBackend } from '@/lib/worklist-types';
import { calculateAge } from '@/lib/dateUtils';
import { patientPanelHref } from '@/lib/patient-navigation';
import { ScheduleDetails, usePatientAppointments } from '../CareSchedule';
import type { DocumentRow } from '../ChartDocuments';
import { clinicalFacts, finalReviews } from '../snapshotFacts';
import { ClinicalTimeline } from './ClinicalTimeline';
import { DentalCard, DentalNotes, useDentalBoard } from './DentalBoard';
import { Outcomes } from './Outcomes';
import { TreatmentCard } from './TreatmentCard';
import './board.css';

type Query<T> = Pick<ReturnType<typeof useRemoteData<T>>, 'data' | 'retry' | 'status'>;

interface Props {
  patient: Patient;
  chart: PatientChart;
  episode?: ChartEpisode | null;
  requested?: string | null;
  plan: Query<{ items: WorklistItemBackend[] }>;
  messages: Query<{ logs: CommLogRow[] }>;
  onGoToTab: (tab: string) => void;
  navigation?: ReactNode;
  children: ReactNode;
}

const longDate = new Intl.DateTimeFormat('hu-HU', { timeZone: 'Europe/Budapest', dateStyle: 'long' });
const shortDate = new Intl.DateTimeFormat('hu-HU', { timeZone: 'Europe/Budapest', month: 'short', day: 'numeric' });
const numericDate = new Intl.DateTimeFormat('hu-HU', { timeZone: 'Europe/Budapest', year: 'numeric', month: '2-digit', day: '2-digit' });
function date(value?: string | null, format = numericDate) {
  return value && Number.isFinite(Date.parse(value)) ? format.format(new Date(value)) : '';
}

function BoardHeader({ patient, episode, chart, requested }: Pick<Props, 'patient' | 'episode' | 'chart' | 'requested'>) {
  const age = calculateAge(patient.szuletesiDatum, patient.halalDatum);
  const marker = patient.nev?.trim().split(/\s+/).slice(0, 2).map(s => s[0]).join('').toLocaleUpperCase('hu-HU');
  const details = [patient.taj && 'TAJ ••• ' + patient.taj.slice(-3),
    age !== null && age >= 0 && age + ' éves', patient.nem === 'ferfi' ? 'Férfi' : patient.nem === 'no' ? 'Nő' : '',
    patient.halalDatum && 'Elhunyt · ' + date(patient.halalDatum)].filter(Boolean);
  const index = [...chart.episodes].sort((a,b) => a.openedOn.localeCompare(b.openedOn)).findIndex(e => e.id === episode?.id);
  const count = chart.episodes.filter(e => e.status === 'open').length;
  return <header className="mr-top">
    <Link href="/patients" className="mr-logo" aria-label="MaxRehab beteglista">
      <svg viewBox="0 0 30 30" aria-hidden="true"><path fill="currentColor" d="M0 0 15 13 30 0V30H23V15L15 22 7 15V30H0Z" /></svg>
      <span>MAXREHAB</span>
    </Link>
    <div className="mr-person">
      <span aria-hidden>{marker}</span>
      <div><h1>{patient.nev || 'Névtelen beteg'}</h1>{details.length > 0 && <p>{details.join(' / ')}</p>}</div>
    </div>
    <Link prefetch={false} href={patientPanelHref(chart.patientId,'episodes',{episodeId:episode?.id})} className="mr-episode">
      <b>{episode?.status === 'closed' ? 'Lezárt epizód' : 'Aktuális epizód'}</b>
      {episode ? String(index + 1).padStart(2, '0') + ' ' + episode.title : requested ? 'Nem található' :
        count > 1 ? count + ' nyitott epizód' : 'Nincs nyitott epizód'}
    </Link>
    <div><b>Kezelőorvos</b>{patient.kezeleoorvos || 'Nincs kijelölve'}</div>
    <div className="mr-date"><b>Karton dátuma</b>{longDate.format(new Date())}</div>
    <Link href="/patients" className="mr-back"><ArrowLeft size={16}/> Betegek</Link>
  </header>;
}

type Facts = ReturnType<typeof clinicalFacts>;
type Reviews = ReturnType<typeof finalReviews>;

function HistoryCard({ chart, patient, reviews, facts, href }: {
  chart: PatientChart; patient: Patient; reviews: Reviews; facts: Facts; href: string;
}) {
  const exam = chart.exams.find(e => e.diagnosis || e.bno);
  const diagnosis = exam || chart;
  const tnm = reviews.length ? reviews.find(r => r.content.anamnesis?.tnmStaging)?.content.anamnesis?.tnmStaging : patient.tnmStaging;
  const surgery = chart.surgeries[0]?.surgery;
  const value = (label: string) => facts.find(f => f.label === label)?.value;
  const complaint = value('Panasz');
  const chemo = value('Onkológiai gyógyszeres kezelés');
  const compact = (text?: string) => text?.replace(/^Igen · /, '').replace(
    /(\d{4})-(\d{2})-\d{2} – (\d{4})-(\d{2})-\d{2}/g,
    (_, year, month, endYear, endMonth) => {
      const from = year + '. ' + month + '.';
      if (year !== endYear) return from + ' – ' + endYear + '. ' + endMonth + '.';
      return month === endMonth ? from : from + '–' + endMonth + '.';
    },
  );
  const rows = [
    [surgery?.procedure && surgery.indication ? surgery.procedure : 'Műtét', surgery?.procedure && surgery.indication || surgery?.procedure || surgery?.indication],
    ['Műtét napja', date(surgery?.occurredOn) || surgery?.approximateDate],
    ['Sugárkezelés', compact(value('Sugárkezelés'))],
    ['Onkológiai gyógyszerek', compact(chemo)],
    ['Társbetegségek', value('Társbetegségek')],
    ['Veleszületett eltérések', value('Veleszületett eltérések')],
    ['Változások', value('Változások')],
  ].filter(([, text]) => !!text).slice(0, 4);
  return <section className="mr-card mr-history">
    <div className="mr-card-head"><h2>Kórelőzmény</h2>
      <Link prefetch={false} href={href} className="mr-arrow" aria-label="Anamnézis megnyitása"><ArrowUpRight size={20}/></Link>
    </div>
    <h3>{diagnosis.diagnosis || chart.reason || 'Nincs rögzített diagnózis'}</h3>
    {(diagnosis.bno || tnm) && <div className="mr-codes">
      {diagnosis.bno && <span>{diagnosis.bno}</span>}{tnm && <span>{tnm}</span>}
    </div>}
    <dl>{rows.length ? rows.map(([label, text], i) => <div key={i}><dt>{label}</dt><dd>{text}</dd></div>) :
      <div><dt>{value('Kórtörténeti összefoglaló') || chart.summary || 'Nincs további rögzített kórelőzmény.'}</dt></div>}</dl>
    <div className="mr-complaint">
      <b>{complaint || !chart.reason ? 'Jelenlegi panasz' : 'Érkezés indoka'}</b>
      <p>{complaint || chart.reason || 'Nincs rögzítve'}</p>
    </div>
  </section>;
}

function RecordList({ rows, url, details = false }: { rows: DocumentRow[]; url: string; details?: boolean }) {
  return <ul className="mr-docs">{rows.map(doc => {
    const type = doc.filename?.split('.').pop();
    return <li key={doc.id}>
      <a target="_blank" rel="noreferrer" href={url + '/' + encodeURIComponent(doc.id) + '?inline=true'}>
        <span>{details ? doc.filename : doc.description || doc.filename}</span>
        {type && type !== doc.filename && <small>{type.toUpperCase()}</small>}
      </a>
      {details && <p>{[date(doc.uploadedAt), doc.uploadedByName, doc.tags?.join(', '), doc.description].filter(Boolean).join(' · ')}</p>}
    </li>;
  })}</ul>;
}

function Messages({ logs }: { logs: CommLogRow[] }) {
  return <ul className="mr-messages">{logs.map(l => <li key={l.id}>
    <b>{date(l.createdAt, shortDate)} / {l.direction === 'patient_to_doctor' ? 'Páciens' : l.direction === 'doctor_to_patient' ? 'Orvos' :
      l.communicationType === 'phone' ? 'Telefon' : l.communicationType === 'in_person' ? 'Személyes' : 'Üzenet'}</b>
    <p>{l.subject || l.content}</p>
    {l.content && l.subject && l.subject !== l.content && <p>{l.content}</p>}
  </li>)}</ul>;
}

function TabTitle({ name, open }: { name: string; open: () => void }) {
  return <div className="mr-card-head"><h2>{name}</h2>
    <button className="mr-arrow" type="button" aria-label={name + ' megnyitása'} onClick={open}><ArrowUpRight size={20}/></button>
  </div>;
}

export function PatientBoard(props: Props) {
  const { chart, patient, episode, requested, plan, onGoToTab, children, messages } = props;
  const { patientId, exams } = chart;
  const url = '/api/patients/' + encodeURIComponent(patientId);
  const latest = exams[0];
  const clinical = useRemoteData<Workspace>(latest ? url + '/episodes/' + encodeURIComponent(latest.episodeId) + '/clinical' : null);
  const reviews = finalReviews(patientId, exams, clinical.data);
  const resolved = !latest || reviews[0]?.id === latest.id;
  const facts = resolved ? clinicalFacts(patient, reviews) : [];
  const warnings = facts.filter(f => (f.label === 'Allergia' || f.label === 'Vérhígító') && f.value &&
    !['Nem', 'Nem jelez', 'Nincs'].includes(f.value));
  const dental = useDentalBoard(patient, reviews);
  const appointments = usePatientAppointments(patientId);
  const visits = appointments.rows || [];
  const items = (plan.data?.items || []).filter(i => i.patientId === patientId);
  const docs = useRemoteData<{ documents: DocumentRow[] }>(url + '/documents');
  const documents = (docs.data?.documents || []).filter(d => d.patientId === patientId)
    .sort((a, b) => Date.parse(b.uploadedAt) - Date.parse(a.uploadedAt));
  const logs = (messages.data?.logs || []).filter(l => l.patientId === patientId)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  const href = patientPanelHref(patientId, 'exam', {episodeId: episode?.id});
  const dentalHref = dental.review ? patientPanelHref(patientId, 'exam', {
    episodeId: dental.review.episodeId, clinicalReviewId: dental.review.id,
  }, 'adatfelulvizsgalat') : href;
  const deceased = !!patient.halalDatum || visits.some(v => v.patientDeceased);
  if (patient.id !== patientId) return null;
  return <>
    <div className="mr-board">
      <BoardHeader {...props} />
      <div className="mr-content">
        {props.navigation}
        {requested && !episode && <p role="alert" className="mr-alert">A megadott kezelés nem található ezen a kartonon.</p>}
        {warnings.length > 0 && <div className="mr-alert">{warnings.map(w => <span key={w.label}><strong>{w.label}</strong> · {w.value}</span>)}</div>}
        <div className="mr-primary">
          {resolved ? <>
            <HistoryCard chart={chart} patient={patient} facts={facts} reviews={reviews} href={href}/>
            <DentalCard data={dental} href={dentalHref} />
          </> : <section className="mr-card mr-wait">
            <h2>Kórelőzmény és fogazat</h2>
            <RemoteDataState status={clinical.status === 'loading' ? 'loading' : 'error'} label="A legutóbbi vizsgálat" onRetry={clinical.retry}>{null}</RemoteDataState>
          </section>}
          <TreatmentCard chart={chart} episode={episode} items={items} visits={appointments.rows}
            deceased={deceased} status={plan.status} retry={plan.retry} />
        </div>
        <ClinicalTimeline mode="overview" chart={chart} visits={visits} items={items} reviews={reviews} />
        <div className="mr-secondary">
          <Outcomes chart={chart} episodeId={episode?.id} />
          <section className="mr-card">
            <TabTitle name="Dokumentumok" open={() => onGoToTab('adminisztracio')} />
            <RemoteDataState status={docs.status} label="A dokumentumok" onRetry={docs.retry}>
              {documents.length ? <RecordList rows={documents.slice(0, 5)} url={url + '/documents'} /> : <p className="mr-empty">Nincs feltöltött dokumentum.</p>}
            </RemoteDataState>
          </section>
          <section className="mr-card">
            <TabTitle name="Kommunikáció" open={() => onGoToTab('kommunikacio')} />
            <RemoteDataState status={messages.status} label="A kommunikáció" onRetry={messages.retry}>
              {logs.length ? <Messages logs={logs.slice(0, 2)} /> : <p className="mr-empty">Nincs rögzített kommunikáció.</p>}
            </RemoteDataState>
          </section>
        </div>
      </div>
    </div>
    <div className="space-y-4 px-3 sm:px-5">
      {children}
      <div className="mr-board mr-details">
        <ClinicalTimeline mode="overflow" chart={chart} visits={visits} items={items} reviews={reviews} />
        {resolved && <>
          <section className="mr-card">
            <div className="mr-card-head"><h2>Klinikai adatok</h2>{latest && <span>{date(latest.effectiveOn)}</span>}</div>
            <dl className="mr-facts">{facts.map(f => <div key={f.label}>
              <dt>{f.label}{f.review && f.review !== reviews[0] && ' · ' + date(f.review.effectiveOn)}</dt>
              <dd>{f.value || 'Nincs adat'}</dd>
            </div>)}</dl>
          </section>
          <DentalNotes data={dental} />
        </>}
        {!!documents.length && <section className="mr-card">
          <h2>Feltöltött fájlok</h2><RecordList rows={documents} url={url + '/documents'} details />
        </section>}
        {logs.length > 2 && <section className="mr-card"><h2>Korábbi kommunikáció</h2><Messages logs={logs.slice(2)} /></section>}
      </div>
      <ScheduleDetails patientId={patientId} episodeId={episode?.id} items={items} planStatus={plan.status} deceased={deceased}
        episodeTitles={Object.fromEntries(chart.episodes.map(ep => [ep.id, ep.title]))} {...appointments}/>
    </div>
  </>;
}
