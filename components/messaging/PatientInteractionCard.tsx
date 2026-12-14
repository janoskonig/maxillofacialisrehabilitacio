'use client';

import { useEffect, useState } from 'react';
import { ArrowUpRight, Building2, Calendar, CheckCircle, ChevronDown, ClipboardList, Clock, FileText, ListChecks, MapPin, XCircle } from 'lucide-react';
import type { PatientInteraction } from '@/lib/types/patient-interaction';
import { getAppointmentTypeLabel } from '@/lib/appointment-constants';
import { AppointmentOfferActions, formatPortalAppointmentTime } from '../patient-portal/AppointmentOfferActions';

type Status = NonNullable<PatientInteraction['status']>;
type ThreadItem = { id: string; createdAt: Date | string; interaction?: PatientInteraction | null };

const statusLabels: Record<Status, string> = {
  pending: 'Válaszra vár', approved: 'Elfogadva', rejected: 'Elutasítva',
  expired: 'Lejárt', withdrawn: 'Visszavonva', completed: 'Teljesítve',
  cancelled: 'Lemondva', rescheduled: 'Módosítva', closed: 'Lezárva',
};
const channelLabels = { email: 'E-mailben', portal: 'A portálon', chat: 'A chatben' };
const timeZone = 'Europe/Budapest';
const clock = new Intl.DateTimeFormat('hu-HU', { timeZone, timeStyle: 'short' });
const shortDate = new Intl.DateTimeFormat('hu-HU', { timeZone, dateStyle: 'medium', timeStyle: 'short' });

function deadline(card: PatientInteraction) {
  const end = card.expiresAt ? Date.parse(card.expiresAt) : Infinity;
  const start = card.kind === 'offer' && card.startTime ? Date.parse(card.startTime) : Infinity;
  return Math.min(end, start);
}

function effectiveStatus(card: PatientInteraction) {
  return card.status === 'pending' && deadline(card) <= Date.now() ? 'expired' : card.status;
}

// The API supplies authoritative status. Also retire actions locally if the window closes in an open tab.
function useNextDeadline(time: number) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!Number.isFinite(time) || time <= Date.now()) return;
    let timer: ReturnType<typeof setTimeout>;
    function schedule() {
      const ms = time - Date.now();
      if (ms <= 0) tick(n => n + 1);
      else timer = setTimeout(schedule, Math.min(ms, 2_147_483_647));
    }
    schedule();
    return () => clearTimeout(timer);
  }, [time]);
}

export function PendingInteractionShortcut({ items, onJump, patient = false }: {
  items: ThreadItem[];
  onJump: (id: string) => void;
  patient?: boolean;
}) {
  const pending = items.filter((m): m is ThreadItem & { interaction: PatientInteraction } =>
    !!m.interaction && m.interaction.kind !== 'activity' && effectiveStatus(m.interaction) === 'pending');
  useNextDeadline(Math.min(...pending.map(m => deadline(m.interaction))));
  if (!pending.length) return null;
  const label = patient ? 'teendő' : 'függőben';
  return (
    <label className="relative inline-flex min-h-[44px] shrink-0 items-center gap-1 px-2 text-sm font-medium text-blue-700 dark:text-blue-200 bg-blue-50 dark:bg-blue-950/60 rounded-lg focus-within:ring-2 focus-within:ring-blue-400">
      <ListChecks className="w-4 h-4" aria-hidden />
      {pending.length} <span className="hidden lg:inline">{label}</span>
      <ChevronDown className="w-3 h-3 hidden sm:block" aria-hidden />
      <select className="absolute inset-0 w-full h-full opacity-0 cursor-pointer" value=""
        aria-label={`Ugrás a teendőhöz (${pending.length})`} onChange={e => onJump(e.target.value)}>
        <option disabled value="">Teendők a beszélgetésben</option>
        {pending.map(({ id, interaction }) => (
          <option key={id} value={id}>
            {interaction.title}{interaction.startTime ? ' · ' + shortDate.format(new Date(interaction.startTime)) : ''}
          </option>
        ))}
      </select>
    </label>
  );
}

function InteractionBadge({ card, status }: { card: PatientInteraction; status: Status }) {
  const pending = status === 'pending';
  const success = status === 'approved' || status === 'completed';
  const negative = status === 'rejected' || status === 'cancelled';
  const Icon = pending ? Clock : success ? CheckCircle : negative ? XCircle : Calendar;
  const color = pending ? 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200'
    : success ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200'
      : negative ? 'bg-red-50 text-red-700 dark:bg-red-950 dark:text-red-200'
        : 'bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-200';
  const label = status === 'completed' && card.kind === 'ohip' ? 'Kitöltve'
    : status === 'completed' && card.kind === 'document' ? 'Beérkezett'
      : status === 'pending' && card.kind === 'ohip' ? 'Kitöltésre vár'
        : statusLabels[status];
  return <span className={`inline-flex items-center gap-1 rounded-full px-2 py-1 text-xs font-medium ${color}`}>
    <Icon className="w-3.5 h-3.5" aria-hidden />{label}
  </span>;
}

