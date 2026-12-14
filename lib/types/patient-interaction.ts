/** Patient-safe fields on a server-authored message. Never reconstructed from message text. */
export interface PatientInteraction {
  kind: 'offer' | 'appointment' | 'ohip' | 'consent' | 'self_fill' | 'document' | 'summary' | 'activity';
  title: string;
  description?: string;
  status?: 'pending' | 'approved' | 'rejected' | 'expired' | 'withdrawn' | 'completed' | 'cancelled' | 'rescheduled' | 'closed';
  appointmentId?: string;
  offerId?: string;
  startTime?: string;
  dentistName?: string;
  appointmentType?: string;
  cim?: string;
  teremszam?: string;
  decidedAt?: string;
  channel?: 'email' | 'portal' | 'chat';
  action?: 'decide' | 'questionnaire' | 'profile' | 'documents' | 'appointments';
  actionLabel?: string;
  href?: string;
  expiresAt?: string;
  episodeId?: string | null;
  timepoint?: string;
}
