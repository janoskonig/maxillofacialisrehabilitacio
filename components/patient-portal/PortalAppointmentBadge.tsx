import { AlertCircle, CheckCircle, XCircle } from 'lucide-react';

interface PortalAppointment {
  startTime: string;
  approvalStatus: string | null;
  appointmentStatus: string | null;
}

function badgeFor({ approvalStatus, appointmentStatus, startTime }: PortalAppointment) {
  if (approvalStatus === 'rejected') {
    return { Icon: XCircle, label: 'Elutasítva', color: 'bg-red-100 dark:bg-red-950/50 text-red-700 dark:text-red-300' };
  }
  const muted = 'bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-300';
  if (appointmentStatus === 'cancelled_by_doctor' || appointmentStatus === 'cancelled_by_patient') {
    return { Icon: XCircle, label: approvalStatus === 'pending' ? 'Visszavonva' : 'Lemondva', color: muted };
  }
  if (appointmentStatus === 'completed') {
    return { Icon: CheckCircle, label: 'Lezárva', color: 'bg-blue-100 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300' };
  }
  if (appointmentStatus === 'no_show') {
    return { Icon: XCircle, label: 'Nem jelent meg', color: muted };
  }
  if (appointmentStatus === 'unsuccessful') {
    return { Icon: XCircle, label: 'Sikertelen', color: muted };
  }
  if (approvalStatus === 'pending') {
    if (Date.parse(startTime) <= Date.now()) return { Icon: XCircle, label: 'Lejárt', color: muted };
    return { Icon: AlertCircle, label: 'Válaszra vár', color: 'bg-orange-100 dark:bg-orange-950/50 text-orange-700 dark:text-orange-300' };
  }
  if (approvalStatus === 'approved') {
    return { Icon: CheckCircle, label: 'Elfogadva', color: 'bg-green-100 dark:bg-green-950/50 text-green-700 dark:text-green-300' };
  }
  if (!appointmentStatus && Date.parse(startTime) > Date.now()) {
    return { Icon: CheckCircle, label: 'Lefoglalva', color: 'bg-green-100 dark:bg-green-950/50 text-green-700 dark:text-green-300' };
  }
  return null;
}

export function PortalAppointmentBadge({ appointment }: { appointment: PortalAppointment }) {
  const badge = badgeFor(appointment);
  if (!badge) return null;
  return (
    <span className={`inline-flex items-center gap-1 px-2 py-1 text-xs font-medium rounded ${badge.color}`}>
      <badge.Icon aria-hidden className="w-3 h-3" />
      {badge.label}
    </span>
  );
}