function VisitDetails({ card }: { card: PatientInteraction }) {
  if (!card.startTime) return null;
  const date = new Date(card.startTime);
  const localPart = (key: 'month' | 'day' | 'weekday' | 'year') =>
    date.toLocaleString('hu-HU', { timeZone, [key]: key === 'weekday' ? 'long' : key === 'month' ? 'short' : 'numeric' });
  const subtitle = [getAppointmentTypeLabel(card.appointmentType), card.dentistName].filter(Boolean).join(' · ');
  return <>
    <div className="flex items-center gap-3">
      <div aria-hidden className="shrink-0 min-w-[3.25rem] rounded-lg text-center overflow-hidden bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-200">
        <div className="bg-medical-primary text-white text-xs font-semibold tracking-wide uppercase py-0.5">{localPart('month').replace('.', '')}</div>
        <div className="text-xl font-semibold py-0.5">{localPart('day')}</div>
      </div>
      <div className="min-w-0">
        <time dateTime={card.startTime} aria-label={formatPortalAppointmentTime(card.startTime)} className="block text-lg font-semibold first-letter:uppercase">
          {localPart('weekday')}, {clock.format(date)}
        </time>
        <div className="text-sm text-gray-600 dark:text-gray-300">{[localPart('year'), subtitle].filter(Boolean).join(' · ')}</div>
      </div>
    </div>
    {(card.cim || card.teremszam) && (
      <div className="flex items-start gap-1.5 text-sm text-gray-600 dark:text-gray-300">
        <MapPin aria-hidden className="w-4 h-4 mt-0.5 shrink-0" />
        <span>{[card.cim, card.teremszam && card.teremszam + '. terem'].filter(Boolean).join(' · ')}</span>
      </div>
    )}
  </>;
}

export function PatientInteractionCard({ id, interaction: card, createdAt, onRefresh }: ThreadItem & {
  interaction: PatientInteraction;
  /** Only the portal passes this. The server independently checks the patient's session. */
  onRefresh?: () => void | Promise<void>;
}) {
  useNextDeadline(card.status === 'pending' ? deadline(card) : Infinity);
  const status = effectiveStatus(card);
  const visit = card.kind === 'appointment' || card.kind === 'offer';
  const compact = visit && (status === 'rejected' || status === 'expired' || status === 'withdrawn' || status === 'cancelled' || status === 'rescheduled');
  const Icon = card.kind === 'ohip' ? ClipboardList : FileText;
  const link = onRefresh && card.action && card.action !== 'decide'
    && card.href?.startsWith('/patient-portal/') && card.actionLabel
    && (!status || status === 'pending' || card.action === 'appointments');
  const mayDecide = card.kind === 'offer' && card.action === 'decide' && status === 'pending';
  if (card.kind === 'activity') {
    return <div data-message-id={id} className="my-2 text-center text-xs text-gray-600 dark:text-gray-300 [overflow-wrap:anywhere]">
      {[card.title, card.startTime && shortDate.format(new Date(card.startTime)), card.description,
        card.channel && channelLabels[card.channel], clock.format(new Date(createdAt))].filter(Boolean).join(' · ')}
    </div>;
  }
  return (
    <article data-message-id={id} className="my-2 w-full max-w-[28rem] [overflow-wrap:anywhere] text-gray-900 dark:text-gray-100">
      <div className="mb-1 flex items-center gap-1 text-xs text-gray-600 dark:text-gray-300">
        <Building2 aria-hidden className="h-3.5 w-3.5 shrink-0" />
        <span>{card.kind === 'document' || card.kind === 'summary' ? 'Rendelő' : 'Rendelő · Automatikus értesítés'}</span>
        <time className="ml-auto">{clock.format(new Date(createdAt))}</time>
      </div>
      <div className="space-y-3 rounded-2xl rounded-tl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 p-3 sm:p-4 shadow-sm">
        <div className="flex flex-wrap items-center gap-2">
          {!visit && <Icon aria-hidden className="w-5 h-5 text-blue-600 dark:text-blue-300" />}
          <h4 className="text-sm sm:text-base font-semibold mr-auto">{card.title}</h4>
          {status && !(link && status === 'pending') && <InteractionBadge card={card} status={status} />}
        </div>
        {visit && (compact && card.startTime
          ? <div className="text-sm">{formatPortalAppointmentTime(card.startTime)}</div>
          : <VisitDetails card={card} />)}
        {card.description && <p className="text-sm text-gray-700 dark:text-gray-200 whitespace-pre-wrap">{card.description}</p>}
        {card.expiresAt && status === 'pending' && <p className="text-sm text-gray-600 dark:text-gray-300">
          Határidő · {shortDate.format(new Date(card.expiresAt))}
        </p>}
        {card.decidedAt && <p className="text-xs text-gray-600 dark:text-gray-300">
          {card.channel && channelLabels[card.channel] + ' · '}{shortDate.format(new Date(card.decidedAt))}
        </p>}
        {mayDecide && onRefresh && card.appointmentId && card.offerId && card.startTime && (
          <AppointmentOfferActions channel="chat" appointmentId={card.appointmentId} offerId={card.offerId}
            startTime={card.startTime} onRefresh={onRefresh} />
        )}
        {link && <a href={card.href} className="inline-flex items-center justify-center gap-1.5 px-3 py-2 min-h-[44px] rounded-lg text-sm font-semibold text-blue-700 dark:text-blue-200 bg-blue-50 dark:bg-blue-950 hover:underline">
          {card.actionLabel} <ArrowUpRight aria-hidden className="w-4 h-4 shrink-0" />
        </a>}
      </div>
    </article>
  );
}
