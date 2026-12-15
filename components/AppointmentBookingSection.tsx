'use client';

import { AppointmentDateTime } from '@/components/appointments/AppointmentDateTime';
import { useCallback, useEffect, useId, useState } from 'react';
import Link from 'next/link';
import {
  Calendar,
  Clock,
  Download,
  CheckCircle2,
  Plus,
  X,
  XCircle,
  AlertCircle,
  Clock as ClockIcon,
  Edit2,
  Shuffle,
  Undo2,
  AlertTriangle,
} from 'lucide-react';
import { formatDateTime, digitsOnly } from '@/lib/dateUtils';
import { DateTimePicker } from './DateTimePicker';
import { Patient } from '@/lib/types';
import {
  useAppointmentBooking,
  type Appointment,
  type AppointmentType,
  type AppointmentStatus,
} from '@/hooks/useAppointmentBooking';
import { CascadeIntentsModal, type SlotIntentForCascade } from './CascadeIntentsModal';
import {
  ReassignStepModal,
  type ReassignStepCandidate,
  type ReassignStepPayload,
} from './ReassignStepModal';
import {
  UnsuccessfulAttemptModal,
  type UnsuccessfulAttemptConfirmPayload,
} from './UnsuccessfulAttemptModal';
import { RevertUnsuccessfulModal } from './RevertUnsuccessfulModal';
import { CancelAppointmentDialog } from './CancelAppointmentDialog';
import type { WorklistItemBackend } from '@/lib/worklist-types';
import { APPOINTMENT_TYPE_OPTIONS, getAppointmentTypeLabel } from '@/lib/appointment-constants';
import { HistoricalAppointmentForm } from './HistoricalAppointmentForm';
import { canCancelAppointment, canMoveAppointment, canDownloadCalendar, outcomePatch } from '@/lib/appointment-actions';
import { NotificationNotice, type NotificationNoticeData } from './appointments/NotificationNotice';
import { OutcomeCorrection } from './appointments/OutcomeCorrection';
import { groupPatientAppointments } from '@/lib/patient-appointment-groups';

interface AppointmentBookingSectionProps {
  patientId: string | null | undefined;
  episodeId?: string | null;
  pool?: 'consult' | 'work' | 'control';
  isViewOnly?: boolean;
  onSavePatientBeforeBooking?: () => Promise<Patient>;
  isPatientDirty?: boolean;
  isNewPatient?: boolean;
  onPatientSaved?: (savedPatient: Patient) => void;
  /** Önálló kártyában renderelve (terv-hub): nincs felső elválasztó és belső címsor. */
  standalone?: boolean;
  bookingOnly?: boolean;
  fixedAppointmentType?: AppointmentType;
  recallTaskId?: string | null;
  onBooked?: (appointmentId?: string) => void;
  /** Open the existing status dialog from a linked visit, after appointments load. */
  openStatusAppointmentId?: string | null;
  onStatusOpened?: () => void;
}

