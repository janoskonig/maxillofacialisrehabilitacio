'use client';

import { useCallback, useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import {
  OHIP14Response,
  OHIP14Timepoint,
  OHIP14_TIMEPOINTS,
  isOhip14Timepoint,
  ohip14TimepointOptions,
  ohip14ResponseValueOptions,
} from '@/lib/types';
import { ohip14Questions, calculateOHIP14Scores } from '@/lib/ohip14-questions';
import { getTimepointAvailability, type TimepointAvailability } from '@/lib/ohip14-timepoint-stage';
import { getOhip14ImpactBand } from '@/lib/ohip14-score-interpretation';
import { QuestionnaireReminderOptOutCard } from '@/components/QuestionnaireReminderOptOutCard';
import { Ohip14StaffScoreGuide } from '@/components/Ohip14StaffScoreGuide';
import { useToast } from '@/contexts/ToastContext';
import { FileText, Save, Loader2, CheckCircle, AlertCircle, Lock, CalendarClock, Mail } from 'lucide-react';

interface OHIP14SectionProps {
  patientId: string;
  episodeId?: string;
  isViewOnly?: boolean;
  isPatientPortal?: boolean;
  onDirtyChange?: (dirty: boolean) => void;
  onSaved?: () => void;
}

/** Kérdés-azonosító → válaszmező (a léptetett mód index-számításához). */
const OHIP_QUESTION_FIELD: Record<string, keyof OHIP14Response> = {
  q1: 'q1_functional_limitation',
  q2: 'q2_functional_limitation',
  q3: 'q3_physical_pain',
  q4: 'q4_physical_pain',
  q5: 'q5_psychological_discomfort',
  q6: 'q6_psychological_discomfort',
  q7: 'q7_physical_disability',
  q8: 'q8_physical_disability',
  q9: 'q9_psychological_disability',
  q10: 'q10_psychological_disability',
  q11: 'q11_social_disability',
  q12: 'q12_social_disability',
  q13: 'q13_handicap',
  q14: 'q14_handicap',
};

/** Üres timepoint → válasz map (minden timepoint kulcs jelen van, null értékkel). */
function emptyResponseMap(): Record<OHIP14Timepoint, OHIP14Response | null> {
  return Object.fromEntries(OHIP14_TIMEPOINTS.map((tp) => [tp, null])) as Record<
    OHIP14Timepoint,
    OHIP14Response | null
  >;
}

/** Első megválaszolatlan kérdés indexe egy válaszobjektumban (-1 → mind kész). */
function firstUnansweredIndex(response: OHIP14Response | null): number {
  return ohip14Questions.findIndex(q => {
    const field = OHIP_QUESTION_FIELD[q.id];
    const v = response ? (response as any)[field] : null;
    return v === null || v === undefined;
  });
}

export function OHIP14Section({
  patientId,
  episodeId,
  isViewOnly = false,
  isPatientPortal = false,
  onDirtyChange,
  onSaved,
}: OHIP14SectionProps) {
  const router = useRouter();
  const { showToast } = useToast();
  const [responses, setResponses] = useState<Record<OHIP14Timepoint, OHIP14Response | null>>(
    emptyResponseMap(),
  );
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [staffEpisodeId, setStaffEpisodeId] = useState<string | null | undefined>();
  const [draftTimepoint, setDraftTimepoint] = useState<OHIP14Timepoint | null>(null);
  const [saving, setSaving] = useState<OHIP14Timepoint | null>(null);
  const [activeTimepoint, setActiveTimepoint] = useState<OHIP14Timepoint | null>(null);
  const [currentStageCode, setCurrentStageCode] = useState<string | null>(null);
  const [portalEpisodeId, setPortalEpisodeId] = useState<string | null>(null);
  const [staleRequest, setStaleRequest] = useState(false);
  const [deliveryDate, setDeliveryDate] = useState<Date | null>(null);
  const [completedTimepoints, setCompletedTimepoints] = useState<OHIP14Timepoint[]>([]);
  const [reminderEmailLogs, setReminderEmailLogs] = useState<Array<{
    timepoint: string | null;
    status: 'sent' | 'failed';
    sentAt: string;
    sentBy: string | null;
    recipient: string;
    errorMessage: string | null;
  }>>([]);

  // ----- Portál léptetett kitöltés (egy kérdés / képernyő) + piszkozat -----
  // A léptetett mód az alapértelmezés a portálon; a kompakt (egyoldalas)
  // nézetre linkkel lehet váltani. A piszkozat localStorage-ben él (eszköz-
  // lokális), így a kitöltöttség-lekérdezéseket (emlékeztető, tölcsér,
  // research-ready) nem érinti.
  const [stepMode, setStepMode] = useState(true);
  const [stepIndex, setStepIndex] = useState(0);
  const draftRestoredRef = useRef<Set<string>>(new Set());
  const stepAdvanceTimerRef = useRef<number | null>(null);

  const draftKey = useCallback(
    (tp: OHIP14Timepoint) => `ohip14-draft-${patientId}-${portalEpisodeId}-${tp}`,
    [patientId, portalEpisodeId],
  );

  // Léptetett mód: timepoint-váltáskor / betöltéskor az első megválaszolatlan
  // kérdésre ugrunk. SZÁNDÉKOSAN a piszkozat-visszatöltő effekt ELŐTT áll:
  // azonos commitben előbb fut, így a restore pontosabb (piszkozat-alapú)
  // indexe nyer.
  useEffect(() => {
    if (!isPatientPortal || loading || !activeTimepoint) return;
    const idx = firstUnansweredIndex(responses[activeTimepoint]);
    setStepIndex(idx === -1 ? ohip14Questions.length - 1 : idx);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPatientPortal, loading, activeTimepoint]);

  // Piszkozat visszatöltése az aktív (még nem kitöltött) timepointhoz.
  useEffect(() => {
    if (!isPatientPortal || loading || !activeTimepoint) return;
    if (completedTimepoints.includes(activeTimepoint)) return;
    const key = draftKey(activeTimepoint);
    if (draftRestoredRef.current.has(key)) return;
    draftRestoredRef.current.add(key);
    try {
      const raw = window.localStorage.getItem(key);
      if (!raw) return;
      const draft = JSON.parse(raw) as OHIP14Response;
      if (draft && typeof draft === 'object' && draft.timepoint === activeTimepoint) {
        setResponses(prev => (prev[activeTimepoint] ? prev : { ...prev, [activeTimepoint]: draft }));
        // A folytatás az első megválaszolatlan kérdésnél kezdődjön (a state-
        // alapú index-effekt ilyenkor még az üres választ látná).
        const idx = firstUnansweredIndex(draft);
        setStepIndex(idx === -1 ? ohip14Questions.length - 1 : idx);
      }
    } catch {
      // sérült piszkozat — figyelmen kívül hagyjuk
    }
  }, [isPatientPortal, loading, activeTimepoint, completedTimepoints, draftKey]);

  // Piszkozat mentése minden válasz-változásnál (csak beküldés előtt).
  useEffect(() => {
    if (!isPatientPortal || !activeTimepoint || loading || !portalEpisodeId) return;
    const resp = responses[activeTimepoint];
    if (!resp || resp.completedAt || resp.id) return;
    try {
      window.localStorage.setItem(draftKey(activeTimepoint), JSON.stringify(resp));
    } catch {}
  }, [isPatientPortal, activeTimepoint, responses, loading, portalEpisodeId, draftKey]);

  const cancelStepAdvance = useCallback(() => {
    if (stepAdvanceTimerRef.current !== null) window.clearTimeout(stepAdvanceTimerRef.current);
    stepAdvanceTimerRef.current = null;
  }, []);
  useEffect(() => cancelStepAdvance, [cancelStepAdvance, activeTimepoint, stepMode, loading]);

  // Auto-select timepoint when data is ready
  useEffect(() => {
    if (loading || loadFailed || isPatientPortal || activeTimepoint !== null) return;

    const withResponse = ohip14TimepointOptions.find((tp) => responses[tp.value]?.completedAt);
    if (withResponse) {
      setActiveTimepoint(withResponse.value);
      return;
    }

    const firstAllowed = ohip14TimepointOptions.find(
      (tp) => getTimepointAvailability(tp.value, currentStageCode, deliveryDate).allowed,
    );
    if (firstAllowed && staffEpisodeId !== null) {
      setActiveTimepoint(firstAllowed.value);
    }
  }, [
    isPatientPortal,
    loading,
    loadFailed,
    staffEpisodeId,
    currentStageCode,
    deliveryDate,
    completedTimepoints,
    responses,
    activeTimepoint,
  ]);

  const fetchCurrentStage = useCallback(async () => {
    try {
      const response = await fetch(`/api/patients/${patientId}/stages`, { credentials: 'include' });

      if (response.ok) {
        const data = await response.json();
        const useNew = !!data.useNewModel;
        if (data.ohipStageCode) {
          setCurrentStageCode(data.ohipStageCode);
        } else if (useNew) {
          setCurrentStageCode(data.timeline?.currentStage?.stageCode ?? null);
        } else {
          const stage = data.timeline?.currentStage?.stage;
          const legacyMap: Record<string, string> = {
            uj_beteg: 'STAGE_0', onkologiai_kezeles_kesz: 'STAGE_0',
            arajanlatra_var: 'STAGE_2', implantacios_sebeszi_tervezesre_var: 'STAGE_2',
            fogpotlasra_var: 'STAGE_5', fogpotlas_keszul: 'STAGE_5',
            fogpotlas_kesz: 'STAGE_6', gondozas_alatt: 'STAGE_7',
          };
          setCurrentStageCode(stage ? (legacyMap[stage] ?? null) : null);
        }
        setDeliveryDate(data.deliveryDate ? new Date(data.deliveryDate) : null);
      }
    } catch (error) {
      console.error('Error fetching current stage:', error);
    }
  }, [patientId]);

  const getAvailability = (timepoint: OHIP14Timepoint): TimepointAvailability => {
    if (!isPatientPortal && staffEpisodeId === null) {
      return { allowed: false, reason: 'A kitöltéshez aktív epizód szükséges.' };
    }
    return getTimepointAvailability(timepoint, currentStageCode, deliveryDate);
  };

  const fetchResponses = useCallback(async () => {
    try {
      setLoading(true);
      setLoadFailed(false);
      const endpoint = isPatientPortal
        ? `/api/patient-portal/ohip14`
        : `/api/patients/${patientId}/ohip14${episodeId ? `?episodeId=${encodeURIComponent(episodeId)}` : ""}`;

      const [response, stageResponse] = await Promise.all([
        fetch(endpoint, { credentials: 'include' }),
        isPatientPortal ? fetch('/api/patient-portal/stages/current', { credentials: 'include' }) : null,
      ]);

      if (!response.ok) {
        throw new Error('Hiba a válaszok betöltésekor');
      }

      const data = await response.json();
      const responsesMap: Record<OHIP14Timepoint, OHIP14Response | null> = emptyResponseMap();

      if (isPatientPortal) {
        if (!stageResponse?.ok) throw new Error('A kezelési stádium nem érhető el.');
        const { currentStage } = await stageResponse.json();
        const activeId = currentStage?.episodeId ?? null;
        const stage = currentStage?.stageCode ?? null;
        const delivery = currentStage?.deliveryDate ? new Date(currentStage.deliveryDate) : null;
        const completed: OHIP14Timepoint[] = [];
        if (data.responses && Array.isArray(data.responses)) {
          data.responses.forEach((r: { timepoint?: string }) => {
            if (isOhip14Timepoint(r.timepoint)) {
              completed.push(r.timepoint);
            }
          });
        }
        // The link always refers to one episode and one window. Never substitute
        // a different questionnaire after an episode change or a missed window.
        const params = new URLSearchParams(window.location.search);
        const linkedEpisode = params.get('episodeId');
        const linkedTimepoint = params.get('timepoint');
        const pending = OHIP14_TIMEPOINTS.find(tp =>
          !completed.includes(tp) && getTimepointAvailability(tp, stage, delivery).allowed) ?? null;
        const linked = linkedEpisode !== null || linkedTimepoint !== null;
        const target = isOhip14Timepoint(linkedTimepoint) ? linkedTimepoint : null;
        const stale = linked && (!target || linkedEpisode !== activeId
          || (target !== pending && !completed.includes(target)));
        setStaleRequest(stale);
        setPortalEpisodeId(activeId);
        setActiveTimepoint(stale || !activeId ? null : target ?? pending);
        setCurrentStageCode(stage);
        setDeliveryDate(delivery);
        setCompletedTimepoints(completed);
        setResponses(responsesMap);
      } else {
        // The OHIP endpoint already returns the episode and its stage. Only
        // fall back to the legacy endpoint if that context is missing.
        if (data.context) {
          if (episodeId && data.context.activeEpisodeId && episodeId !== data.context.activeEpisodeId) {
            throw new Error('Az epizód megváltozott.');
          }
          setStaffEpisodeId(data.context.activeEpisodeId);
          setCurrentStageCode(data.context.stageCode ?? null);
          setDeliveryDate(data.context.deliveryDate ? new Date(data.context.deliveryDate) : null);
        } else {
          await fetchCurrentStage();
        }
        if (data.responses && Array.isArray(data.responses)) {
          data.responses.forEach((resp: OHIP14Response) => {
            if (isOhip14Timepoint(resp.timepoint)) {
              responsesMap[resp.timepoint] = resp;
            }
          });
        }
        setResponses(responsesMap);
        setCompletedTimepoints(OHIP14_TIMEPOINTS.filter(tp => !!responsesMap[tp]?.completedAt
          || (!!responsesMap[tp] && firstUnansweredIndex(responsesMap[tp]) === -1)));
        if (Array.isArray(data.reminderEmailLogs)) {
          setReminderEmailLogs(data.reminderEmailLogs);
        } else {
          setReminderEmailLogs([]);
        }
      }
    } catch (error) {
      setLoadFailed(true);
      console.error('Error fetching OHIP-14 responses:', error);
      showToast('Hiba a válaszok betöltésekor', 'error');
    } finally {
      setLoading(false);
    }
  }, [isPatientPortal, patientId, episodeId, showToast, fetchCurrentStage]);

  useEffect(() => {
    void fetchResponses();
  }, [fetchResponses]);

  const handleResponseChange = (
    timepoint: OHIP14Timepoint,
    questionId: string,
    value: number | null
  ) => {
    if (isViewOnly || saving || completedTimepoints.includes(timepoint)) return;
    if (!isPatientPortal) {
      setDraftTimepoint(timepoint);
      onDirtyChange?.(true);
    }
    setResponses((prev) => {
      const current = prev[timepoint] || {
        patientId,
        timepoint,
        completedByPatient: isPatientPortal,
        q1_functional_limitation: null,
        q2_functional_limitation: null,
        q3_physical_pain: null,
        q4_physical_pain: null,
        q5_psychological_discomfort: null,
        q6_psychological_discomfort: null,
        q7_physical_disability: null,
        q8_physical_disability: null,
        q9_psychological_disability: null,
        q10_psychological_disability: null,
        q11_social_disability: null,
        q12_social_disability: null,
        q13_handicap: null,
        q14_handicap: null,
      };

      const updated = { ...current };
      const questionMap: Record<string, keyof OHIP14Response> = {
        q1: 'q1_functional_limitation',
        q2: 'q2_functional_limitation',
        q3: 'q3_physical_pain',
        q4: 'q4_physical_pain',
        q5: 'q5_psychological_discomfort',
        q6: 'q6_psychological_discomfort',
        q7: 'q7_physical_disability',
        q8: 'q8_physical_disability',
        q9: 'q9_psychological_disability',
        q10: 'q10_psychological_disability',
        q11: 'q11_social_disability',
        q12: 'q12_social_disability',
        q13: 'q13_handicap',
        q14: 'q14_handicap',
      };

      const field = questionMap[questionId];
      if (field) {
        (updated as any)[field] = value;
      }

      const scores = calculateOHIP14Scores(updated);
      updated.totalScore = scores.totalScore;
      updated.functionalLimitationScore = scores.functionalLimitationScore;
      updated.physicalPainScore = scores.physicalPainScore;
      updated.psychologicalDiscomfortScore = scores.psychologicalDiscomfortScore;
      updated.physicalDisabilityScore = scores.physicalDisabilityScore;
      updated.psychologicalDisabilityScore = scores.psychologicalDisabilityScore;
      updated.socialDisabilityScore = scores.socialDisabilityScore;
      updated.handicapScore = scores.handicapScore;

      return {
        ...prev,
        [timepoint]: updated,
      };
    });
  };

  const handleSave = async (timepoint: OHIP14Timepoint) => {
    const response = responses[timepoint];
    if (!response) {
      showToast('Nincs mit menteni', 'error');
      return;
    }

    const requiredFields = [
      'q1_functional_limitation', 'q2_functional_limitation',
      'q3_physical_pain', 'q4_physical_pain',
      'q5_psychological_discomfort', 'q6_psychological_discomfort',
      'q7_physical_disability', 'q8_physical_disability',
      'q9_psychological_disability', 'q10_psychological_disability',
      'q11_social_disability', 'q12_social_disability',
      'q13_handicap', 'q14_handicap',
    ];

    const hasAllAnswers = requiredFields.every((field) => {
      const value = (response as any)[field];
      return value !== null && value !== undefined;
    });

    if (!hasAllAnswers) {
      showToast('Kérjük, válaszoljon minden kérdésre', 'error');
      return;
    }

    try {
      setSaving(timepoint);

      const endpoint = isPatientPortal
        ? `/api/patient-portal/ohip14/${timepoint}`
        : `/api/patients/${patientId}/ohip14/${timepoint}`;

      const method = response.id ? 'PUT' : 'POST';

      const saveResponse = await fetch(endpoint, {
        method,
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ ...response, episodeId: isPatientPortal ? portalEpisodeId : episodeId ?? staffEpisodeId }),
      });

      if (!saveResponse.ok) {
        const errorData = await saveResponse.json();
        if (isPatientPortal && [403, 409].includes(saveResponse.status)) setStaleRequest(true);
        throw new Error(errorData.error || 'Hiba a mentés során');
      }

      const saved = await saveResponse.json();
      if (!saved.response || saved.response.timepoint !== timepoint) throw new Error('A mentést a szerver nem igazolta vissza.');
      if (!isPatientPortal) {
        setResponses(previous => ({ ...previous, [timepoint]: saved.response }));
        setCompletedTimepoints(previous => [...previous, timepoint]);
        setDraftTimepoint(null);
        onDirtyChange?.(false);
        onSaved?.();
        showToast('OHIP-14 válaszok sikeresen mentve', 'success');
        return;
      }
      setCompletedTimepoints(previous => [...previous, timepoint]);
      setResponses(previous => ({ ...previous, [timepoint]: null }));
      window.dispatchEvent(new Event('portal-ohip-saved'));
      showToast('OHIP-14 válaszok sikeresen mentve', 'success');
      try {
        window.localStorage.removeItem(draftKey(timepoint));
      } catch {}
      await fetchResponses();
    } catch (error) {
      console.error('Error saving OHIP-14:', error);
      showToast(
        error instanceof Error ? error.message : 'Hiba a mentés során',
        'error'
      );
    } finally {
      setSaving(null);
    }
  };

  const getQuestionValue = (timepoint: OHIP14Timepoint, questionId: string): number | null => {
    const response = responses[timepoint];
    if (!response) return null;

    const questionMap: Record<string, keyof OHIP14Response> = {
      q1: 'q1_functional_limitation',
      q2: 'q2_functional_limitation',
      q3: 'q3_physical_pain',
      q4: 'q4_physical_pain',
      q5: 'q5_psychological_discomfort',
      q6: 'q6_psychological_discomfort',
      q7: 'q7_physical_disability',
      q8: 'q8_physical_disability',
      q9: 'q9_psychological_disability',
      q10: 'q10_psychological_disability',
      q11: 'q11_social_disability',
      q12: 'q12_social_disability',
      q13: 'q13_handicap',
      q14: 'q14_handicap',
    };

    const field = questionMap[questionId];
    if (!field) return null;

    return (response as any)[field] as number | null;
  };

  const getCompletedCount = (timepoint: OHIP14Timepoint): number => {
    let count = 0;
    ohip14Questions.forEach((q) => {
      const value = getQuestionValue(timepoint, q.id);
      if (value !== null && value !== undefined) {
        count++;
      }
    });
    return count;
  };

  // Answer count is only progress. Completion requires an acknowledged record.
  const isTimepointFilled = (timepoint: OHIP14Timepoint) => completedTimepoints.includes(timepoint);

  if (loadFailed) {
    return <div role="alert" className="p-4">
      Az OHIP-14 válaszokat nem sikerült betölteni.
      <button type="button" className="btn-secondary ml-2" onClick={fetchResponses}>Újrapróbálás</button>
    </div>;
  }

  if (loading) {
    return (
      <div className="bg-white dark:bg-gray-900 rounded-lg border border-gray-200 dark:border-gray-800 p-6">
        <div className="animate-pulse space-y-4">
          <div className="h-6 bg-gray-200 dark:bg-gray-700 rounded w-1/4"></div>
          <div className="h-4 bg-gray-200 dark:bg-gray-700 rounded w-1/2"></div>
        </div>
      </div>
    );
  }

  if (isPatientPortal && (staleRequest || !portalEpisodeId)) {
    return (
      <div role="status" className="rounded-lg border border-gray-200 dark:border-gray-800 p-6">
        <p>{staleRequest ? 'Az emlékeztetőben szereplő kérdőív már nem aktuális.' : 'Jelenleg nincs kitölthető kérdőív.'}</p>
        <button type="button" className="btn-primary mt-3" onClick={() => router.push('/patient-portal/tasks')}>
          Teendőim megtekintése
        </button>
      </div>
    );
  }

  const isCurrentTimepointCompleted =
    activeTimepoint !== null && isTimepointFilled(activeTimepoint) && isPatientPortal;

  const formatWindowDate = (d: Date) => {
    return d.toLocaleDateString('hu-HU', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'Europe/Budapest' });
  };

  return (
    <div className="bg-white dark:bg-gray-900 rounded-lg border border-gray-200 dark:border-gray-800 p-4 sm:p-6">
      <div className="flex items-center justify-between mb-6">
        <div>
          <h4 className="text-lg font-semibold text-gray-900 dark:text-gray-100 flex items-center gap-2">
            <FileText className="w-5 h-5 text-medical-primary" />
            OHIP-14 Kérdőív
          </h4>
          <p className="text-sm text-gray-600 dark:text-gray-400 mt-1">
            Orális egészséghez kapcsolódó életminőség mérése
          </p>
        </div>
      </div>

      {!isPatientPortal && (
        <Ohip14StaffScoreGuide
          response={activeTimepoint ? responses[activeTimepoint] : null}
        />
      )}

      <QuestionnaireReminderOptOutCard
        mode={isPatientPortal ? 'portal' : 'staff'}
        patientId={patientId}
        readOnly={isViewOnly}
        compact
      />

      {!isPatientPortal && reminderEmailLogs.length > 0 && (
        <div className="mb-6 p-3 bg-gray-50 dark:bg-gray-800/60 border border-gray-200 dark:border-gray-800 rounded-lg">
          <p className="text-xs font-medium text-gray-700 dark:text-gray-300 flex items-center gap-1.5 mb-2">
            <Mail className="w-3.5 h-3.5" />
            OHIP-14 emlékeztető emailek
          </p>
          <ul className="space-y-1">
            {reminderEmailLogs.slice(0, 5).map((log, idx) => (
              <li key={`${log.sentAt}-${idx}`} className="text-[11px] flex items-start gap-1.5">
                {log.status === 'sent' ? (
                  <CheckCircle className="w-3 h-3 text-green-600 dark:text-green-300 shrink-0 mt-0.5" />
                ) : (
                  <AlertCircle className="w-3 h-3 text-red-600 dark:text-red-300 shrink-0 mt-0.5" />
                )}
                <span className={log.status === 'sent' ? 'text-gray-700 dark:text-gray-300' : 'text-red-700 dark:text-red-300'}>
                  {log.timepoint ?? '?'} — {new Date(log.sentAt).toLocaleString('hu-HU')}
                  {log.status === 'sent'
                    ? ` → ${log.recipient}`
                    : log.errorMessage
                      ? ` — ${log.errorMessage}`
                      : ' — sikertelen'}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {isPatientPortal && (
        <div className="mb-6 p-4 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 rounded-lg">
          <p className="text-sm text-amber-800 dark:text-amber-300">
            <strong>Szabály:</strong> Egy időablakban csak egyszer töltheti ki a kérdőívet. Kitöltés
            után a válaszokat és az eredményt nem tekintheti meg.
          </p>
        </div>
      )}

      {/* Timepoint selector */}
      <div className="mb-6">
        <div className="flex flex-wrap gap-2">
          {ohip14TimepointOptions.map((tp) => {
            const completed = getCompletedCount(tp.value);
            const filled = isTimepointFilled(tp.value);
            const isComplete = filled;
            const response = responses[tp.value];
            const availability = getAvailability(tp.value);
            const isAllowed = availability.allowed;
            const isLocked = !isPatientPortal && !!response?.lockedAt;
            const canSelect = (filled || (isAllowed && !isLocked))
              && (!draftTimepoint || draftTimepoint === tp.value);

            return (
              <button
                key={tp.value}
                type="button"
                onClick={() => canSelect && setActiveTimepoint(tp.value)}
                disabled={!canSelect}
                className={`px-4 py-2 rounded-lg border transition-colors ${
                  !canSelect
                    ? 'bg-gray-100 dark:bg-gray-800 text-gray-400 dark:text-gray-500 border-gray-200 dark:border-gray-800 cursor-not-allowed'
                    : activeTimepoint === tp.value
                      ? 'bg-medical-primary text-white border-medical-primary'
                      : isComplete
                        ? 'bg-green-50 dark:bg-green-950/40 text-green-700 dark:text-green-300 border-green-300 dark:border-green-700 hover:bg-green-100 dark:hover:bg-green-900/40'
                        : 'bg-gray-50 dark:bg-gray-800/60 text-gray-700 dark:text-gray-300 border-gray-300 dark:border-gray-700 hover:bg-gray-100 dark:hover:bg-gray-700'
                }`}
                title={
                  filled && !isPatientPortal
                    ? `Kitöltve${
                        response?.completedAt
                          ? ` – ${new Date(response.completedAt).toLocaleString('hu-HU')}`
                          : ''
                      }`
                    : !isAllowed
                      ? (availability.reason ?? '')
                      : isLocked
                        ? 'Ez a kérdőív le van zárva'
                        : undefined
                }
              >
                <div className="flex items-center gap-2">
                  <span className="font-medium">{tp.label}</span>
                  {isComplete && <span className="text-xs font-medium text-green-700 dark:text-green-300">kitöltve</span>}
                  {!canSelect && !filled && <Lock className="w-4 h-4" />}
                  {isComplete && (
                    <CheckCircle className="w-4 h-4" />
                  )}
                  {completed > 0 && !filled && isAllowed && (
                    <span className="text-xs">({completed}/14)</span>
                  )}
                </div>
                <div className="text-xs mt-1">{tp.description}</div>
              </button>
            );
          })}
        </div>

        {/* Time-window info for active or hovered timepoint */}
        {activeTimepoint && activeTimepoint !== 'T0' && (() => {
          const avail = getAvailability(activeTimepoint);
          if (avail.opensAt && avail.closesAt) {
            return (
              <div className="mt-2 flex items-center gap-1.5 text-sm text-gray-600 dark:text-gray-400">
                <CalendarClock className="w-4 h-4" />
                <span>
                  Kitöltési időablak: {formatWindowDate(avail.opensAt)} – {formatWindowDate(avail.closesAt)}
                </span>
              </div>
            );
          }
          return null;
        })()}

        {deliveryDate && (
          <p className="text-sm text-gray-600 dark:text-gray-400 mt-2">
            Átadás dátuma: <strong>{formatWindowDate(deliveryDate)}</strong>
          </p>
        )}
        {currentStageCode && (
          <p className="text-sm text-gray-600 dark:text-gray-400 mt-1">
            OHIP stádium: <strong>{currentStageCode}</strong>
          </p>
        )}
        {!currentStageCode && (
          <p className="text-sm text-gray-500 dark:text-gray-400 mt-2">
            Nincs stádium beállítva. T0 kitölthető a protetikai fázis megkezdéséig.
          </p>
        )}
      </div>

      {/* Questions for active timepoint */}
      {activeTimepoint && (
        <div className="space-y-6">
          {isCurrentTimepointCompleted ? (
            <div className="p-6 bg-gray-50 dark:bg-gray-800/60 border border-gray-200 dark:border-gray-800 rounded-lg text-center">
              <CheckCircle className="w-12 h-12 text-green-600 dark:text-green-300 mx-auto mb-3" />
              <p className="text-gray-700 dark:text-gray-300 font-medium">
                A jelenlegi időablakhoz tartozó kérdőív már kitöltve.
              </p>
              <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
                A válaszokat és az eredményt a szabályok szerint nem tekintheti meg.
              </p>
            </div>
          ) : (
            <>
          <div className="flex items-center justify-between">
            <h5 className="text-base font-semibold text-gray-900 dark:text-gray-100">
              {ohip14TimepointOptions.find((tp) => tp.value === activeTimepoint)?.label} –{' '}
              {ohip14TimepointOptions.find((tp) => tp.value === activeTimepoint)?.description}
            </h5>
            {responses[activeTimepoint]?.lockedAt && (
              <span className="text-xs text-gray-500 dark:text-gray-400 flex items-center gap-1">
                <AlertCircle className="w-4 h-4" />
                Lezárva
              </span>
            )}
          </div>

          {/* Progress bar */}
          <div className="mb-4">
            <div className="flex items-center justify-between mb-2">
              <span className="text-sm text-gray-600 dark:text-gray-400">
                Megválaszolva: {getCompletedCount(activeTimepoint)} / 14 kérdés
              </span>
              <span className="text-sm font-medium text-gray-900 dark:text-gray-100">
                {Math.round((getCompletedCount(activeTimepoint) / 14) * 100)}%
              </span>
            </div>
            <div className="w-full bg-gray-200 dark:bg-gray-700 rounded-full h-2">
              <div
                className="bg-medical-primary h-2 rounded-full transition-all duration-300"
                style={{
                  width: `${(getCompletedCount(activeTimepoint) / 14) * 100}%`,
                }}
              ></div>
            </div>
          </div>

          {isPatientPortal && getCompletedCount(activeTimepoint) > 0 && (
            <p role="status" className="text-sm text-amber-800 dark:text-amber-300">
              {saving ? 'OHIP-14 mentése…' : 'A válaszait még nem küldte be. Ellenőrzés után nyomja meg az „OHIP-14 mentése” gombot.'}
            </p>
          )}
          {draftTimepoint === activeTimepoint && (
            <p role="status" className="text-sm text-amber-800 dark:text-amber-300">
              {saving ? 'OHIP-14 mentése…' : 'Az OHIP-14 válaszai még nincsenek mentve. A kérdőívet az „OHIP-14 mentése” gombbal külön mentse.'}
            </p>
          )}

          {/* Kitöltési mód váltó (csak portál) */}
          {isPatientPortal && !isViewOnly && (
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setStepMode(m => !m)}
                className="text-sm text-medical-primary underline hover:no-underline"
              >
                {stepMode ? 'Minden kérdés egy oldalon' : 'Kérdésenkénti kitöltés'}
              </button>
            </div>
          )}

          {/* Léptetett mód: egy kérdés / képernyő, nagy válaszgombokkal */}
          {isPatientPortal && stepMode ? (() => {
            const question = ohip14Questions[stepIndex];
            const value = getQuestionValue(activeTimepoint, question.id);
            const response = responses[activeTimepoint];
            const isLocked = !!response?.lockedAt;
            const isAllowed = getAvailability(activeTimepoint).allowed;
            const canEditAnswers =
              isAllowed && !saving && !isTimepointFilled(activeTimepoint) && !isViewOnly && !isLocked;
            const isLast = stepIndex === ohip14Questions.length - 1;

            return (
              <div className="rounded-xl border border-gray-200 dark:border-gray-800 p-4 sm:p-6">
                <p className="text-sm text-gray-500 dark:text-gray-400 mb-2">
                  Kérdés {stepIndex + 1} / {ohip14Questions.length}
                </p>
                <p className="text-lg font-semibold text-gray-900 dark:text-gray-100 mb-4">
                  {question.questionNumber}. {question.question}
                </p>
                <div className="flex flex-col gap-2" role="radiogroup" aria-label={`${question.questionNumber}. kérdés válaszai`}>
                  {ohip14ResponseValueOptions.map(option => (
                    <button
                      key={option.value}
                      type="button"
                      role="radio"
                      aria-checked={value === option.value}
                      onClick={() => {
                        if (!canEditAnswers) return;
                        handleResponseChange(activeTimepoint, question.id, option.value);
                        // Automatikus továbblépés — az idős felhasználónak
                        // eggyel kevesebb gombnyomás kérdésenként.
                        if (!isLast) {
                          cancelStepAdvance();
                          stepAdvanceTimerRef.current = window.setTimeout(
                            () => setStepIndex(i => i === stepIndex ? i + 1 : i),
                            300
                          );
                        }
                      }}
                      disabled={!canEditAnswers}
                      className={`w-full text-left px-4 py-3 rounded-lg text-base font-medium transition-colors ${
                        value === option.value
                          ? 'bg-medical-primary text-white'
                          : 'bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-700'
                      } ${!canEditAnswers ? 'opacity-50 cursor-not-allowed' : ''}`}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
                <div className="flex items-center justify-between mt-6">
                  <button
                    type="button"
                    onClick={() => { cancelStepAdvance(); setStepIndex(i => Math.max(i - 1, 0)); }}
                    disabled={stepIndex === 0}
                    className="btn-secondary text-sm px-4 py-2 disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    ← Előző
                  </button>
                  <button
                    type="button"
                    onClick={() => { cancelStepAdvance(); setStepIndex(i => Math.min(i + 1, ohip14Questions.length - 1)); }}
                    disabled={isLast}
                    className="btn-secondary text-sm px-4 py-2 disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    Következő →
                  </button>
                </div>
              </div>
            );
          })() : ohip14Questions.map((question) => {
            const value = getQuestionValue(activeTimepoint, question.id);
            const response = responses[activeTimepoint];
            const isLocked = !!response?.lockedAt;
            const isAllowed = getAvailability(activeTimepoint).allowed;
            const canEditAnswers =
              isAllowed && !saving && !isTimepointFilled(activeTimepoint) && !isViewOnly && !isLocked;

            return (
              <div key={question.id} className="border-b border-gray-100 dark:border-gray-800 pb-4 last:border-b-0">
                <label className="block text-sm font-medium text-gray-900 dark:text-gray-100 mb-2">
                  {question.questionNumber}. {question.question}
                  {!isPatientPortal && (
                    <span className="text-xs text-gray-500 dark:text-gray-400 ml-2">
                      ({question.dimensionHungarian})
                    </span>
                  )}
                </label>
                <div className="flex flex-wrap gap-2">
                  {ohip14ResponseValueOptions.map((option) => (
                    <button
                      key={option.value}
                      type="button"
                      onClick={() =>
                        !isViewOnly &&
                        !isLocked &&
                        canEditAnswers &&
                        handleResponseChange(activeTimepoint, question.id, option.value)
                      }
                      aria-pressed={value === option.value}
                      disabled={isViewOnly || isLocked || !canEditAnswers}
                      className={`px-3 py-2 rounded-md text-sm font-medium transition-colors ${
                        value === option.value
                          ? 'bg-medical-primary text-white'
                          : 'bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-700'
                      } ${isViewOnly || isLocked || !canEditAnswers ? 'opacity-50 cursor-not-allowed' : ''}`}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              </div>
            );
          })}

          {/* Total score display */}
          {responses[activeTimepoint]?.totalScore !== undefined && (
            <div className="mt-6 p-4 bg-medical-primary/10 rounded-lg border border-medical-primary/20">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm font-medium text-gray-900 dark:text-gray-100">Összpontszám:</span>
                <div className="text-right">
                  <span className="text-2xl font-bold text-medical-primary">
                    {responses[activeTimepoint]?.totalScore} / 56
                  </span>
                  {!isPatientPortal && (
                    <p className="text-sm font-medium text-medical-primary/90 mt-0.5">
                      {getOhip14ImpactBand(responses[activeTimepoint]!.totalScore!).label}
                    </p>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Save button */}
          {!isViewOnly && !isTimepointFilled(activeTimepoint) && !responses[activeTimepoint]?.lockedAt && getAvailability(activeTimepoint).allowed && (
            <div className="flex justify-end mt-6">
              <button
                type="button"
                onClick={() => handleSave(activeTimepoint)}
                disabled={saving === activeTimepoint || getCompletedCount(activeTimepoint) < 14}
                className="inline-flex items-center gap-2 px-4 py-2 bg-medical-primary text-white rounded-md hover:bg-medical-primary-dark disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                {saving === activeTimepoint ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Mentés...</span>
                  </>
                ) : (
                  <>
                    <Save className="w-4 h-4" />
                    <span>OHIP-14 mentése</span>
                  </>
                )}
              </button>
            </div>
          )}
          {!getAvailability(activeTimepoint).allowed && !isTimepointFilled(activeTimepoint) && (
            <div className="mt-6 p-4 bg-yellow-50 dark:bg-yellow-950/40 border border-yellow-200 dark:border-yellow-800 rounded-lg">
              <p className="text-sm text-yellow-800 dark:text-yellow-300">
                <strong>Figyelem:</strong>{' '}
                {getAvailability(activeTimepoint).reason}
              </p>
            </div>
          )}
          {!isPatientPortal && isTimepointFilled(activeTimepoint) && (
            <div className="mt-6 p-4 bg-green-50 dark:bg-green-950/40 border border-green-200 dark:border-green-800 rounded-lg">
              <p className="text-sm text-green-800 dark:text-green-300">
                <strong>Kitöltve</strong>
                {responses[activeTimepoint]?.completedAt
                  ? ` – ${new Date(responses[activeTimepoint]!.completedAt!).toLocaleString('hu-HU')}`
                  : ''}
                {responses[activeTimepoint]?.completedByPatient ? ' (beteg portál)' : ' (rendelő)'}
              </p>
            </div>
          )}
            </>
          )}
        </div>
      )}

      {!activeTimepoint && (
        <p className="text-gray-500 dark:text-gray-400 text-center py-8">
          {(() => {
            if (!isPatientPortal && staffEpisodeId === null) return 'A kitöltéshez előbb indítson el egy epizódot.';
            const windows = OHIP14_TIMEPOINTS.map(getAvailability);
            if (windows.some(window => window.allowed)) return 'Válassza ki a kitöltés időpontját.';
            const next = windows.find(window => window.opensAt && window.opensAt > new Date());
            if (next?.opensAt) return `A következő kérdőív megnyílik: ${formatWindowDate(next.opensAt)}.`;
            return 'Jelenleg nincs kitölthető kérdőív. A következő az átadás rögzítése után lesz elérhető.';
          })()}
        </p>
      )}
    </div>
  );
}
