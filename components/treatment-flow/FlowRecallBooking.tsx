'use client';

import { useState } from 'react';
import { FlowAppointmentDialog } from './FlowAppointmentDialog';
import { NotificationNotice, type NotificationNoticeData } from '@/components/appointments/NotificationNotice';
import { useRemoteData } from '@/hooks/useRemoteData';
import { RemoteDataState } from '@/components/ui/RemoteDataState';
import type { PatientEpisode } from '@/lib/types';

type Task = { id: string; episodeId: string; completedAt?: string | null; appointmentId?: string | null };

export function FlowRecallBooking({ patientId, episode, patientName, recallTaskId, onClose }: {
  patientId: string; episode: PatientEpisode; patientName?: string | null; recallTaskId: string; onClose: () => void;
}) {
  const [notice, setNotice] = useState<NotificationNoticeData | null>(null);
  const query = useRemoteData<{ recallTasks: Task[] }>(
    '/api/episodes/' + encodeURIComponent(episode.id) + '/recall-tasks?readOnly=1'
  );
  const task = query.data?.recallTasks?.find(t => t.id === recallTaskId && t.episodeId === episode.id);
  if (notice) return <NotificationNotice notice={notice} dismiss={onClose} />;
  return <RemoteDataState status={query.status} label="A visszarendelés" onRetry={query.retry}>
    {task && !task.completedAt && !task.appointmentId && episode.status === 'open' && episode.patientId === patientId
      ? <FlowAppointmentDialog patientId={patientId} patientName={patientName} action={{kind:'book'}}
          episode={episode} recallTaskId={task.id} onSaved={result => {
            setNotice(result);
            window.dispatchEvent(new CustomEvent('treatment-flow:changed', {detail: {patientId, episodeId:episode.id}}));
          }} onClose={onClose} />
      : <div className="card" role="alert">Ez a visszarendelés már nem foglalható.
          <button type="button" className="ml-2 underline" onClick={onClose}>Vissza az időpontokhoz</button>
        </div>}
  </RemoteDataState>;
}