export function AppointmentBookingSection({
  patientId,
  episodeId,
  pool = 'consult',
  isViewOnly = false,
  onSavePatientBeforeBooking,
  isPatientDirty = false,
  isNewPatient = false,
  onPatientSaved,
  standalone = false,
  bookingOnly = false,
  fixedAppointmentType,
  recallTaskId = null,
  onBooked,
  openStatusAppointmentId,
  onStatusOpened,
}: AppointmentBookingSectionProps) {
  const {
    availableSlots,
    appointments,
    loading,
    loadError,
    retryLoad,
    userRole,
    roleLoaded,
    availableCims,
    DEFAULT_CIM,
    bookAppointment,
    cancelAppointment,
    cancelAppointmentWithOffer,
    modifyAppointment,
    updateAppointmentStatus,
    markUnsuccessful,
    revertUnsuccessful,
    createAndBookSlot,
    downloadCalendar,
    refreshData,
  } = useAppointmentBooking(patientId, pool);

  // UI form state
  const [selectedSlot, setSelectedSlot] = useState<string>('');
  const [showNewSlotForm, setShowNewSlotForm] = useState(false);
  const [showBookingForm,setShowBookingForm]=useState(bookingOnly);
  const [expandedLists,setExpandedLists]=useState({undocumented:false,history:false});
  const [listLimits,setListLimits]=useState({upcoming:5,undocumented:5,history:10});
  const appointmentListId=useId();
  const [showHistorical,setShowHistorical]=useState(false);
  const [newSlotDateTime, setNewSlotDateTime] = useState<Date | null>(null);
  const [newSlotTeremszam, setNewSlotTeremszam] = useState<string>('');
  const [newSlotCim, setNewSlotCim] = useState<string>('');
  const [newSlotAppointmentType, setNewSlotAppointmentType] = useState<AppointmentType | null>(fixedAppointmentType ?? null);
  const [customCim, setCustomCim] = useState<string>('');
  const [customTeremszam, setCustomTeremszam] = useState<string>('');
  const [selectedAppointmentType, setSelectedAppointmentType] = useState<AppointmentType | null>(fixedAppointmentType ?? null);
  const [editingAppointment, setEditingAppointment] = useState<Appointment | null>(null);
  const [newModifyDateTime, setNewModifyDateTime] = useState<Date | null>(null);
  const [newModifyTeremszam, setNewModifyTeremszam] = useState<string>('');
  const [newModifyAppointmentType, setNewModifyAppointmentType] = useState<AppointmentType | null>(null);
  const [editingStatus, setEditingStatus] = useState<Appointment | null>(null);
  const [cancelDialogAppointment, setCancelDialogAppointment] = useState<Appointment | null>(null);
  const [cascadeAfterModify, setCascadeAfterModify] = useState<{
    episodeId: string;
    deltaMs: number;
    intents: SlotIntentForCascade[];
  } | null>(null);
  const [notice, setNotice] = useState<NotificationNoticeData | null>(null);
  useEffect(() => { setNotice(null); }, [patientId]);
  const [correctionReason, setCorrectionReason] = useState('');
  const [statusForm, setStatusForm] = useState<{
    appointmentStatus: AppointmentStatus | null;
    completionNotes: string;
    isLate: boolean;
    appointmentType: AppointmentType | null;
  }>({
    appointmentStatus: null,
    completionNotes: '',
    isLate: false,
    appointmentType: null,
  });
  /**
   * „Másik fázisra" modal kontextus — egy meglévő foglalás snapshot-ának
   * (step_code / step_seq / work_phase_id + episode_work_phases.appointment_id
   * link) átkötése egy másik EWP-re. Múltbeli appointmentekre is működik:
   * ilyenkor a fázis tényállapota nem változik, csak a hivatkozás frissül.
   */
  const [reassignCtx, setReassignCtx] = useState<{
    appointment: Appointment;
    sourceItem: WorklistItemBackend;
    candidates: ReassignStepCandidate[];
  } | null>(null);
  const [reassignLoading, setReassignLoading] = useState<string | null>(null);
  const [reassignError, setReassignError] = useState<string | null>(null);
  const [unsuccessfulModalAppointment, setUnsuccessfulModalAppointment] =
    useState<Appointment | null>(null);
  const [revertModalAppointment, setRevertModalAppointment] =
    useState<Appointment | null>(null);
  useEffect(()=>{
    setExpandedLists({undocumented:false,history:false});
    setListLimits({upcoming:5,undocumented:5,history:10});
    setShowBookingForm(bookingOnly);
    setShowHistorical(false);
  },[patientId,bookingOnly]);

  const resolvePatientId = async (actionLabel = 'foglalása'): Promise<string | null> => {
    let currentPatientId = patientId;
    if ((isNewPatient || isPatientDirty) && onSavePatientBeforeBooking) {
      try {
        const savedPatient = await onSavePatientBeforeBooking();
        currentPatientId = savedPatient.id;
        if (onPatientSaved) {
          onPatientSaved(savedPatient);
        }
      } catch (error: any) {
        const errorMessage = error instanceof Error ? error.message : 'Hiba történt a beteg mentésekor';
        alert(`Hiba a beteg mentésekor: ${errorMessage}. Az időpont ${actionLabel} megszakadt.`);
        return null;
      }
    }
    if (!currentPatientId) {
      alert('Hiba: A beteg ID nem elérhető. Kérjük, mentse el először a beteg adatait.');
      return null;
    }
    return currentPatientId;
  };

  const handleBookAppointment = async () => {
    if (!selectedSlot) {
      alert('Kérjük, válasszon időpontot!');
      return;
    }

    const resolvedPatientId = await resolvePatientId();
    if (!resolvedPatientId) return;

    if (!confirm('Biztosan le szeretné foglalni ezt az időpontot?')) return;

    const effectivePool = pool === 'work' && !episodeId ? 'consult' : (pool ?? (episodeId ? 'work' : 'consult'));
    const result = await bookAppointment({
      patientId: resolvedPatientId,
      timeSlotId: selectedSlot,
      episodeId: episodeId ?? null,
      pool: effectivePool,
      cim: customCim || (availableCims.length === 1 ? DEFAULT_CIM : null),
      teremszam: customTeremszam.trim() || null,
      appointmentType: selectedAppointmentType || null,
      recallTaskId,
    });

    if (result.success) {
      if(!bookingOnly)setShowBookingForm(false);
      setSelectedSlot('');
      setCustomCim('');
      setCustomTeremszam('');
      setSelectedAppointmentType(fixedAppointmentType ?? null);
      onBooked?.(result.appointmentId);
      alert('Időpont sikeresen lefoglalva!');
    } else {
      alert(result.error || 'Hiba történt az időpont foglalásakor');
    }
  };

  const handleDownloadCalendar = async (appointmentId: string) => {
    const result = await downloadCalendar(appointmentId);
    if (!result.success) {
      alert(result.error || 'Hiba történt a naptár fájl letöltésekor');
    }
  };

  // A lemondás dialógusban történik: „csak lemondás" vagy „lemondás és új
  // időpont ajánlása" (feltételes ajánlat e-mailben) — lásd CancelAppointmentDialog.
  const handleCancelAppointment = (appointment: Appointment) => {
    setCancelDialogAppointment(appointment);
  };

  const handleModifyAppointment = (appointment: Appointment) => {
    setEditingAppointment(appointment);
    setNewModifyDateTime(null);
    setNewModifyTeremszam(appointment.teremszam ?? '');
    setNewModifyAppointmentType(appointment.appointmentType || null);
  };

  const handleSaveModification = async () => {
    if (!editingAppointment || !newModifyDateTime) {
      alert('Kérjük, válasszon dátumot és időt!');
      return;
    }

    if (newModifyDateTime <= new Date()) {
      alert('Az időpont csak jövőbeli dátum lehet!');
      return;
    }

    if (!confirm('Biztosan módosítani szeretné ezt az időpontot?')) return;

    const result = await modifyAppointment(editingAppointment.id, {
      startTime: newModifyDateTime,
      ...(newModifyTeremszam !== (editingAppointment.teremszam ?? '') && { teremszam: newModifyTeremszam.trim() || null }),
      ...(newModifyAppointmentType !== (editingAppointment.appointmentType ?? null) && { appointmentType: newModifyAppointmentType }),
    });

    if (result.success) {
      const episodeId = editingAppointment.episodeId ?? null;
      const stepSeq = editingAppointment.stepSeq ?? -1;
      const oldStart = new Date(editingAppointment.startTime);
      const deltaMs = newModifyDateTime.getTime() - oldStart.getTime();

      setEditingAppointment(null);
      setNewModifyDateTime(null);
      setNewModifyTeremszam('');
      setNewModifyAppointmentType(null);
      setNotice({ patientId: editingAppointment.patientId, result: 'Időpont módosítva.', notifications: result.notifications });

      if (episodeId && deltaMs !== 0) {
        try {
          const r = await fetch(`/api/episodes/${episodeId}/slot-intents`, { credentials: 'include' });
          const data = await r.json();
          const all = (data.intents || []) as SlotIntentForCascade[];
          const subsequent = all.filter((i) => (i.stepSeq ?? -1) > stepSeq);
          if (subsequent.length > 0) {
            setCascadeAfterModify({ episodeId, deltaMs, intents: subsequent });
          }
        } catch {
          // non-blocking
        }
      }
    } else {
      alert(result.error || 'Hiba történt az időpont módosításakor');
    }
  };

  const handleCascadeConfirm = async (selectedIntentIds: string[]) => {
    if (!cascadeAfterModify || selectedIntentIds.length === 0) return;
    const { episodeId, deltaMs } = cascadeAfterModify;
    const sign = deltaMs >= 0 ? 1 : -1;
    const abs = Math.abs(deltaMs);
    const days = Math.floor(abs / (24 * 60 * 60 * 1000));
    let rest = abs % (24 * 60 * 60 * 1000);
    const hours = Math.floor(rest / (60 * 60 * 1000));
    rest %= 60 * 60 * 1000;
    const minutes = Math.round(rest / (60 * 1000));
    const res = await fetch(`/api/episodes/${episodeId}/cascade-intents`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({
        delta: { days: sign * days, hours: sign * hours, minutes: sign * minutes },
        intentIds: selectedIntentIds,
      }),
    });
    if (res.ok) {
      await refreshData();
      // A lépés-eltolás a terv-kártya vetítését is érinti.
      window.dispatchEvent(new Event('episode-work-phases-reload'));
      alert(`Eltolva: ${selectedIntentIds.length} tervezett lépés.`);
    } else {
      const err = await res.json().catch(() => ({}));
      alert(err?.error || 'Hiba történt a tervezett lépések eltolásakor.');
    }
    setCascadeAfterModify(null);
  };

  const handleEditStatus = useCallback((appointment: Appointment) => {
    setCorrectionReason('');
    setEditingStatus(appointment);
    setStatusForm({
      appointmentStatus: appointment.appointmentStatus || null,
      completionNotes: appointment.completionNotes || '',
      isLate: appointment.isLate || false,
      appointmentType: appointment.appointmentType || null,
    });
  }, []);

  useEffect(() => {
    if (!openStatusAppointmentId || isViewOnly) return;
    const appointment = appointments.find((a) => a.id === openStatusAppointmentId);
    if (appointment) {
      handleEditStatus(appointment);
      onStatusOpened?.();
    }
  }, [openStatusAppointmentId, appointments, isViewOnly, handleEditStatus, onStatusOpened]);

  /**
   * „Másik fázisra" modal megnyitása egy meglévő foglalásra. Lekérdezi az
   * epizód EWP-it (`/api/episodes/:id/step-projections`), és a múltbeli
   * appointmentekhez is felkínál minden olyan fázist, ami:
   *   - azonos pool-ban van (control / work / consult nem keveredhet),
   *   - nincs merged-into (csak primary sorok),
   *   - nem skipped (skipped fázis explicit „nem akarjuk megcsinálni"),
   *   - nem ugyanaz, mint a foglalás jelenlegi cél fázisa.
   *
   * Completed fázisok IS jelölhetők — a backend ilyenkor csak a snapshot
   * appointment_id-t frissíti, a fázis tényállapotát nem változtatja.
   */
  const handleOpenReassign = async (appointment: Appointment) => {
    if (!appointment.episodeId) {
      alert('Ehhez a foglaláshoz nincs epizód kötve, így nem rendelhető át fázishoz.');
      return;
    }
    setReassignLoading(appointment.id);
    setReassignError(null);
    try {
      const res = await fetch(
        `/api/episodes/${appointment.episodeId}/step-projections`,
        { credentials: 'include' }
      );
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error ?? 'Nem sikerült lekérni a fázisokat.');
      }
      type ProjectedStep = {
        stepCode: string;
        label: string;
        seq: number;
        pool: string;
        status: string;
        windowStart: string | null;
        windowEnd: string | null;
        workPhaseId?: string | null;
      };
      const projected = (data.steps ?? []) as ProjectedStep[];
      const apptPool = appointment.pool ?? null;
      const candidates: ReassignStepCandidate[] = projected
        .filter(
          (s) =>
            !!s.workPhaseId &&
            (apptPool == null || s.pool === apptPool) &&
            s.status !== 'skipped' &&
            s.stepCode !== appointment.stepCode
        )
        .map((s) => ({
          workPhaseId: s.workPhaseId as string,
          stepCode: s.stepCode,
          stepLabel: s.label,
          pool: s.pool,
          windowStart: s.windowStart,
          windowEnd: s.windowEnd,
          stepSeq: s.seq ?? null,
          bookableWindowStart: null,
          bookableWindowEnd: null,
          status:
            s.status === 'completed' ||
            s.status === 'scheduled' ||
            s.status === 'pending' ||
            s.status === 'skipped'
              ? (s.status as 'completed' | 'scheduled' | 'pending' | 'skipped')
              : null,
        }));

      // Minimális WorklistItemBackend stub, hogy a meglévő ReassignStepModal
      // változtatás nélkül elfogadja a forrást — csak a UI által ténylegesen
      // olvasott mezők kellenek (pool, stepLabel, bookedAppointmentStartTime,
      // workPhaseId — utóbbi az „önmaga kizárására" a jelölt-listában).
      const sourceItem = {
        episodeId: appointment.episodeId,
        patientId: patientId ?? '',
        currentStage: '',
        nextStep: appointment.stepCode ?? '',
        stepLabel: appointment.stepLabel ?? appointment.stepCode ?? '',
        stepCode: appointment.stepCode ?? '',
        overdueByDays: 0,
        windowStart: null,
        windowEnd: null,
        durationMinutes: 0,
        pool: appointment.pool ?? 'work',
        priorityScore: 0,
        noShowRisk: 0,
        bookedAppointmentId: appointment.id,
        bookedAppointmentStartTime: appointment.startTime,
        bookedAppointmentPreviousStartTime: appointment.previousStartTime,
        workPhaseId: appointment.workPhaseId ?? null,
      } satisfies Partial<WorklistItemBackend> as WorklistItemBackend;

      setReassignCtx({ appointment, sourceItem, candidates });
    } catch (e) {
      setReassignError(e instanceof Error ? e.message : 'Hiba történt');
    } finally {
      setReassignLoading(null);
    }
  };

  const handleConfirmReassign = async (
    appointmentId: string,
    payload: ReassignStepPayload
  ) => {
    const res = await fetch(
      `/api/appointments/${appointmentId}/reassign-step`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          targetWorkPhaseId: payload.targetWorkPhaseId,
          reason: payload.reason,
        }),
      }
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data?.error ?? 'Átrendezés sikertelen');
    }
    if (data?.cleanedStaleLink) {
      console.info(
        '[reassign-step] cél fázison stale appointment_id volt (appointment %s, status %s) — takarítva',
        data.staleLinkedAppointmentId ?? 'n/a',
        data.staleLinkedAppointmentStatus ?? 'n/a'
      );
    }
    await refreshData();
    // Az átkötés az episode_work_phases.appointment_id linkeket írja át — a
    // terv-kártya BOOKED-párosítása is frissüljön.
    window.dispatchEvent(new Event('episode-work-phases-reload'));
  };

  const handleSaveStatus = async () => {
    if (!editingStatus) return;

    if (statusForm.appointmentStatus === 'completed' && !statusForm.completionNotes.trim()) {
      alert('A "mi történt?" mező kitöltése kötelező sikeresen teljesült időpont esetén.');
      return;
    }

    if (editingStatus.appointmentStatus === 'completed' && statusForm.appointmentStatus !== 'completed' &&
        !correctionReason) {
      alert('Adja meg a helyesbítés indokát.');
      return;
    }
    const patch = outcomePatch(editingStatus, { ...statusForm, correctionReason });
    if (!Object.keys(patch).length) {
      setEditingStatus(null);
      return;
    }
    const result = await updateAppointmentStatus(editingStatus.id, {
      ...patch,
      ...(editingStatus.rowVersion && { expectedVersion: editingStatus.rowVersion }),
    });
    if (result.success) {
      setEditingStatus(null);
      setStatusForm({
        appointmentStatus: null,
        completionNotes: '',
        isLate: false,
        appointmentType: null,
      });
      alert('Időpont státusza sikeresen frissítve!');
    } else {
      alert(result.error || 'Hiba történt az időpont státuszának frissítésekor');
    }
  };

  const handleCreateAndBookNewSlot = async () => {
    if (!newSlotDateTime) {
      alert('Kérjük, válasszon dátumot és időt!');
      return;
    }

    if (newSlotDateTime <= new Date()) {
      alert('Az időpont csak jövőbeli dátum lehet!');
      return;
    }

    const resolvedPatientId = await resolvePatientId('létrehozása');
    if (!resolvedPatientId) return;

    if (!confirm('Biztosan létre szeretné hozni ezt az időpontot és rögtön lefoglalni a betegnek?')) return;

    const effectivePool = pool === 'work' && !episodeId ? 'consult' : (pool ?? (episodeId ? 'work' : 'consult'));
    const result = await createAndBookSlot({
      patientId: resolvedPatientId,
      startTime: newSlotDateTime,
      pool: effectivePool,
      episodeId: episodeId ?? null,
      cim: newSlotCim || DEFAULT_CIM,
      teremszam: newSlotTeremszam.trim() || null,
      appointmentType: newSlotAppointmentType || null,
      recallTaskId,
    });

    if (result.success) {
      setNewSlotDateTime(null);
      setNewSlotCim('');
      setNewSlotTeremszam('');
      setNewSlotAppointmentType(fixedAppointmentType ?? null);
      setShowNewSlotForm(false);
      if(!bookingOnly)setShowBookingForm(false);
      alert('Új időpont sikeresen létrehozva és lefoglalva a betegnek!');
      onBooked?.(result.appointmentId);
    } else {
      alert(result.error || 'Hiba történt az időpont létrehozásakor vagy foglalásakor');
    }
  };

  if (!roleLoaded) {
    return null;
  }
  
  if (userRole !== 'beutalo_orvos' && userRole !== 'admin' && userRole !== 'fogpótlástanász') {
    return null;
  }
  
  const availableSlotsOnly = availableSlots.filter(slot => slot.status === 'available');
  const groupedAppointments=groupPatientAppointments(appointments);
  const appointmentGroups=[
    {id:'upcoming' as const,title:'Következő időpontok',items:groupedAppointments.upcoming,open:true},
    {id:'undocumented' as const,title:'Korábbi, kimenetelre váró időpontok',items:groupedAppointments.undocumented,open:expandedLists.undocumented},
    {id:'history' as const,title:'Korábbi és lezárt időpontok',items:groupedAppointments.history,open:expandedLists.history},
  ];

  const wrapperClass = standalone ? 'pt-2' : 'border-t pt-6 mt-6';

  const noticePanel = <NotificationNotice notice={notice} dismiss={() => setNotice(null)} />;
  if (loading) {
    return (
      <div className={wrapperClass}>
        {noticePanel}
        <p className="text-gray-500 dark:text-gray-400 text-sm">Betöltés...</p>
      </div>
    );
  }

  return (
    <div className={wrapperClass}>
      {noticePanel}
      {/* Modification Modal */}
      {editingAppointment && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
          <div className="bg-white dark:bg-gray-900 rounded-lg p-6 max-w-md w-full mx-4 max-h-[90vh] overflow-y-auto">
            <div className="flex justify-between items-center mb-4">
              <h3 className="text-xl font-bold text-gray-900 dark:text-gray-100">Időpont módosítása</h3>
              <button
                onClick={() => {
                  setEditingAppointment(null);
                  setNewModifyDateTime(null);
                  setNewModifyTeremszam('');
                }}
                className="text-gray-400 dark:text-gray-500 hover:text-gray-600 dark:hover:text-gray-300"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="space-y-4">
              <div>
                <p className="text-sm text-gray-600 dark:text-gray-400 mb-2">
                  <AppointmentDateTime appointment={editingAppointment} label="Jelenlegi időpont:" />
                </p>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                  Új dátum és idő megadása
                </label>
                <DateTimePicker
                  selected={newModifyDateTime}
                  onChange={(date: Date | null) => setNewModifyDateTime(date)}
                  minDate={new Date()}
                  placeholder="Válasszon dátumot és időt"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                  Teremszám (opcionális)
                </label>
                <input
                  type="text"
                  value={newModifyTeremszam}
                  onChange={(e) => setNewModifyTeremszam(digitsOnly(e.target.value))}
                  className="form-input w-full"
                  placeholder="Pl. 611"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                  Időpont típusa
                </label>
                <select
                  disabled={editingAppointment.isRecallLinked}
                  value={newModifyAppointmentType || ''}
                  onChange={(e) => setNewModifyAppointmentType(e.target.value as any || null)}
                  className="form-input w-full"
                >
                  <option value="">Nincs megadva</option>
                  {APPOINTMENT_TYPE_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>{option.label}</option>
                  ))}
                </select>
              </div>
              <div className="flex gap-2 justify-end">
                <button
                  onClick={() => {
                    setEditingAppointment(null);
                    setNewModifyDateTime(null);
                    setNewModifyTeremszam('');
                    setNewModifyAppointmentType(null);
                  }}
                  className="btn-secondary"
                >
                  Mégse
                </button>
                <button
                  onClick={handleSaveModification}
                  disabled={!newModifyDateTime}
                  className="btn-primary"
                >
                  Módosítás mentése
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      {cascadeAfterModify && (
        <CascadeIntentsModal
          open={!!cascadeAfterModify}
          onClose={() => setCascadeAfterModify(null)}
          episodeId={cascadeAfterModify.episodeId}
          deltaMs={cascadeAfterModify.deltaMs}
          intents={cascadeAfterModify.intents}
          onConfirm={handleCascadeConfirm}
        />
      )}
      {reassignError && (
        <div className="fixed bottom-4 right-4 z-[70] max-w-sm bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800 text-red-800 dark:text-red-300 text-sm p-3 rounded shadow-lg flex items-start gap-2">
          <span className="flex-1">{reassignError}</span>
          <button
            type="button"
            onClick={() => setReassignError(null)}
            className="text-red-600 dark:text-red-300 hover:text-red-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
      {reassignCtx && (
        <ReassignStepModal
          open
          onClose={() => setReassignCtx(null)}
          sourceItem={reassignCtx.sourceItem}
          candidates={reassignCtx.candidates}
          onConfirm={async (payload) => {
            await handleConfirmReassign(reassignCtx.appointment.id, payload);
          }}
        />
      )}
      {unsuccessfulModalAppointment && (
        <UnsuccessfulAttemptModal
          open
          onClose={() => setUnsuccessfulModalAppointment(null)}
          appointmentId={unsuccessfulModalAppointment.id}
          appointmentStart={unsuccessfulModalAppointment.startTime}
          stepLabel={
            unsuccessfulModalAppointment.stepLabel ??
            unsuccessfulModalAppointment.stepCode ??
            null
          }
          attemptNumber={unsuccessfulModalAppointment.attemptNumber ?? 1}
          onConfirmed={async (payload: UnsuccessfulAttemptConfirmPayload) => {
            const r = await markUnsuccessful(
              unsuccessfulModalAppointment.id,
              payload.reason
            );
            if (!r.success) {
              throw new Error(r.error || 'Sikertelen-jelölés nem sikerült.');
            }
            if (payload.shouldOpenSlotPicker) {
              alert(
                'Az új próba időpontját a beteg munkalistáján (Következő munkafázis) foglalhatod le.'
              );
            }
          }}
        />
      )}
      {revertModalAppointment && (
        <RevertUnsuccessfulModal
          open
          onClose={() => setRevertModalAppointment(null)}
          appointmentId={revertModalAppointment.id}
          appointmentStart={revertModalAppointment.startTime}
          stepLabel={
            revertModalAppointment.stepLabel ?? revertModalAppointment.stepCode ?? null
          }
          attemptNumber={revertModalAppointment.attemptNumber ?? 1}
          originalFailedReason={revertModalAppointment.attemptFailedReason ?? null}
          onConfirmed={async (reason) => {
            const r = await revertUnsuccessful(revertModalAppointment.id, reason);
            if (!r.success) {
              throw new Error(r.error || 'Visszavonás nem sikerült.');
            }
          }}
        />
      )}
      {cancelDialogAppointment && (
        <CancelAppointmentDialog
          appointment={cancelDialogAppointment}
          availableSlots={availableSlots}
          canOffer={!cancelDialogAppointment.patientDeceased && (userRole === 'admin' || userRole === 'fogpótlástanász')}
          canCreateSlot={userRole === 'admin' || userRole === 'fogpótlástanász'}
          defaultCim={DEFAULT_CIM}
          pool={pool === 'work' && !episodeId ? 'consult' : pool}
          onClose={() => setCancelDialogAppointment(null)}
          onPlainCancel={() => cancelAppointment(cancelDialogAppointment.id)}
          onCancelWithOffer={(params) => cancelAppointmentWithOffer(cancelDialogAppointment.id, params)}
          onDone={(mode, notifications) => setNotice({
            patientId: cancelDialogAppointment.patientId, notifications,
            result: mode === 'offer' ? 'Időpont lemondva. Az új ajánlat jóváhagyásra vár.' : 'Időpont lemondva.',
          })}
        />
      )}
      {/* Status Edit Modal */}
      {editingStatus && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
          <div className="bg-white dark:bg-gray-900 rounded-lg p-6 max-w-md w-full mx-4 max-h-[90vh] overflow-y-auto">
            <div className="flex justify-between items-center mb-4">
              <h3 className="text-xl font-bold text-gray-900 dark:text-gray-100">Időpont státusz szerkesztése</h3>
              <button
                onClick={() => {
                  setEditingStatus(null);
                  setStatusForm({
                    appointmentStatus: null,
                    completionNotes: '',
                    isLate: false,
                    appointmentType: null,
                  });
                }}
                className="text-gray-400 dark:text-gray-500 hover:text-gray-600 dark:hover:text-gray-300"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="space-y-4">
              <div>
                <p className="text-sm text-gray-600 dark:text-gray-400 mb-2">
                  <AppointmentDateTime appointment={editingStatus} label="Időpont:" />
                </p>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                  Státusz
                </label>
                <select
                  disabled={editingStatus.appointmentStatus === 'unsuccessful'}
                  aria-label="Státusz"
                  value={statusForm.appointmentStatus || ''}
                  onChange={(e) => {
                    const value = e.target.value || null;
                    setStatusForm({
                      ...statusForm,
                      appointmentStatus: value as any,
                    });
                  }}
                  className="form-input w-full"
                >
                  <option value="" disabled={editingStatus.appointmentStatus === 'completed'}>Nincs státusz (normál időpont)</option>
                  <option value="cancelled_by_doctor">Lemondta az orvos</option>
                  <option value="cancelled_by_patient">Lemondta a beteg</option>
                  <option value="completed">Sikeresen teljesült</option>
                  <option value="no_show">Nem jelent meg</option>
                  <option value="unsuccessful" disabled>
                    Sikertelen próba (a listában a „Sikertelen vissza” gombbal)
                  </option>
                </select>
              </div>
              {editingStatus.appointmentStatus === 'completed' && statusForm.appointmentStatus !== 'completed' && (
                <OutcomeCorrection reason={correctionReason} onChange={setCorrectionReason}
                  releaseSlot={statusForm.appointmentStatus !== 'no_show'} />
              )}
              {statusForm.appointmentStatus && (
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                    {statusForm.appointmentStatus === 'completed' ? <>Mi történt? <span className="text-red-600 dark:text-red-300">*</span></> : 'Megjegyzés'}
                  </label>
                  <textarea
                    value={statusForm.completionNotes}
                    onChange={(e) => setStatusForm({ ...statusForm, completionNotes: e.target.value })}
                    className="form-input w-full"
                    rows={3}
                    placeholder="Rövid leírás arról, hogy mi történt az időpont során..."
                  />
                </div>
              )}
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                  Időpont típusa
                </label>
                <select
                  disabled={editingStatus.isRecallLinked}
                  value={statusForm.appointmentType || ''}
                  onChange={(e) => setStatusForm({ ...statusForm, appointmentType: e.target.value as any || null })}
                  className="form-input w-full"
                >
                  <option value="">Nincs megadva</option>
                  {APPOINTMENT_TYPE_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>{option.label}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={statusForm.isLate}
                    onChange={(e) => setStatusForm({ ...statusForm, isLate: e.target.checked })}
                    className="form-checkbox"
                  />
                  <span className="text-sm font-medium text-gray-700 dark:text-gray-300">Késett a beteg</span>
                </label>
              </div>
              <div className="flex gap-2 justify-end">
                <button
                  onClick={() => {
                    setEditingStatus(null);
                    setStatusForm({
                      appointmentStatus: null,
                      completionNotes: '',
                      isLate: false,
                      appointmentType: null,
                    });
                  }}
                  className="btn-secondary"
                >
                  Mégse
                </button>
                <button
                  onClick={handleSaveStatus}
                  className="btn-primary"
                >
                  Mentés
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      {!standalone && (
        <div className="flex items-center gap-2 mb-4">
          <Calendar className="w-5 h-5 text-medical-primary" />
          <h3 className="text-lg font-semibold text-gray-900 dark:text-gray-100">Időpont foglalás</h3>
        </div>
      )}

      {loadError && (
        <div className="mb-4 flex items-start gap-2 p-3 rounded-md bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800 text-sm text-red-800 dark:text-red-300">
          <AlertCircle className="w-4 h-4 mt-0.5 text-red-600 dark:text-red-300 flex-shrink-0" />
          <div className="flex-1">
            <div className="font-medium">Nem sikerült betölteni az időpontokat</div>
            <div className="text-xs text-red-700/90 mt-0.5">{loadError}</div>
          </div>
          <button
            type="button"
            onClick={() => {
              void retryLoad();
            }}
            className="text-xs underline font-medium"
          >
            Újra
          </button>
        </div>
      )}

      {/* Appointment entry stays before the full patient history. */}
      {!isViewOnly&&<div className="mb-4 flex flex-wrap gap-2">
        {!bookingOnly&&<button type="button" className="btn-primary flex items-center gap-2" aria-expanded={showBookingForm} aria-controls={`${appointmentListId}-booking`} onClick={()=>{setShowBookingForm(v=>!v);setShowHistorical(false);}}><Plus className="w-4 h-4"/>Új időpont foglalása</button>}
        {patientId&&<button type="button" className="rounded border border-blue-300 px-3 py-2 text-sm text-medical-primary" aria-expanded={showHistorical} onClick={()=>{setShowHistorical(v=>!v);if(!bookingOnly)setShowBookingForm(false);}}>Korábbi megtörtént időpont felvétele</button>}
      </div>}
      {/* Book New Appointment */}
      {!isViewOnly && showBookingForm && (
        <div id={`${appointmentListId}-booking`} className="mb-5 space-y-4">
          {/* New slot creation for fogpótlástanász and admin */}
          {(userRole === 'fogpótlástanász' || userRole === 'admin') && (
            <div className="mb-4 p-4 bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800 rounded-md">
              <div className="flex items-center justify-between mb-3">
                <h4 className="text-sm font-medium text-gray-900 dark:text-gray-100">Új időpont kiírása és foglalása</h4>
                {!showNewSlotForm && (
                  <button
                    onClick={() => setShowNewSlotForm(true)}
                    className="text-sm text-blue-600 dark:text-blue-300 hover:text-blue-800 flex items-center gap-1"
                  >
                    <Plus className="w-4 h-4" />
                    Új időpont
                  </button>
                )}
              </div>
              {showNewSlotForm && (
                <div className="space-y-3">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                      Dátum és idő
                    </label>
                    <DateTimePicker
                      selected={newSlotDateTime}
                      onChange={(date: Date | null) => setNewSlotDateTime(date)}
                      minDate={new Date()}
                      placeholder="Válasszon dátumot és időt"
                    />
                  </div>
                  {availableCims.length > 1 ? (
                    <div>
                      <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                        Cím
                      </label>
                      <select
                        value={newSlotCim || DEFAULT_CIM}
                        onChange={(e) => setNewSlotCim(e.target.value)}
                        className="form-input w-full"
                      >
                        {availableCims.map(cim => (
                          <option key={cim} value={cim}>{cim}</option>
                        ))}
                      </select>
                    </div>
                  ) : (
                    <input type="hidden" value={DEFAULT_CIM} />
                  )}
                  <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                      Teremszám
                    </label>
                    <input
                      type="text"
                      value={newSlotTeremszam}
                      onChange={(e) => setNewSlotTeremszam(digitsOnly(e.target.value))}
                      className="form-input w-full"
                      placeholder="Pl. 611"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                      Időpont típusa
                    </label>
                    <select
                      value={newSlotAppointmentType || ''}
                      onChange={(e) => setNewSlotAppointmentType(e.target.value as any || null)}
                      disabled={Boolean(fixedAppointmentType)}
                      className="form-input w-full"
                    >
                      <option value="">Nincs megadva</option>
                      {APPOINTMENT_TYPE_OPTIONS.map((option) => (
                        <option key={option.value} value={option.value}>{option.label}</option>
                      ))}
                    </select>
                  </div>
                  <div className="flex gap-2">
                    <button
                      onClick={handleCreateAndBookNewSlot}
                      disabled={!newSlotDateTime}
                      className="btn-primary flex-1 flex items-center justify-center gap-2"
                    >
                      <Plus className="w-4 h-4" />
                      Időpont kiírása és foglalása
                    </button>
                    <button
                      onClick={() => {
                        setShowNewSlotForm(false);
                        setNewSlotDateTime(null);
                        setNewSlotCim('');
                        setNewSlotTeremszam('');
                        setNewSlotAppointmentType(null);
                      }}
                      className="btn-secondary"
                    >
                      Mégse
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Existing slot selection */}
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
              Szabad időpont kiválasztása
            </label>
            {availableSlotsOnly.length > 0 ? (
              <select
                value={selectedSlot}
                onChange={(e) => setSelectedSlot(e.target.value)}
                className="form-input w-full"
                disabled={isViewOnly}
              >
                <option value="">Válasszon időpontot...</option>
                {availableSlotsOnly.map((slot) => {
                  const displayCim = slot.cim || DEFAULT_CIM;
                  return (
                    <option key={slot.id} value={slot.id}>
                      {formatDateTime(slot.startTime)}
                      {slot.dentistName ? ` - ${slot.dentistName}` : ''}
                      {` - ${displayCim}`}
                      {slot.teremszam ? ` (Terem: ${slot.teremszam})` : ''}
                      {slot.userEmail ? ` - ${slot.userEmail}` : ''}
                    </option>
                  );
                })}
              </select>
            ) : loadError ? (
              <div className="p-4 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 rounded-md">
                <p className="text-sm text-amber-900 dark:text-amber-200 flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 text-amber-700 dark:text-amber-300" />
                  A betöltés most nem sikerült — a fenti hibasávban tudod
                  újrapróbálni.
                </p>
              </div>
            ) : (
              <div className="p-4 bg-gray-50 dark:bg-gray-800/60 border border-gray-200 dark:border-gray-800 rounded-md">
                <p className="text-sm text-gray-600 dark:text-gray-400 flex items-center gap-2">
                  <Calendar className="w-4 h-4 text-gray-400 dark:text-gray-500" />
                  Jelenleg nincs elérhető szabad időpont.
                </p>
              </div>
            )}
          </div>
          {selectedSlot && (
            <div className="space-y-3">
              <div className="p-3 bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800 rounded-md">
                <div className="text-sm text-gray-700 dark:text-gray-300">
                  <span className="font-medium">Kiválasztott időpont:</span>{' '}
                  {formatDateTime(availableSlotsOnly.find(s => s.id === selectedSlot)?.startTime || '')}
                </div>
                {(() => {
                  const selectedSlotData = availableSlotsOnly.find(s => s.id === selectedSlot);
                  return (
                    <>
                      {(() => {
                        const displayCim = selectedSlotData?.cim || DEFAULT_CIM;
                        return (
                          <div className="text-sm text-gray-600 dark:text-gray-400 mt-1">
                            <span className="font-medium">Cím:</span> {displayCim}
                          </div>
                        );
                      })()}
                      <div className="text-sm text-gray-600 dark:text-gray-400 mt-1">
                        <span className="font-medium">Teremszám:</span> {selectedSlotData?.teremszam || 'Nincs megadva'}
                      </div>
                      {selectedSlotData?.userEmail && (
                        <div className="text-sm text-gray-600 dark:text-gray-400 mt-1">
                          <span className="font-medium">Fogpótlástanász:</span> {selectedSlotData.userEmail}
                        </div>
                      )}
                    </>
                  );
                })()}
              </div>
              {/* Cím és teremszám módosítása */}
              <div className="p-3 bg-gray-50 dark:bg-gray-800/60 border border-gray-200 dark:border-gray-800 rounded-md">
                <h5 className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">Cím és teremszám módosítása (opcionális)</h5>
                <div className="space-y-2">
                  {availableCims.length > 1 ? (
                    <div>
                      <label className="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1">
                        Cím
                      </label>
                      <select
                        value={customCim || DEFAULT_CIM}
                        onChange={(e) => setCustomCim(e.target.value)}
                        className="form-input w-full text-sm"
                      >
                        {availableCims.map(cim => (
                          <option key={cim} value={cim}>{cim}</option>
                        ))}
                      </select>
                    </div>
                  ) : (
                    <div className="text-xs text-gray-500 dark:text-gray-400">
                      <span className="font-medium">Cím:</span> {DEFAULT_CIM}
                    </div>
                  )}
                  <div>
                    <label className="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1">
                      Teremszám
                    </label>
                    <input
                      type="text"
                      value={customTeremszam}
                      onChange={(e) => setCustomTeremszam(digitsOnly(e.target.value))}
                      className="form-input w-full text-sm"
                      placeholder={availableSlotsOnly.find(s => s.id === selectedSlot)?.teremszam || 'Pl. 611'}
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1">
                      Időpont típusa
                    </label>
                    <select
                      value={selectedAppointmentType || ''}
                      onChange={(e) => setSelectedAppointmentType(e.target.value as any || null)}
                      disabled={Boolean(fixedAppointmentType)}
                      className="form-input w-full text-sm"
                    >
                      <option value="">Nincs megadva</option>
                      {APPOINTMENT_TYPE_OPTIONS.map((option) => (
                        <option key={option.value} value={option.value}>{option.label}</option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>
            </div>
          )}
          {availableSlotsOnly.length > 0 && (
            <div>
              {(isNewPatient || isPatientDirty) && (
                <p className="text-xs text-gray-600 dark:text-gray-400 mb-2">
                  A foglalás előtt elmentjük a beteg adatait (ugyanaz, mint az alsó „Beteg mentése”), majd
                  megerősítésként lefoglaljuk a választott időpontot.
                </p>
              )}
              <button
                onClick={handleBookAppointment}
                disabled={!selectedSlot || isViewOnly || (!patientId && !onSavePatientBeforeBooking)}
                className="btn-primary w-full flex items-center justify-center gap-2"
              >
                <Clock className="w-4 h-4" />
                Időpont foglalása
              </button>
            </div>
          )}
        </div>
      )}

      {!isViewOnly&&patientId&&<div className="mb-4">
        {showHistorical && <HistoricalAppointmentForm patientId={patientId} episodeId={episodeId} onCancel={() => setShowHistorical(false)}
          onLinked={async () => { setShowHistorical(false); await refreshData(); onBooked?.(); }}
          onSaved={async (id, status) => { setShowHistorical(false); await refreshData(); onBooked?.(status === 'unsuccessful' ? undefined : id); }} />}
      </div>}
      {!bookingOnly && appointmentGroups.map(group=>(
        <section className="mb-4" key={group.id} aria-label={group.title}>
          {group.id==='upcoming'?<h4 className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-3">{group.title} ({group.items.length})</h4>:
            group.items.length>0&&<button type="button" className={`mb-3 flex w-full items-center justify-between rounded-lg border px-3 py-2 text-left text-sm font-medium ${group.id==='undocumented'?'border-amber-200 text-amber-800 dark:text-amber-300':'border-gray-200 dark:border-gray-700'}`} aria-expanded={group.open} aria-controls={`${appointmentListId}-${group.id}`} onClick={()=>setExpandedLists(v=>({...v,[group.id]:!v[group.id]}))}><span>{group.title} ({group.items.length})</span><span aria-hidden="true">{group.open?'−':'+'}</span></button>}
          {group.id==='upcoming'&&!group.items.length&&<p className="text-sm text-gray-500">Nincs következő lefoglalt időpont.</p>}
          {group.open&&<div id={`${appointmentListId}-${group.id}`}>
          <div className="space-y-2">
            {group.items.slice(0,listLimits[group.id]).map((appointment) => {
              const displayCim = appointment.cim || DEFAULT_CIM;
              const st = appointment.appointmentStatus ?? null;
              let cardWrap =
                'flex items-center justify-between p-3 bg-green-50 dark:bg-green-950/40 border border-green-200 dark:border-green-800 rounded-md';
              let metaBorder = 'border-green-200 dark:border-green-800';
              let LeadIcon: typeof CheckCircle2 = CheckCircle2;
              let leadIconClass = 'text-green-600 dark:text-green-300';
              if (st === 'cancelled_by_doctor' || st === 'cancelled_by_patient') {
                cardWrap =
                  'flex items-center justify-between p-3 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800 rounded-md';
                metaBorder = 'border-red-200 dark:border-red-800';
                LeadIcon = XCircle;
                leadIconClass = 'text-red-600 dark:text-red-300';
              } else if (st === 'no_show') {
                cardWrap =
                  'flex items-center justify-between p-3 bg-gray-50 dark:bg-gray-800/60 border border-gray-300 dark:border-gray-700 rounded-md';
                metaBorder = 'border-gray-300 dark:border-gray-700';
                LeadIcon = AlertCircle;
                leadIconClass = 'text-gray-700 dark:text-gray-300';
              } else if (st === 'unsuccessful') {
                cardWrap =
                  'flex items-center justify-between p-3 bg-orange-50 dark:bg-orange-950/40 border border-orange-200 dark:border-orange-800 rounded-md';
                metaBorder = 'border-orange-200 dark:border-orange-800';
                LeadIcon = AlertTriangle;
                leadIconClass = 'text-orange-600 dark:text-orange-300';
              } else if (appointment.approvalStatus === 'pending') {
                // E-mailes ajánlat, a beteg még nem válaszolt — nem végleges foglalás.
                cardWrap =
                  'flex items-center justify-between p-3 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 rounded-md';
                metaBorder = 'border-amber-200 dark:border-amber-800';
                LeadIcon = ClockIcon;
                leadIconClass = 'text-amber-600 dark:text-amber-300';
              } else if (appointment.approvalStatus === 'rejected') {
                cardWrap =
                  'flex items-center justify-between p-3 bg-gray-50 dark:bg-gray-800/60 border border-gray-300 dark:border-gray-700 rounded-md';
                metaBorder = 'border-gray-300 dark:border-gray-700';
                LeadIcon = XCircle;
                leadIconClass = 'text-gray-500 dark:text-gray-400';
              }
              const canMarkUnsuccessful =
                !!appointment.episodeId &&
                st !== 'cancelled_by_doctor' &&
                st !== 'cancelled_by_patient' &&
                st !== 'unsuccessful';
              return (
              <div key={appointment.id} className={`${cardWrap} flex-wrap gap-3`}>
                <div className="flex min-w-0 flex-1 items-start gap-3">
                  <LeadIcon className={`w-5 h-5 ${leadIconClass}`} />
                  <div className="min-w-0 break-words">
                    <div className="text-sm font-medium text-gray-900 dark:text-gray-100">
                      <AppointmentDateTime appointment={appointment} />
                    </div>
                    <div className="text-xs text-gray-500 dark:text-gray-400">
                      {appointment.recordedAt&&<p>Utólag rögzítve: {formatDateTime(appointment.recordedAt)} · {appointment.recordedBy} · {appointment.clinicalSource}</p>}
                      {(appointment.stepLabel || appointment.stepCode || appointment.pool) && (
                        <div className="mb-1 flex flex-wrap items-center gap-1.5">
                          {(appointment.stepLabel || appointment.stepCode) && (
                            <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-indigo-100 dark:bg-indigo-950/50 text-indigo-800 dark:text-indigo-300 text-xs font-medium">
                              {appointment.stepLabel || appointment.stepCode}
                            </span>
                          )}
                          {appointment.pool && (
                            <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-300 text-xs">
                              {appointment.pool === 'consult' ? 'Konzultáció' : appointment.pool === 'work' ? 'Munka' : appointment.pool === 'control' ? 'Kontroll' : appointment.pool}
                            </span>
                          )}
                          {appointment.episodeId && (
                            <span className="text-gray-400 dark:text-gray-500 text-xs" title={appointment.episodeId}>
                              Epizód #{appointment.episodeId.slice(0, 8)}
                            </span>
                          )}
                        </div>
                      )}
                      <div>Cím: {displayCim}</div>
                      {appointment.teremszam && (
                        <div>Teremszám: {appointment.teremszam}</div>
                      )}
                      <div>Fogpótlástanász: {appointment.dentistEmail || 'Nincs megadva'}</div>
                      {appointment.appointmentType && (
                        <div className="mt-1">
                          <span className="text-xs font-medium text-gray-600 dark:text-gray-400">Típus: </span>
                          <span className="text-xs text-gray-700 dark:text-gray-300">{getAppointmentTypeLabel(appointment.appointmentType)}</span>
                        </div>
                      )}
                      <div className={`mt-2 pt-2 border-t ${metaBorder} space-y-1`}>
                        {appointment.createdAt && (
                          <div>
                            <span className="text-xs font-medium text-gray-600 dark:text-gray-400">Létrehozva: </span>
                            <span className="text-xs text-gray-700 dark:text-gray-300">
                              {formatDateTime(appointment.createdAt)}
                            </span>
                          </div>
                        )}
                        {appointment.approvedAt && (
                          <div>
                            <span className="text-xs font-medium text-gray-600 dark:text-gray-400">Elfogadva: </span>
                            <span className="text-xs text-gray-700 dark:text-gray-300">
                              {formatDateTime(appointment.approvedAt)}
                            </span>
                          </div>
                        )}
                        {appointment.createdBy && (
                          <div>
                            <span className="text-xs font-medium text-gray-600 dark:text-gray-400">Foglalta: </span>
                            <span className="text-xs text-gray-700 dark:text-gray-300">
                              {appointment.createdBy}
                            </span>
                          </div>
                        )}
                        {(appointment.timeSlotSource || appointment.createdVia) && (
                          <div>
                            <span className="text-xs font-medium text-gray-600 dark:text-gray-400">Forrás: </span>
                            <span className="text-xs text-gray-700 dark:text-gray-300">
                              {appointment.createdVia === 'worklist'
                                ? 'Munkalista'
                                : appointment.createdVia === 'patient_form'
                                  ? 'Beteg űrlap'
                                  : appointment.createdVia === 'admin_override'
                                    ? 'Admin felülírás'
                                    : appointment.createdVia === 'surgeon_override'
                                      ? 'Orvosi felülírás'
                                      : appointment.timeSlotSource === 'google_calendar'
                                        ? 'Google Naptár szinkron'
                                        : appointment.timeSlotSource === 'manual'
                                          ? 'Manuális'
                                          : 'Manuális'}{appointment.timeSlotSource === 'google_calendar' && appointment.createdVia && appointment.createdVia !== 'google_import' ? ' (.ics)' : ''}
                            </span>
                          </div>
                        )}
                      </div>
                      {appointment.approvalStatus === 'pending' && !st && (
                        <div className="flex items-center gap-1 mt-1 text-amber-700 dark:text-amber-300">
                          <ClockIcon className="w-3 h-3" />
                          <span>Jóváhagyásra vár — a beteg e-mailben kapta az ajánlatot</span>
                        </div>
                      )}
                      {appointment.approvalStatus === 'rejected' && !st && (
                        <div className="flex items-center gap-1 mt-1 text-gray-600 dark:text-gray-400">
                          <XCircle className="w-3 h-3" />
                          <span>A beteg elvetette az e-mailes ajánlatot</span>
                        </div>
                      )}
                      {(() => {
                        if (appointment.isLate && !appointment.appointmentStatus) {
                          return (
                            <div className="flex items-center gap-1 mt-1 text-orange-600 dark:text-orange-300">
                              <ClockIcon className="w-3 h-3" />
                              <span>Késett a beteg</span>
                            </div>
                          );
                        }
                        if (appointment.appointmentStatus === 'cancelled_by_doctor') {
                          return (
                            <div className="flex items-center gap-1 mt-1 text-red-600 dark:text-red-300">
                              <XCircle className="w-3 h-3" />
                              <span>Lemondta az orvos</span>
                            </div>
                          );
                        }
                        if (appointment.appointmentStatus === 'cancelled_by_patient') {
                          return (
                            <div className="flex items-center gap-1 mt-1 text-red-600 dark:text-red-300">
                              <XCircle className="w-3 h-3" />
                              <span>Lemondta a beteg</span>
                            </div>
                          );
                        }
                        if (appointment.appointmentStatus === 'completed') {
                          return (
                            <div className="mt-1">
                              <div className="flex items-center gap-1 text-green-600 dark:text-green-300">
                                <CheckCircle2 className="w-3 h-3" />
                                <span>Sikeresen teljesült</span>
                              </div>
                              {appointment.completionNotes && (
                                <div className="text-xs text-gray-600 dark:text-gray-400 mt-0.5 whitespace-pre-wrap break-words">
                                  {appointment.completionNotes}
                                </div>
                              )}
                            </div>
                          );
                        }
                        if (appointment.appointmentStatus === 'no_show') {
                          return (
                            <div className="flex items-center gap-1 mt-1 text-red-600 dark:text-red-300">
                              <AlertCircle className="w-3 h-3" />
                              <span>Nem jelent meg</span>
                            </div>
                          );
                        }
                        if (appointment.appointmentStatus === 'unsuccessful') {
                          return (
                            <div className="mt-1">
                              <div className="flex items-center gap-1 text-orange-700 dark:text-orange-300">
                                <AlertTriangle className="w-3 h-3" />
                                <span>Sikertelen próba — ismétlés szükséges</span>
                              </div>
                              {appointment.attemptFailedReason && (
                                <div className="text-xs text-orange-900 dark:text-orange-200 mt-0.5 whitespace-pre-wrap break-words">
                                  {appointment.attemptFailedReason}
                                </div>
                              )}
                            </div>
                          );
                        }
                        return null;
                      })()}
                      {appointment.appointmentStatus && appointment.appointmentStatus !== 'completed' && appointment.completionNotes && (
                        <p className="mt-1 whitespace-pre-wrap break-words text-xs">{appointment.completionNotes}</p>
                      )}
                    </div>
                  </div>
                </div>
                <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto sm:justify-end">
                  {canDownloadCalendar(appointment) && (<button
                    onClick={() => handleDownloadCalendar(appointment.id)}
                    className="text-sm text-blue-600 dark:text-blue-300 hover:text-blue-800 flex items-center gap-1"
                    title="Naptár fájl letöltése"
                  >
                    <Download className="w-4 h-4" />
                    .ics
                  </button>)}
                  {!isViewOnly && (userRole === 'beutalo_orvos' || userRole === 'admin' || userRole === 'fogpótlástanász') && (
                    <>
                      {canMoveAppointment(appointment) && (<button
                        onClick={() => handleModifyAppointment(appointment)}
                        className="text-sm text-blue-600 dark:text-blue-300 hover:text-blue-800 flex items-center gap-1"
                        title="Időpont módosítása"
                      >
                        <Edit2 className="w-4 h-4" />
                        Módosítás
                      </button>)}
                      {appointment.episodeId && (
                        <button
                          onClick={() => handleOpenReassign(appointment)}
                          disabled={reassignLoading === appointment.id}
                          className="text-sm text-purple-700 dark:text-purple-300 hover:text-purple-900 flex items-center gap-1 disabled:opacity-50"
                          title="A foglalás fázis-hovatartozásának módosítása (snapshot átkötése másik munkafázisra)"
                        >
                          <Shuffle className="w-4 h-4" />
                          {reassignLoading === appointment.id
                            ? 'Betöltés…'
                            : 'Másik fázisra'}
                        </button>
                      )}
                      {canMarkUnsuccessful && (
                        <button
                          type="button"
                          onClick={() => setUnsuccessfulModalAppointment(appointment)}
                          className="text-sm text-orange-700 dark:text-orange-300 hover:text-orange-900 flex items-center gap-1"
                          title="A próba sikertelen volt — új próba szükséges (indok kötelező)"
                        >
                          <AlertTriangle className="w-4 h-4" />
                          Sikertelen próba
                        </button>
                      )}
                      {appointment.episodeId &&
                        appointment.appointmentStatus === 'unsuccessful' && (
                          <button
                            type="button"
                            onClick={() => setRevertModalAppointment(appointment)}
                            className="text-sm text-gray-700 dark:text-gray-300 hover:text-gray-900 dark:hover:text-gray-100 flex items-center gap-1"
                            title="Sikertelen-jelölés visszavonása (tévedés esetén)"
                          >
                            <Undo2 className="w-4 h-4" />
                            Sikertelen vissza
                          </button>
                        )}
                      <button
                        onClick={() => handleEditStatus(appointment)}
                        className="text-sm text-purple-600 dark:text-purple-300 hover:text-purple-800 flex items-center gap-1"
                        title="Státusz szerkesztése"
                      >
                        <Edit2 className="w-4 h-4" />
                        Státusz
                      </button>
                      {(st === 'completed' || st === 'unsuccessful') && <Link
                        href={`/patients/${appointment.patientId}/stages?view=aftercare&appointmentId=${appointment.id}#gondozas`}
                        className="px-2 py-1 text-xs text-teal-800 hover:bg-teal-100 rounded dark:text-teal-200 dark:hover:bg-teal-950">
                        Vizitdokumentáció
                      </Link>}
                      {canCancelAppointment(appointment) && (<button
                        onClick={() => handleCancelAppointment(appointment)}
                        className="text-sm text-red-600 dark:text-red-300 hover:text-red-800 flex items-center gap-1"
                        title="Időpont lemondása (opcionálisan új ajánlattal)"
                      >
                        <X className="w-4 h-4" />
                        Lemondás
                      </button>)}
                    </>
                  )}
                </div>
              </div>
            );
            })}
          </div>
          {group.items.length>listLimits[group.id]&&<button type="button" className="mt-3 text-sm text-medical-primary underline" onClick={()=>setListLimits(v=>({...v,[group.id]:v[group.id]+10}))}>További időpontok ({group.items.length-listLimits[group.id]})</button>}
          </div>}
        </section>
      ))}


    </div>
  );
}
