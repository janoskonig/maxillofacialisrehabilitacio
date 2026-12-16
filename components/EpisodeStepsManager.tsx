'use client';

/**
 * Kezelési terv kártya — vizit-alapú „puzzle" tábla (v2, 2026-09).
 *
 * Bal hasáb: generikus kezelés-paletta (csonkpreparálás, precíziós-szituációs
 * lenyomatvétel, átadás, …) + keresés a teljes katalógusban, egyedi fázis,
 * fogkezelési igények, „Feltöltés sablonból" (másodlagos). Jobb hasáb: az
 * alkalmak („vizitek") sorai, bennük a kezelés-kockák; két alkalom között a
 * vizitköz (alap: 1 hét) egy kattintással állítható. A munkafázisnak NINCS
 * saját várakozási ideje.
 *
 * Minden mutáció optimista (usePlanBoard): a felület azonnal frissül, a kérés
 * a háttérben megy, hiba esetén visszaáll. Egy alkalom = egy időpont: a
 * foglalás alkalom-szinten indul; több nyitott fázisnál a szerver előbb egy
 * blokkba vonja őket (prepare-booking), és a meglévő foglalási motor
 * (useWorkPhaseBooking) modáljai nyílnak.
 */
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useToast } from '@/contexts/ToastContext';
import {
  Loader2, ChevronDown, ChevronUp, ChevronRight, Plus, AlertTriangle, CalendarDays, Layers, CalendarCheck2, Link2,
} from 'lucide-react';
import {
  DndContext, closestCenter, pointerWithin, rectIntersection,
  KeyboardSensor, PointerSensor, useSensor, useSensors, useDroppable,
  type CollisionDetection, type DragEndEvent, type DragStartEvent, type Modifier,
} from '@dnd-kit/core';
import { SortableContext, verticalListSortingStrategy, sortableKeyboardCoordinates, arrayMove } from '@dnd-kit/sortable';
import type { WorklistItemBackend } from '@/lib/worklist-types';
import { useWorkPhaseBooking } from '@/hooks/useWorkPhaseBooking';
import { PLAN_TREATMENT_LABELS } from '@/lib/episode-treatment-plan';
import { PlanValidationPanel } from './PlanValidationPanel';
import { WorkPhaseBookingModals } from './WorkPhaseBookingModals';
import { PlanStartDateControl } from './PlanStartDateControl';
import { PlanHistoryLog } from './PlanHistoryLog';
import { WorkPhaseTaskDelegateBlock } from './WorkPhaseTaskDelegateBlock';
import { EpisodeProviderControl } from './EpisodeProviderControl';
import {
  effectiveStatus,
  formatShortDate,
  formatShortDateTime,
  formatWaitDays,
  isTempId,
  summarizeVisitStatusV2,
  visitDateInfoV2,
  visitDisplayLabel,
  visitGapDays,
  visitHasOpenAppointment,
  visitTotalMinutes,
  visitTimeConflict,
  type EpisodeStep,
  type EpisodeVisit,
  type VisitGroup,
  type VisitTarget,
} from './visit-plan/visit-plan-types';
import { Popover as VisitPopover, MenuItem as VisitMenuItem, MenuHeading as VisitMenuHeading } from './visit-plan/Popover';
import { usePlanBoard, type StepProjectionSummary } from './visit-plan/usePlanBoard';
import { PhasePalette } from './visit-plan/PhasePalette';
import { VisitRow } from './visit-plan/VisitRow';
import { VisitGap } from './visit-plan/VisitGap';
import { PhasePill } from './visit-plan/PhasePill';
import { VisitBookingButton } from './visit-plan/VisitBookingButton';
import { Scope, type DentalStatus } from './visit-plan/planner/Scope';
import { VisitPlanner } from './visit-plan/planner/VisitPlanner';
import { fetchPlannerSlots, fetchMorePlannerSlots, plannerGroups, toPlannerVisit } from './visit-plan/planner/live';
import { previousBookingEnd } from './visit-plan/planner/model';

import { PlanVisitOverview } from './visit-plan/PlanVisitOverview';

const restrictToVerticalAxis: Modifier = (args) => ({
  ...args.transform,
  x: 0,
});

interface EpisodePathwayInfo {
  id: string;
  carePathwayId: string;
  pathwayName: string;
  jaw?: 'felso' | 'also' | null;
}

const JAW_SHORT: Record<string, string> = {
  felso: 'felső',
  also: 'alsó',
};

function estimatedCompletionText(s: StepProjectionSummary): string | null {
  const e = s.estimatedCompletionEarliest;
  const l = s.estimatedCompletionLatest;
  if (e && l) return `${formatShortDate(e)} – ${formatShortDate(l)}`;
  if (l) return `legkésőbb ${formatShortDate(l)}`;
  if (e) return `legkorábban ${formatShortDate(e)}`;
  return null;
}

export interface EpisodeStepsManagerProps {
  episodeId: string;
  /** Optional — enables booking from the visit rows (worklist engine needs the patient). */
  patientId?: string;
  patientName?: string;
  dentalStatus?: DentalStatus;
  caseTitle?: string | null;
  workPhaseId?: string;
  requestedStep?: { code: string; pool?: string };
  planner?: boolean;
  carePathwayId: string | null;
  carePathwayName?: string | null;
  episodePathways?: EpisodePathwayInfo[];
  onStepChanged?: () => void;
  /**
   * Az epizód felelős orvosa — a kártya fejlécében feltűnő chipként, a sablontól
   * függetlenül (EpisodeProviderControl). `showProvider` nélkül nem jelenik meg.
   */
  assignedProviderId?: string | null;
  assignedProviderName?: string | null;
  showProvider?: boolean;
  /** admin / fogpótlástanász válthatja a felelős orvost. */
  canEditProvider?: boolean;
  /** admin / fogpótlástanász szerkesztheti a palettát („sablonok"): felvétel / levétel / mentés. */
  canEditPalette?: boolean;
  /** Felelős orvos váltása után (karton + foglalási motor frissítése). */
  onProviderChanged?: () => void;
  /** Kezelési terv sablon szerkesztő (EpisodePathwayEditor) — a kártya
      „Sablon módosítása" gombja mögött nyílik. Csak jogosultnak adandó át. */
  settingsPanel?: React.ReactNode;
  /** Külső frissítő kulcs (pl. beállítás-mentés után) — változásra teljes újratöltés. */
  refreshTrigger?: number;
  /** Everyday overview, with the detailed plan board available on demand. */
  appointmentId?: string;
  clinicalTreatments?: Array<{toothNumber:number;treatmentCode:string}>;
  presentation?: 'editor' | 'workspace';
  onManageAppointments?: (appointmentId?: string) => void;
}

// ─── „Új alkalom" zóna: droppable + kattintható (nem-drag alternatíva) ───────

