import Link from 'next/link';
import { appointmentManagementHref } from '@/lib/appointment-navigation';
import { statusConfig } from '../../visit-plan-types';
import type { UnassignedWork } from './clinic';

type Props = { work: UnassignedWork; onManage?: (id: string) => void };

export function UnassignedWorkList({ work, onManage }: Props) {
  const { patientId, episodeId, phases, appointments, selectedPhaseId } = work;
  function booking(id: string, label: string, startTime?: string | null) {
    const time = startTime && Number.isFinite(Date.parse(startTime)) ? new Date(startTime).toLocaleString('hu-HU', {
      timeZone: 'Europe/Budapest', year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
    }) : '';
    return <Link prefetch={false} href={appointmentManagementHref({ id, patientId, episodeId })}
      className="font-semibold text-[var(--vp-blue)] underline"
      aria-label={['Időpont megnyitása', label, time].filter(Boolean).join(' · ')}
      onClick={event => {
        if (!onManage || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
        event.preventDefault();
        onManage(id);
      }}>{time || 'Időpont megnyitása'}</Link>;
  }
  return <section aria-label="Alkalomhoz nem rendelt adatok"
    className="mb-3 space-y-2 rounded-xl border border-[var(--vp-line)] bg-[var(--vp-surface)] p-3 text-sm">
    {phases.length > 0 && <>
      <h3 className="font-semibold">Alkalomhoz nem rendelt munkafázisok ({phases.length})</h3>
      <ul>{phases.map(p => <li key={p.id} aria-current={p.id === selectedPhaseId || undefined}
        className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-md px-2 py-1.5 aria-[current=true]:bg-[var(--vp-soft)]">
        <strong className="mr-auto break-words">{p.label}</strong>
        <span>{statusConfig[p.status]?.label ?? p.status}</span>
        {p.appointmentId && booking(p.appointmentId, p.label, p.startTime)}
      </li>)}</ul>
    </>}
    {appointments.length > 0 && <>
      <h3 className="font-semibold">Alkalomhoz nem rendelt időpontok ({appointments.length})</h3>
      <ul className="flex flex-wrap gap-3 px-2">{appointments.map((a, index) =>
        <li key={a.id}>{booking(a.id, (index + 1) + '. foglalás', a.startTime)}</li>)}</ul>
    </>}
    <p className="text-xs text-[var(--vp-sub)]">Ezek a tételek itt csak megtekinthetők. Az ütemezés csak a tervezett alkalmakra vonatkozik.</p>
  </section>;
}