function NewVisitZone({ onCreate, disabled }: { onCreate: () => void; disabled: boolean }) {
  const { setNodeRef, isOver } = useDroppable({ id: 'new-visit-zone' });
  return (
    <div
      ref={setNodeRef}
      data-testid="new-visit-zone"
      className={`rounded-xl border-2 border-dashed px-3 py-2 flex items-center gap-2 flex-wrap transition-colors ${
        isOver ? 'border-medical-primary bg-medical-primary/5' : 'border-gray-300 dark:border-gray-700'
      }`}
    >
      <button
        type="button"
        onClick={onCreate}
        disabled={disabled}
        className="inline-flex items-center gap-1.5 px-2.5 py-1 text-sm font-medium text-medical-primary rounded-md hover:bg-medical-primary/10 transition-colors disabled:opacity-50"
      >
        <Plus className="w-4 h-4" />
        Új alkalom
      </button>
      <span className="text-xs text-gray-400 dark:text-gray-500">
        Kezelést ide ejtve új alkalom nyílik.
      </span>
    </div>
  );
}

// ─── Main component ──────────────────────────────────────────────────────────

export function EpisodeStepsManager({
  episodeId,
  patientId,
  carePathwayId,
  carePathwayName,
  episodePathways = [],
  onStepChanged,
  assignedProviderId = null,
  assignedProviderName = null,
  showProvider = false,
  canEditProvider = false,
  canEditPalette = false,
  onProviderChanged,
  settingsPanel,
  refreshTrigger,
  presentation = 'editor',
  appointmentId, clinicalTreatments = [],
  patientName, dentalStatus, caseTitle, workPhaseId, requestedStep, planner = false,
  onManageAppointments,
}: EpisodeStepsManagerProps) {
  const { showToast, confirm } = useToast();
  const [expanded, setExpanded] = useState(true);
  const [editingPlan, setEditingPlan] = useState(false);
  const [stepTarget, setStepTarget] = useState(requestedStep);
  const [requestedPhase, setRequestedPhase] = useState(workPhaseId);
  const [returnVisitId, setReturnVisitId] = useState<string>();
  const [compactList, setCompactList] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [activeDragType, setActiveDragType] = useState<'visit' | 'item' | null>(null);
  const [delegatePhaseId, setDelegatePhaseId] = useState<string | null>(null);
  const [busyVisitId, setBusyVisitId] = useState<string | null>(null);
  useEffect(() => { setMounted(true); }, []);

  // A tábla és a foglalási motor kölcsönösen frissítik egymást — ref-en át,
  // hogy ne legyen körkörös hook-függőség.
  const bookingRefreshRef = useRef<() => Promise<void>>(async () => {});
  const onPlanChanged = useCallback(() => {
    void bookingRefreshRef.current();
  }, []);

  const board = usePlanBoard({
    episodeId,
    showToast,
    confirm,
    onStatusChanged: onStepChanged,
    onPlanChanged,
    refreshTrigger,
  });

  const query = useSearchParams();
  const rebooking = !appointmentId && query?.get('episodeId') === episodeId;
  const phaseId = rebooking && query?.get('rebookPhase');
  const stepCode = rebooking && query?.get('rebookStep');
  // A legacy code can occur several times. Never guess which phase to book,
  // and never fall back to another phase when an explicit ID is stale.
  let rebookVisitId: string | null | undefined;
  if (phaseId || stepCode) {
    const matches = board.steps.filter(s => s.episodeId === episodeId &&
      (phaseId ? s.id === phaseId : s.stepCode === stepCode));
    const match = matches.length === 1 ? matches[0] : null;
    rebookVisitId = match?.status === 'pending' && !match.appointmentId
      ? board.groups.find(g => g.primaries.some(p => p.id === match.id))?.visit.id ?? null
      : null;
  }

  const focusedAppointment = useRef<string>();
  const {loading: visitsLoading, groups: visitGroups, setActiveVisitId: selectVisit} = board;
  useEffect(()=>{
    if(!appointmentId || focusedAppointment.current===appointmentId || visitsLoading)return;
    const target=visitGroups.find(g=>g.visit.appointmentId===appointmentId);
    if(!target)return;
    focusedAppointment.current=appointmentId;
    if(!target.visit.appointmentStatus)selectVisit(target.visit.id);
    // A direct link to the plan keeps the appointment selected without scrolling
    // past the editor once the asynchronous visit list arrives.
    if(!window.location.hash)requestAnimationFrame(()=>{
      if(!window.location.hash)document.getElementById('appointment-'+appointmentId)?.scrollIntoView?.({block:'center'});
    });
  },[appointmentId,visitsLoading,visitGroups,selectVisit]);

  const handleBookingChanged = useCallback(() => {
    void board.reload();
    void board.loadProjections();
    onStepChanged?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [board.reload, board.loadProjections, onStepChanged]);

  const booking = useWorkPhaseBooking({
    patientId: patientId ?? null,
    episodeId,
    onChanged: handleBookingChanged,
  });
  bookingRefreshRef.current = booking.refresh;

  // refreshTrigger-bump (pl. kezelési út mentése) → worklist újratöltés is.
  // Az első futást kihagyjuk: mountkor a hook maga fetch-el.
  const skipFirstBookingRefresh = useRef(true);
  useEffect(() => {
    if (skipFirstBookingRefresh.current) {
      skipFirstBookingRefresh.current = false;
      return;
    }
    void booking.refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshTrigger]);

  // ─── Címkék, származtatott adatok ────────────────────────────────────────

  const getStepLabel = useCallback(
    (step: EpisodeStep): string => {
      if (step.customLabel) return step.customLabel;
      if (step.treatmentLabel && step.toothNumber) return `${step.treatmentLabel} – ${step.toothNumber}`;
      if (step.treatmentLabel) return step.treatmentLabel;
      return board.catalogLabelByCode.get(step.stepCode) ?? step.stepCode.replace(/_/g, ' ');
    },
    [board.catalogLabelByCode]
  );

  const visitTitle = useCallback(
    (visit: EpisodeVisit, index: number): string => {
      const group = board.groups.find((g) => g.visit.id === visit.id);
      return `${index + 1}. alkalom — ${visitDisplayLabel(visit, group?.phases ?? [], getStepLabel)}`;
    },
    [board.groups, getStepLabel]
  );

  const primaries = useMemo(() => board.steps.filter((s) => !s.mergedIntoStepId), [board.steps]);
  const nextPendingStepId = useMemo(() => {
    for (const g of board.groups) {
      const hit = g.primaries.find((p) => p.status === 'pending' || p.status === 'scheduled');
      if (hit) return hit.id;
    }
    return board.unassigned.find((p) => p.status === 'pending' || p.status === 'scheduled')?.id ?? null;
  }, [board.groups, board.unassigned]);

  const nonSkippedCount = primaries.filter((s) => s.status !== 'skipped').length;
  const completedCount = primaries.filter((s) => s.status === 'completed').length;
  const progressPct = nonSkippedCount > 0 ? (completedCount / nonSkippedCount) * 100 : 0;
  const completionText = board.projectionSummary ? estimatedCompletionText(board.projectionSummary) : null;
  const pendingPrimaryCount = primaries.filter((s) => s.status === 'pending').length;

  const hasPathways = Boolean(carePathwayId) || episodePathways.length > 0;
  const pathwayDisplayName = useMemo(() => {
    if (episodePathways.length > 0) {
      return episodePathways
        .map((p) => p.pathwayName + (p.jaw ? ` (${JAW_SHORT[p.jaw] ?? p.jaw})` : ''))
        .join(', ');
    }
    return carePathwayName ?? null;
  }, [episodePathways, carePathwayName]);

  // Re-validate the plan whenever a step's identity, status, pool, duration or
  // visit changes.
  const planSignature = useMemo(
    () => board.steps.map((s) => `${s.id}:${s.status}:${s.pool}:${s.durationMinutes}:${s.visitId ?? ''}`).join('|'),
    [board.steps]
  );

  const activeIndex = board.visits.findIndex((v) => v.id === board.activeVisitId);
  const paletteTargetHint = activeIndex >= 0 ? `→ ${activeIndex + 1}. alkalom` : '→ új alkalom';

  // ─── Puzzle v2: a váz — alkalom nélküli időpontok hozzárendelése ─────────
  /** Melyik alkalomhoz nyílik az időpont-választó (null = zárva). */
  const [attachForVisitId, setAttachForVisitId] = useState<string | null>(null);
  const unattached = board.unattachedAppointments;
  const visitOptionsForAppointment = useMemo(
    () => board.groups.filter((g) => !visitHasOpenAppointment(g.visit) && !isTempId(g.visit.id)),
    [board.groups]
  );

  // ─── Vizit-szintű foglalás ──────────────────────────────────────────────

  const [pendingBookingAction, setPendingBookingAction] = useState<{
    primaryId: string;
    action: (item: WorklistItemBackend) => void;
  } | null>(null);

  useEffect(() => {
    if (!pendingBookingAction) return;
    const item = booking.itemByWorkPhaseId.get(pendingBookingAction.primaryId);
    if (item) {
      const a = pendingBookingAction;
      setPendingBookingAction(null);
      setBusyVisitId(null);
      a.action(item);
      return;
    }
    const t = setTimeout(() => {
      setPendingBookingAction(null);
      setBusyVisitId(null);
      showToast('A foglalási sor még nem frissült — próbálja újra a foglalást', 'error');
    }, 8000);
    return () => clearTimeout(t);
  }, [booking.itemByWorkPhaseId, pendingBookingAction, showToast]);

  const openPrimariesOf = (group: VisitGroup) =>
    group.primaries.filter((p) => p.status === 'pending' || p.status === 'scheduled');

  const runVisitBookingAction = async (
    group: VisitGroup,
    action: (item: WorklistItemBackend) => void
  ) => {
    const open = openPrimariesOf(group);
    if (open.length === 0) return;
    const anchor = open.find((p) => p.status === 'scheduled') ?? open[0];
    if (open.length === 1) {
      const item = booking.itemByWorkPhaseId.get(anchor.id);
      if (item) action(item);
      return;
    }
    // Több nyitott fázis → előbb egy blokk (a szerver összevonja), aztán a
    // friss worklist-sorral nyílik a modál.
    setBusyVisitId(group.visit.id);
    const primaryId = await board.prepareVisitBooking(group.visit.id);
    if (!primaryId) {
      setBusyVisitId(null);
      return;
    }
    await booking.refresh();
    setPendingBookingAction({ primaryId, action });
  };

  const renderVisitBooking = (group: VisitGroup, compact = false, secondary = false) => {
    if (!booking.enabled) return null;
    const open = openPrimariesOf(group);
    if (open.length === 0) return null;
    // Foglalt alkalom: a váz chipje a fejlécben (VisitRow), a foglalási
    // menü a primary worklist-sorából jön (áthelyezés / sikertelen / kész).
    // Ha az időpont az alkalomé, de a primary linkje még nem ért ide
    // (optimista állapot), a chip elég.
    if (visitHasOpenAppointment(group.visit) && !open.some((p) => p.appointmentId === group.visit.appointmentId)) {
      return null;
    }
    const anchor = open.find((p) => p.status === 'scheduled') ?? open[0];
    if (isTempId(anchor.id)) return null;
    const item = booking.itemByWorkPhaseId.get(anchor.id);
    if (!item) return null;
    return (
      <VisitBookingButton
        state={booking.rowStateFor(item)}
        bookedStartIso={item.bookedAppointmentStartTime ?? null}
        compact={compact}
        secondary={secondary}
        needsMerge={open.length > 1}
        busy={busyVisitId === group.visit.id}
        onBook={() => void runVisitBookingAction(group, (it) => booking.openSlotPicker(it))}
        onLink={() => void runVisitBookingAction(group, (it) => booking.openLinkAppointment(it))}
        onMarkDoneRetro={() => void runVisitBookingAction(group, (it) => booking.openMarkCompleteRetro(it))}
        onMarkUnsuccessful={() => booking.openMarkUnsuccessful(item)}
      />
    );
  };

  /** Lánc-foglalás: előbb minden több-fázisú alkalom egy blokkba, aztán a köteg. */
  const handleConvertAll = async () => {
    if (!await confirm(planner
      ? 'A rendszer a szabad helyek alapján több időpontot foglalhat. A naptárban kijelölt egyedi időpontot ilyenkor figyelmen kívül hagyja. Ha nincs elég hely, a sorozat egy része készül el.'
      : 'Lefoglalod a hátralévő alkalmak időpontjait?',{title:'Több alkalom foglalása',confirmText:'Foglalás',cancelText:'Mégse'})) return;
    const multi = board.groups.filter((g) => openPrimariesOf(g).length > 1);
    for (const g of multi) {
      const id = await board.prepareVisitBooking(g.visit.id);
      if (!id) return;
    }
    if (multi.length > 0) await booking.refresh();
    await booking.convertAll();
  };

  const showConvertAll =
    booking.enabled && booking.hasReady && pendingPrimaryCount >= 2 && !booking.chainBookingRequired;

  // ─── DnD ─────────────────────────────────────────────────────────────────

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  const collisionDetection: CollisionDetection = useCallback((args) => {
    const activeId = String(args.active.id);
    if (activeId.startsWith('visit:')) {
      const containers = args.droppableContainers.filter((c) => String(c.id).startsWith('visit:'));
      return closestCenter({ ...args, droppableContainers: containers });
    }
    // Kocka / paletta-elem húzásánál csak az alkalom-törzsek és az új-alkalom zóna a cél.
    const containers = args.droppableContainers.filter((c) => {
      const id = String(c.id);
      return id.startsWith('visitdrop:') || id === 'new-visit-zone';
    });
    const within = pointerWithin({ ...args, droppableContainers: containers });
    if (within.length > 0) return within;
    return rectIntersection({ ...args, droppableContainers: containers });
  }, []);

  const handleDragStart = (event: DragStartEvent) => {
    setActiveDragType(String(event.active.id).startsWith('visit:') ? 'visit' : 'item');
  };

  const handleDragEnd = (event: DragEndEvent) => {
    setActiveDragType(null);
    const { active, over } = event;
    if (!over) return;
    const activeId = String(active.id);
    const overId = String(over.id);

    if (activeId.startsWith('visit:')) {
      if (!overId.startsWith('visit:') || activeId === overId) return;
      const ids = board.visits.map((v) => v.id);
      const from = ids.indexOf(activeId.slice('visit:'.length));
      const to = ids.indexOf(overId.slice('visit:'.length));
      if (from < 0 || to < 0 || from === to) return;
      void board.reorderVisits(arrayMove(ids, from, to));
      return;
    }

    const target: VisitTarget | null =
      overId === 'new-visit-zone'
        ? 'new'
        : overId.startsWith('visitdrop:')
          ? overId.slice('visitdrop:'.length)
          : null;
    if (!target) return;

    if (activeId.startsWith('phase:')) {
      const stepId = activeId.slice('phase:'.length);
      const step = board.stepsById.get(stepId);
      if (!step) return;
      if (target !== 'new' && target === step.visitId) return;
      void board.moveStep(stepId, target);
      return;
    }
    if (activeId.startsWith('palette:')) {
      const code = activeId.slice('palette:'.length);
      const item = board.catalog.find((c) => c.stepCode === code);
      if (item) void board.addFromCatalog(item, target);
      return;
    }
    if (activeId.startsWith('tooth:')) {
      const id = activeId.slice('tooth:'.length);
      const tt = board.availableToothTreatments.find((t) => t.id === id);
      if (tt) void board.addToothTreatment(tt, target);
    }
  };

  const visitSortableIds = useMemo(() => board.visits.map((v) => `visit:${v.id}`), [board.visits]);

  // ─── Render helpers ──────────────────────────────────────────────────────

  const renderPill = (step: EpisodeStep) => {
    const primary = step.mergedIntoStepId ? board.stepsById.get(step.mergedIntoStepId) ?? null : null;
    return (
      <PhasePill
        key={step.id}
        step={step}
        label={getStepLabel(step)}
        displayStatus={effectiveStatus(step, board.stepsById)}
        isChild={!!step.mergedIntoStepId}
        primaryLabel={primary ? getStepLabel(primary) : null}
        isNext={step.id === nextPendingStepId}
        pending={board.pendingIds.has(step.id) || isTempId(step.id)}
        visits={board.visits}
        visitTitle={visitTitle}
        actions={{
          onMove: (target) => void board.moveStep(step.id, target),
          onDelete: () => void board.deleteStep(step.id),
          onSkip: (reason) => void board.skipStep(step.id, reason),
          onUnskip: () => void board.unskipStep(step.id),
          onReopen: (reason) => void board.reopenStep(step.id, reason),
          onScope: (patch) => void board.updateScope(step.id, patch),
          onDelegate: () => setDelegatePhaseId(step.id),
        }}
      />
    );
  };

  const renderDelegateFooter = (group: VisitGroup) => {
    if (!delegatePhaseId) return undefined;
    const step = group.phases.find((p) => p.id === delegatePhaseId);
    if (!step) return undefined;
    return (
      <WorkPhaseTaskDelegateBlock
        episodeId={episodeId}
        workPhaseId={step.id}
        phaseLabel={getStepLabel(step)}
        onClose={() => setDelegatePhaseId(null)}
      />
    );
  };

  const hasAnyPlanContent = board.visits.length > 0 || board.steps.length > 0;

  const bookingNotices = (
    booking.enabled && (
      <div className="mb-3 empty:mb-0 empty:hidden space-y-2">
        {booking.error && (
          <div className="flex items-center gap-2 rounded-lg border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-950/40 px-3 py-2 text-sm text-red-700 dark:text-red-300">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>Foglalási műveletek betöltése sikertelen.</span>
            <button type="button" onClick={() => void booking.refresh()} className="underline font-medium">
              Újra
            </button>
          </div>
        )}
        {booking.chainBookingRequired && (
          <div className="flex items-center gap-3 flex-wrap rounded-lg border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/40 px-3 py-2 text-sm text-blue-900 dark:text-blue-200">
            <span>
              <strong>Több alkalom is foglalható egyszerre</strong> — a láncolást a rendszer számolja.
            </span>
            <button
              type="button"
              onClick={() => void handleConvertAll()}
              disabled={booking.convertAllBusy}
              className="ml-auto inline-flex items-center gap-1.5 px-3 py-1 bg-medical-primary text-white rounded-md text-xs font-semibold hover:bg-medical-primary-dark disabled:opacity-50"
            >
              {booking.convertAllBusy && <Loader2 className="w-3 h-3 animate-spin" />}
              {booking.convertAllBusy ? 'Lefoglalás…' : 'Összes időpont lefoglalása'}
            </button>
          </div>
        )}
        {booking.convertAllMessage && (
          <div
            className={`text-sm px-3 py-2 rounded ${
              booking.convertAllMessage.type === 'success'
                ? 'bg-green-50 dark:bg-green-950/40 text-green-800 dark:text-green-300'
                : 'bg-red-50 dark:bg-red-950/40 text-red-800 dark:text-red-300'
            }`}
          >
            {booking.convertAllMessage.text}
            <button type="button" onClick={booking.dismissConvertAllMessage} className="ml-2 underline">
              Elrejt
            </button>
          </div>
        )}
        {booking.blockedItem?.blockedReason && booking.blockedItem.blockedCode !== 'NO_CARE_PATHWAY' && (
          <div className="flex items-center gap-2 rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 px-3 py-2 text-sm text-amber-700 dark:text-amber-300">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>Foglalás blokkolva: {booking.blockedItem.blockedReason}</span>
          </div>
        )}
      </div>
    )
  );

  const focusPalette=()=>{
    if(window.innerWidth<768)requestAnimationFrame(()=>{
      document.getElementById('palette-'+episodeId)?.scrollIntoView?.({block:'start'});
    });
  };
  const createVisit=()=>void board.createEmptyVisit().then(id=>{if(id)focusPalette();});
  const activateVisit=(id:string)=>{
    const target=board.groups.find(g=>g.visit.id===id);
    if(!target||target.visit.appointmentStatus||summarizeVisitStatusV2(target.visit,target.primaries).key==='teljesult')return;
    board.setActiveVisitId(id);
    focusPalette();
  };
  const startEditing=(visitId?:string)=>{
    setStepTarget(undefined);
    setRequestedPhase(undefined);
    if(visitId)activateVisit(visitId);
    setEditingPlan(true);
    setExpanded(true);
  };
  const copied = new Set(board.steps.filter(s=>s.status!=='skipped').map(getStepLabel));
  const planned = clinicalTreatments.flatMap(t=>{
    const name=PLAN_TREATMENT_LABELS[t.treatmentCode];
    const label=name+' – '+t.toothNumber;
    if(!name||copied.has(label)||board.availableToothTreatments.some(x=>x.treatmentCode===t.treatmentCode&&String(x.toothNumber)===String(t.toothNumber)))return [];
    copied.add(label);
    return [{label,t}];
  });
  const { itemByWorkPhaseId, rowStateFor, blockedItem, loading: fetchingWorklist, convertAllBusy } = booking;
  const visibleGroups = useMemo(() => plannerGroups(board.groups), [board.groups]);
  const needVisits = planner || !!booking.slotPickerItem;
  const plannerVisits = useMemo(() => !needVisits ? [] :
    visibleGroups.map(group => toPlannerVisit(group, getStepLabel, board.projectionByPhaseId, {
      itemByWorkPhaseId, rowStateFor, blockedItem, loading: fetchingWorklist, convertAllBusy,
    })), [needVisits, visibleGroups, board.projectionByPhaseId, getStepLabel,
      itemByWorkPhaseId, rowStateFor, blockedItem, fetchingWorklist, convertAllBusy]);
  const pickerPhaseId = booking.slotPickerItem?.workPhaseId;
  const pickerIndex = pickerPhaseId ? plannerVisits.findIndex(v => v.phase?.id === pickerPhaseId) : -1;
  const bookingModals = booking.enabled && <WorkPhaseBookingModals
    api={booking}
    previousEnd={pickerIndex > 0 ? previousBookingEnd(plannerVisits, pickerIndex) : undefined}
  />;
  const canPlan = planner && booking.enabled && plannerVisits.length > 0;
  const chart = dentalStatus && !board.loading && <Scope
    status={dentalStatus} patientName={patientName || 'Beteg'}
    visit={editingPlan ? plannerVisits.find(v => v.id === board.activeVisitId) : undefined}
  />;
  const matchingVisits = stepTarget ? visibleGroups.filter(group => group.primaries.some(p =>
    p.status === 'pending' && p.stepCode === stepTarget.code && (!stepTarget.pool || p.pool === stepTarget.pool)
  )) : [];
  const linkedVisit = requestedPhase
    ? visibleGroups.find(g => g.phases.some(p => p.id === requestedPhase && p.status !== 'skipped'))?.visit.id
    : matchingVisits.length === 1 ? matchingVisits[0].visit.id : undefined;
  if (board.loadError) return <div role="alert" className="rounded-xl border p-4 text-sm">
    {board.loadError} <button type="button" className="min-h-11 underline" onClick={()=>void board.reload()}>Újrapróbálás</button>
  </div>;
  if (!board.loading && (requestedPhase || stepTarget) && !linkedVisit) {
    return <div role="alert" className="card my-4 text-sm">
      {matchingVisits.length > 1 ? <>
        <p>Több alkalomhoz tartozik ilyen munkafázis. Válassza ki a kívánt alkalmat.</p>
        {matchingVisits.map(group => (
          <button key={group.visit.id} type="button" className="btn-secondary m-1" onClick={() => {
            setStepTarget(undefined);
            setReturnVisitId(group.visit.id);
          }}>
            {visibleGroups.indexOf(group) + 1}. alkalom {group.visit.label}
          </button>
        ))}
      </> : 'A kiválasztott munkafázis nem található a kezelés alkalmai között.'}
      <button type="button" className="ml-3 text-medical-primary underline" onClick={() => { setRequestedPhase(undefined); setStepTarget(undefined); }}>Teljes terv megnyitása</button>
    </div>;
  }
  if (presentation === 'workspace' && !editingPlan && canPlan && !appointmentId && rebookVisitId === undefined && !compactList && !board.loading) {
    return (
      <>
        {bookingNotices}
        {plannerVisits.map((visit,i) => {
          const group = visibleGroups[i];
          const conflict = visitTimeConflict(group.visit, group.phases);
          return conflict && <p key={visit.id} role="alert" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">{visit.title} · {conflict}</p>;
        })}
        <VisitPlanner
          visits={plannerVisits}
          documentation={patientId ? { patientId, episodeId, clinicianId: assignedProviderId,
            onSaved: input => {
              setReturnVisitId(input.visitId);
              handleBookingChanged();
              void booking.refresh();
            },
            onLinked: (input, appointment) => {
              setReturnVisitId(input.visitId);
              handleBookingChanged();
              void booking.refresh();
              showToast(appointment.status ? 'Az időpontot a rögzített eredménnyel együtt hozzárendeltük.'
                : 'Időpont hozzárendelve. Most rögzítheted az eredményt.', 'success');
            },
          } : undefined}
          dentalStatus={dentalStatus}
          patientName={patientName || plannerVisits.find(v => v.item?.patientName)?.item?.patientName || 'Beteg'}
          treatment={caseTitle || pathwayDisplayName || 'Aktív kezelés'}
          provider={assignedProviderName}
          initialVisitId={linkedVisit || returnVisitId}
          onEdit={visit => startEditing(visit.id)}
          onPrepare={async visit => {
            if (visit.needsMerge && await board.prepareVisitBooking(visit.id)) await booking.refresh();
          }}
          onChangeGap={async (visit, days) => { await board.updateVisit(visit.id, { daysOffset: days }); }}
          onChangeDuration={async (visit, plannedDurationMinutes) => {
            if (!await board.updateVisit(visit.id, { plannedDurationMinutes })) throw new Error('Az időtartam mentése nem sikerült.');
          }}
          loadSlots={fetchPlannerSlots}
          loadMoreSlots={fetchMorePlannerSlots}
          onBook={async (visit, slot) => {
            const item = visit.item;
            if (!item || visit.unavailable || !['READY', 'BOOKED'].includes(booking.rowStateFor(item))) {
              throw new Error('Az alkalom megváltozott. Ellenőrizd a tervet.');
            }
            return booking.bookSlotFor(item, slot.id);
          }}
          actions={visit => {
            const group = board.groups.find(g => g.visit.id === visit.id)!;
            const menu = renderVisitBooking(group, true, true);
            return (
              <div className="mt-4 flex flex-wrap items-center gap-4 text-sm">
                <button type="button" className="text-medical-primary hover:underline" onClick={() => { setReturnVisitId(visit.id); setCompactList(true); }}>Egyszerű lista</button>
                {visit.status === 'booked' && onManageAppointments && (
                  <button type="button" className="text-medical-primary hover:underline" onClick={() => onManageAppointments(group.visit.appointmentId ?? undefined)}>Időpont státusza</button>
                )}
                {showConvertAll && <button type="button" disabled={booking.convertAllBusy} className="text-medical-primary hover:underline" onClick={() => void handleConvertAll()}>Sorozat foglalása</button>}
                {menu && !booking.blockedItem && (visit.status === 'open' || visit.status === 'booked') &&
                  <div className="ml-auto flex flex-wrap items-center gap-2 text-xs text-gray-500 dark:text-gray-400">
                    {menu}
                  </div>}
              </div>
            );
          }}
        />
        {(board.unassigned.length > 0 || unattached.length > 0) && <div className="mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-800 dark:bg-amber-950/30 dark:text-amber-300">
          {board.unassigned.length > 0 && <p>{board.unassigned.length} kezelés még nincs alkalomhoz rendelve.</p>}
          {unattached.length > 0 && <p>{unattached.length} időpont még nincs a tervhez rendelve.</p>}
          <button type="button" className="mt-1 underline" onClick={() => startEditing()}>Hozzárendelés a tervben</button>
        </div>}
        {bookingModals}
      </>
    );
  }

  if (presentation === 'workspace' && !editingPlan) {
    return (
      <section className="min-w-0 rounded-xl border border-gray-200 bg-white dark:border-gray-800 dark:bg-gray-900" aria-label="Kezelési terv és időpontok">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 px-4 py-3 dark:border-gray-800">
          <div className="mr-auto">
            <h2 className="font-semibold text-gray-900 dark:text-gray-100">Kezelési alkalmak</h2>
            {patientName && <p className="text-sm text-gray-600 dark:text-gray-300">{patientName} · {caseTitle || pathwayDisplayName || 'Aktív kezelés'}</p>}
          </div>
          {chart && <div className="vp-root w-full sm:w-80">{chart}</div>}
          {compactList && canPlan && <button type="button" onClick={() => setCompactList(false)} className="min-h-11 text-sm font-medium text-medical-primary hover:underline">Időponttervező</button>}
          <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
            <button type="button" onClick={()=>startEditing()} className="min-h-11 text-medical-primary hover:underline">Munkafázisok szerkesztése</button>
            {(hasPathways||settingsPanel)&&<button type="button" disabled={board.loading||board.generating}
              onClick={()=>{startEditing();setSettingsOpen(!!settingsPanel);}} className="inline-flex min-h-11 items-center gap-1 rounded-lg border px-3">
              <Layers className="h-4 w-4"/>Sablonból
            </button>}
            <button type="button" disabled={board.loading||board.visits.some(v=>isTempId(v.id))} onClick={()=>{
              startEditing(); createVisit();
            }} className="inline-flex min-h-11 items-center gap-1 rounded-lg border border-teal-700 px-3 text-teal-800 dark:text-teal-200">
              <Plus className="h-4 w-4"/>Új alkalom
            </button>
          </div>
        </div>
        {board.loading ? <div className="flex items-center gap-2 p-5 text-sm text-gray-500"><Loader2 className="h-4 w-4 animate-spin" />Betöltés…</div> : <>
          <div className="empty:hidden px-4 pt-3">{bookingNotices}</div>
          {appointmentId&&!board.groups.some(g=>g.visit.appointmentId===appointmentId)&&<p role="status" className="px-4 pt-2 text-sm">A megnyitott időpont még nincs ehhez az alkalomsorhoz rendelve.</p>}
          <PlanVisitOverview
            groups={board.groups}
            unassignedCount={board.unassigned.length}
            unattachedCount={unattached.length}
            projectionByPhaseId={board.projectionByPhaseId}
            getStepLabel={getStepLabel}
            renderBooking={(group) => renderVisitBooking(group, true)}
            onEdit={startEditing}
            appointmentId={appointmentId}
            rebookVisitId={rebookVisitId}
            onManageAppointments={onManageAppointments}
          />
          {showConvertAll && <div className="border-t border-gray-100 px-4 py-3 dark:border-gray-800"><button type="button" onClick={() => void handleConvertAll()} disabled={booking.convertAllBusy} className="text-sm font-medium text-medical-primary hover:underline disabled:opacity-50">{booking.convertAllBusy ? 'Lefoglalás…' : 'Hátralévő alkalmak foglalása egyszerre'}</button></div>}
        </>}
        {bookingModals}
      </section>
    );
  }

  return (
    <div className="min-w-0 bg-white dark:bg-gray-900 rounded-xl border border-gray-200 dark:border-gray-800 [&_button]:min-h-11 [&_input]:min-h-11 [&_input]:text-base">
      {presentation === 'workspace' && <div className="vp-root flex flex-wrap items-center justify-between gap-3 px-4 pt-3">
        <button type="button" onClick={() => {
          setReturnVisitId(board.activeVisitId ?? undefined);
          setRequestedPhase(undefined);
          setEditingPlan(false);
        }} className="text-sm font-medium text-medical-primary hover:underline">← Vissza az alkalmakhoz</button>
        {patientName && <span className="ml-auto text-sm text-gray-600 dark:text-gray-300">{patientName} · {caseTitle || pathwayDisplayName || 'Aktív kezelés'}</span>}
        {chart}
      </div>}
      {/* Fejléc: cím (lenyitó) + a felelős orvos feltűnő chipje — a chip az
          epizód tulajdonsága, a sablontól független, lecsukott kártyán is látszik. */}
      <div className="flex items-center gap-3 px-4 py-3 flex-wrap">
        <button
          type="button"
          onClick={() => setExpanded(!expanded)}
          className="flex-1 min-w-[200px] flex items-center justify-between gap-2 text-left rounded-md -mx-1 px-1 hover:bg-gray-50 dark:hover:bg-gray-800/50 transition-colors"
          aria-expanded={expanded}
        >
          <div className="min-w-0">
            <h3 className="text-base font-semibold text-gray-900 dark:text-gray-100">Kezelési alkalmak</h3>
            <p className="text-sm text-gray-500 dark:text-gray-400 mt-0.5">
              Válassz alkalmat, majd add hozzá a munkafázisokat. Az időköz az előző alkalomtól számít.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {primaries.length > 0 && (
              <span className="text-xs text-gray-500 dark:text-gray-400">
                {primaries.filter((s) => s.status === 'completed' || s.status === 'skipped').length}/{primaries.length} kész
              </span>
            )}
            {expanded ? <ChevronUp className="w-4 h-4 text-gray-400 dark:text-gray-500" /> : <ChevronDown className="w-4 h-4 text-gray-400 dark:text-gray-500" />}
          </div>
        </button>
        {showProvider && (
          <EpisodeProviderControl
            episodeId={episodeId}
            patientId={patientId ?? null}
            assignedProviderId={assignedProviderId}
            assignedProviderName={assignedProviderName}
            canEdit={canEditProvider}
            onChanged={onProviderChanged}
            compact
          />
        )}
      </div>

      {expanded && (
        <div className="px-3 pb-3 sm:px-4 sm:pb-4">
          {board.loading ? (
            <div className="flex items-center gap-2 text-gray-500 dark:text-gray-400 py-4">
              <Loader2 className="w-4 h-4 animate-spin" />
              <span className="text-sm">Betöltés…</span>
            </div>
          ) : (
            <>
              {/* ─── Terv-meta: sablon + sablon-beállítások (a felelős orvos a fejlécben) ── */}
              {(pathwayDisplayName || settingsPanel) && (
                <div className="mb-3 pb-3 border-b border-gray-100 dark:border-gray-800">
                  <div className="flex items-center gap-2 flex-wrap text-sm text-gray-700 dark:text-gray-300">
                    <Layers className="w-4 h-4 text-medical-primary shrink-0" />
                    <span className="text-gray-500 dark:text-gray-400">
                      Sablon:{' '}
                      <strong className="text-gray-700 dark:text-gray-200">
                        {pathwayDisplayName || '— nincs alkalmazva'}
                      </strong>
                    </span>
                    {settingsPanel && (
                      <button
                        type="button"
                        onClick={() => setSettingsOpen((v) => !v)}
                        className="ml-auto inline-flex items-center gap-1 text-medical-primary hover:underline text-sm font-medium shrink-0"
                        aria-expanded={settingsOpen}
                      >
                        Sablon módosítása
                        <ChevronRight className={`w-4 h-4 transition-transform ${settingsOpen ? 'rotate-90' : ''}`} />
                      </button>
                    )}
                  </div>
                  {settingsOpen && settingsPanel && <div className="mt-2">{settingsPanel}</div>}
                  {booking.enabled && booking.planStartDateKnown && (
                    <div className="mt-2">
                      <PlanStartDateControl
                        episodeId={episodeId}
                        planStartDate={booking.planStartDate}
                        onSaved={() => {
                          void booking.refresh();
                          void board.loadProjections();
                          onStepChanged?.();
                        }}
                      />
                    </div>
                  )}
                </div>
              )}

              {/* ─── Foglalási állapot: hiba, lánc-ajánlat, üzenet, blokk ── */}
              {bookingNotices}

              {/* ─── Haladás + becsült befejezés (egy sor) ─────────────── */}
              {board.projectionBlockedReason && (
                <div className="mb-3 flex items-center gap-2 rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 px-3 py-2 text-sm text-amber-700 dark:text-amber-300">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>Nem tudunk ütemezést becsülni: {board.projectionBlockedReason}</span>
                </div>
              )}
              {primaries.length > 0 && (
                <div className="mb-3 flex items-center gap-3 flex-wrap">
                  <div className="h-1.5 flex-1 min-w-[120px] bg-gray-100 dark:bg-gray-800 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-medical-primary rounded-full transition-all duration-500"
                      style={{ width: `${progressPct}%` }}
                    />
                  </div>
                  {(completionText || (board.projectionSummary?.nextStepWaitDays != null && board.projectionSummary.nextStepWaitDays > 0)) && (
                    <p className="flex items-center gap-1.5 text-xs text-gray-600 dark:text-gray-400 flex-wrap">
                      <CalendarDays className="w-3.5 h-3.5 text-medical-primary shrink-0" />
                      {completionText && (
                        <span>
                          Becsült befejezés: <strong className="text-gray-900 dark:text-gray-100">{completionText}</strong>
                        </span>
                      )}
                      {board.projectionSummary?.nextStepWaitDays != null && board.projectionSummary.nextStepWaitDays > 0 && (
                        <span>· következő alkalom {formatWaitDays(board.projectionSummary.nextStepWaitDays)}</span>
                      )}
                    </p>
                  )}
                  {showConvertAll && (
                    <button
                      type="button"
                      onClick={() => void handleConvertAll()}
                      disabled={booking.convertAllBusy}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 border border-gray-300 dark:border-gray-700 text-medical-primary rounded-md text-xs hover:border-medical-primary disabled:opacity-50 transition-colors"
                      title="A hátralévő alkalmak időpontjainak lefoglalása egy lépésben"
                    >
                      {booking.convertAllBusy && <Loader2 className="w-3 h-3 animate-spin" />}
                      {booking.convertAllBusy ? 'Lefoglalás…' : 'Összes időpont lefoglalása'}
                    </button>
                  )}
                </div>
              )}

              {/* ─── Tábla: paletta | alkalmak ─────────────────────────── */}
              {mounted ? (
                <DndContext
                  sensors={sensors}
                  collisionDetection={collisionDetection}
                  onDragStart={handleDragStart}
                  onDragEnd={handleDragEnd}
                  onDragCancel={() => setActiveDragType(null)}
                  modifiers={activeDragType === 'visit' ? [restrictToVerticalAxis] : []}
                >
                  <div className="grid grid-cols-1 md:grid-cols-[minmax(220px,260px)_minmax(0,1fr)] gap-3 items-start">
                    <div id={'palette-'+episodeId} className="min-w-0 space-y-3 scroll-mt-36">
                      {planned.length>0&&<div className="rounded-lg border p-3">
                        <h4 className="text-sm font-semibold">A mentett tervből {paletteTargetHint}</h4>
                        {planned.map(({label,t})=><button type="button" key={label} disabled={board.pendingIds.size>0}
                          onClick={()=>void board.addFreeText(label,undefined,{planTreatment:t})}
                          className="flex min-h-11 items-center gap-1 text-left text-sm text-medical-primary">
                          <Plus className="h-4 w-4"/>{label}
                        </button>)}
                      </div>}
                    <PhasePalette
                      catalog={board.catalog}
                      toothTreatments={board.availableToothTreatments}
                      onAddCatalog={(item) => void board.addFromCatalog(item)}
                      onAddFreeText={(label, opts) => void board.addFreeText(label, undefined, opts)}
                      onAddTooth={(tt) => void board.addToothTreatment(tt)}
                      onUpdateCatalogItem={
                        canEditPalette ? (code, patch) => void board.updateCatalogItem(code, patch) : undefined
                      }
                      onApplyTemplate={hasPathways ? () => void board.applyTemplate() : undefined}
                      templateBusy={board.generating}
                      targetHint={paletteTargetHint}
                      dragEnabled
                    />
                    </div>

                    <div className="min-w-0 space-y-1" data-testid="visit-board">
                      {/* ─── A váz: alkalom nélküli foglalt időpontok ───────────── */}
                      {unattached.length > 0 && (
                        <div
                          className="rounded-xl border border-blue-200 dark:border-blue-800 bg-blue-50/60 dark:bg-blue-950/30 px-3 py-2 flex items-center gap-2 flex-wrap"
                          data-testid="unattached-appointments"
                        >
                          <CalendarCheck2 className="w-4 h-4 text-blue-600 dark:text-blue-300 shrink-0" />
                          <span className="text-xs font-medium text-blue-900 dark:text-blue-200">
                            Foglalt időpont alkalom nélkül:
                          </span>
                          {unattached.map((a) => (
                            <VisitPopover
                              key={a.id}
                              align="left"
                              widthClass="w-64"
                              triggerAriaLabel={`Időpont ${a.startTime ? formatShortDateTime(a.startTime) : a.id} hozzárendelése alkalomhoz`}
                              triggerTitle={
                                a.visitDetachedAt
                                  ? 'Kézzel leválasztott időpont — a terv magától nem csúszik rá, itt rendelhető vissza'
                                  : undefined
                              }
                              triggerClassName="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium bg-white dark:bg-gray-900 border border-blue-300 dark:border-blue-700 text-blue-800 dark:text-blue-200 hover:bg-blue-100 dark:hover:bg-blue-900/40"
                              trigger={
                                <>
                                  {a.startTime ? formatShortDateTime(a.startTime) : 'időpont'}
                                  {a.visitDetachedAt && (
                                    <span className="text-[10px] text-gray-500 dark:text-gray-400">(leválasztva)</span>
                                  )}
                                  <Link2 className="w-3 h-3" />
                                </>
                              }
                            >
                              {(close) => (
                                <div>
                                  <VisitMenuHeading>Melyik alkalomhoz?</VisitMenuHeading>
                                  {visitOptionsForAppointment.length === 0 && (
                                    <p className="px-2 py-1 text-xs text-gray-500 dark:text-gray-400">
                                      Minden alkalomnak van már időpontja.
                                    </p>
                                  )}
                                  {visitOptionsForAppointment.map((g) => (
                                    <VisitMenuItem
                                      key={g.visit.id}
                                      onClick={() => {
                                        void board.attachAppointment(g.visit.id, a.id);
                                        close();
                                      }}
                                    >
                                      {visitTitle(g.visit, board.visits.findIndex((v) => v.id === g.visit.id))}
                                    </VisitMenuItem>
                                  ))}
                                  <VisitMenuItem
                                    tone="primary"
                                    onClick={() => {
                                      void board.attachAppointment('new', a.id);
                                      close();
                                    }}
                                  >
                                    <Plus className="w-3.5 h-3.5" /> Új alkalom ezzel az időponttal
                                  </VisitMenuItem>
                                </div>
                              )}
                            </VisitPopover>
                          ))}
                        </div>
                      )}
                      {!hasAnyPlanContent && (
                        <p className="rounded-lg border border-gray-200 dark:border-gray-800 bg-gray-50 dark:bg-gray-800/60 p-3 text-sm text-gray-600 dark:text-gray-400">
                          Még nincsenek kezelési lépések. Kattintson egy kezelésre a bal oldali palettán
                          (az első alkalom magától létrejön){hasPathways ? ', vagy töltse fel a tervet sablonból' : ''}.
                        </p>
                      )}
                      <SortableContext items={visitSortableIds} strategy={verticalListSortingStrategy}>
                        {board.groups.map((group, index) => {
                          const pending = board.pendingIds.has(group.visit.id) || isTempId(group.visit.id);
                          return (
                            <Fragment key={group.visit.id}>
                              {index > 0 && (
                                <VisitGap
                                  days={visitGapDays(group.visit)}
                                  onChange={(days) => void board.updateVisit(group.visit.id, { daysOffset: days })}
                                  disabled={pending}
                                />
                              )}
                              <VisitRow
                                visit={group.visit}
                                index={index}
                                visitCount={board.visits.length}
                                title={visitDisplayLabel(group.visit, group.phases, getStepLabel)}
                                statusSummary={summarizeVisitStatusV2(group.visit, group.primaries)}
                                totalMinutes={visitTotalMinutes(group.visit, group.phases)}
                                dateInfo={visitDateInfoV2(group.visit, group.primaries, board.projectionByPhaseId)}
                                phaseCount={group.phases.length}
                                isActive={board.activeVisitId === group.visit.id}
                                pending={pending}
                                onActivate={() => activateVisit(group.visit.id)}
                                onMoveUp={() => void board.moveVisit(group.visit.id, -1)}
                                onMoveDown={() => void board.moveVisit(group.visit.id, 1)}
                                onDeleteEmpty={() => void board.deleteEmptyVisit(group.visit.id)}
                                onChangeDuration={plannedDurationMinutes => void board.updateVisit(group.visit.id, { plannedDurationMinutes })}
                                onRename={(label) => void board.updateVisit(group.visit.id, { label })}
                                onAttachAppointment={() => setAttachForVisitId(group.visit.id)}
                                unattachedCount={unattached.length}
                                onDetachAppointment={() => void board.detachAppointment(group.visit.id)}
                                bookingSlot={renderVisitBooking(group)}
                                footer={renderDelegateFooter(group)}
                              >
                                {group.phases.map(renderPill)}
                              </VisitRow>
                              {visitTimeConflict(group.visit,group.phases)&&<p role="alert" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">{visitTimeConflict(group.visit,group.phases)}</p>}
                            </Fragment>
                          );
                        })}
                      </SortableContext>

                      {/* Vizit nélküli (backfill előtti) sorok — besorolhatók */}
                      {board.unassigned.length > 0 && (
                        <div className="rounded-xl border border-amber-200 dark:border-amber-800 bg-amber-50/40 dark:bg-amber-950/20">
                          <div className="px-3 py-1.5 border-b border-amber-100 dark:border-amber-900 text-xs font-medium text-amber-800 dark:text-amber-300">
                            Alkalomhoz nem rendelt kezelések — húzza egy alkalomba, vagy a kocka menüjéből helyezze át
                          </div>
                          <div className="flex flex-wrap gap-1.5 p-2">
                            {board.unassigned.map(renderPill)}
                          </div>
                        </div>
                      )}

                      {attachForVisitId && (
                        <div
                          className="rounded-xl border border-blue-200 dark:border-blue-800 bg-white dark:bg-gray-900 px-3 py-2"
                          role="dialog"
                          aria-label="Időpont hozzárendelése az alkalomhoz"
                          data-testid="attach-appointment-picker"
                        >
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-xs font-medium text-gray-700 dark:text-gray-300">
                              Időpont a(z){' '}
                              {visitTitle(
                                board.visits.find((v) => v.id === attachForVisitId) as EpisodeVisit,
                                board.visits.findIndex((v) => v.id === attachForVisitId)
                              )}{' '}
                              alkalomhoz:
                            </span>
                            {unattached.length === 0 && (
                              <span className="text-xs text-gray-500 dark:text-gray-400">nincs szabad, alkalom nélküli időpont.</span>
                            )}
                            {unattached.map((a) => (
                              <button
                                key={a.id}
                                type="button"
                                onClick={() => {
                                  void board.attachAppointment(attachForVisitId, a.id);
                                  setAttachForVisitId(null);
                                }}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium bg-blue-50 dark:bg-blue-950/40 border border-blue-300 dark:border-blue-700 text-blue-800 dark:text-blue-200 hover:bg-blue-100 dark:hover:bg-blue-900/40"
                              >
                                <CalendarCheck2 className="w-3 h-3" />
                                {a.startTime ? formatShortDateTime(a.startTime) : 'időpont'}
                              </button>
                            ))}
                            <button
                              type="button"
                              onClick={() => setAttachForVisitId(null)}
                              className="ml-auto text-xs text-gray-500 dark:text-gray-400 hover:text-gray-800 dark:hover:text-gray-200"
                            >
                              Mégse
                            </button>
                          </div>
                        </div>
                      )}

                      <NewVisitZone
                        onCreate={createVisit}
                        disabled={board.visits.some((v) => isTempId(v.id))}
                      />
                    </div>
                  </div>
                </DndContext>
              ) : (
                <div className="animate-pulse grid grid-cols-1 md:grid-cols-[minmax(220px,260px)_minmax(0,1fr)] gap-3">
                  <div className="h-48 bg-gray-100 dark:bg-gray-800 rounded-lg" />
                  <div className="space-y-2">
                    {(board.visits.length > 0 ? board.visits : [1, 2]).map((_, i) => (
                      <div key={i} className="h-14 bg-gray-100 dark:bg-gray-800 rounded-xl" />
                    ))}
                  </div>
                </div>
              )}

              {/* ─── Terv-validáció (WP-1.1) — csak ha van aktív lépés ──── */}
              {primaries.some((s) => s.status !== 'skipped') && (
                <div className="mt-3">
                  <PlanValidationPanel episodeId={episodeId} patientId={patientId} signature={planSignature} />
                </div>
              )}

              {/* ─── WP-2.2: „A terv változásai" — olvasható napló ────── */}
              <PlanHistoryLog episodeId={episodeId} />
            </>
          )}
        </div>
      )}
      {bookingModals}
    </div>
  );
}
