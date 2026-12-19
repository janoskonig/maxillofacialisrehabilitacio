'use client';

import { useState, useEffect, useCallback } from 'react';
import type { PatientEpisode, StageCatalogEntry, StageSuggestion, EpisodeGetResponse } from '@/lib/types';
import { REASON_VALUES } from '@/lib/types';
import { Calendar, ArrowRight, ChevronRight, Clock, AlertTriangle, ChevronDown, ChevronUp, Plus, Loader2, Activity, CheckCircle, UserRound } from 'lucide-react';
import { format } from 'date-fns';
import { hu } from 'date-fns/locale';
import { getUnassignedLegacyPlan } from '@/lib/episode-treatment-plan';
import { stageDisplay } from '@/components/TreatmentPlanGantt/stage-display';
import { StageSuggestionModal } from './StageSuggestionModal';
import { episodeOverviewHref, resolveTreatment } from '@/lib/episode-overview';

interface EpisodeStageCardProps {
  dashboard?: boolean;
  episodeId?:string|null;
  patientId: string;
  patientName?: string | null;
  patientReason?: string | null;
  isDeceased?: boolean;
  onStageChanged?: () => void;
}

const STAGE_COLORS: Record<string, string> = {
  STAGE_0: 'bg-blue-100 text-blue-800 border-blue-200 dark:bg-blue-950/50 dark:text-blue-300 dark:border-blue-800',
  STAGE_1: 'bg-purple-100 text-purple-800 border-purple-200 dark:bg-purple-950/50 dark:text-purple-300 dark:border-purple-800',
  STAGE_2: 'bg-yellow-100 text-yellow-800 border-yellow-200 dark:bg-yellow-950/50 dark:text-yellow-300 dark:border-yellow-800',
  STAGE_3: 'bg-orange-100 text-orange-800 border-orange-200 dark:bg-orange-950/50 dark:text-orange-300 dark:border-orange-800',
  STAGE_4: 'bg-red-100 text-red-800 border-red-200 dark:bg-red-950/50 dark:text-red-300 dark:border-red-800',
  STAGE_5: 'bg-indigo-100 text-indigo-800 border-indigo-200 dark:bg-indigo-950/50 dark:text-indigo-300 dark:border-indigo-800',
  STAGE_6: 'bg-green-100 text-green-800 border-green-200 dark:bg-green-950/50 dark:text-green-300 dark:border-green-800',
  STAGE_7: 'bg-gray-100 text-gray-800 border-gray-200 dark:bg-gray-800 dark:text-gray-300 dark:border-gray-700',
};

function getStageColor(code: string): string {
  return STAGE_COLORS[code] || 'bg-gray-100 text-gray-800 border-gray-200 dark:bg-gray-800 dark:text-gray-300 dark:border-gray-700';
}

export function EpisodeStageCard(props:EpisodeStageCardProps) {
  return <TreatmentStage key={props.patientId+'-'+(props.episodeId??'')} {...props}/>;
}

function TreatmentStage({
  dashboard = false,
  episodeId,
  patientId,
  patientName,
  patientReason,
  isDeceased = false,
  onStageChanged,
}: EpisodeStageCardProps) {
  const [episodes, setEpisodes] = useState<PatientEpisode[]>([]);
  const [activeEpisode, setActiveEpisode] = useState<EpisodeGetResponse | null>(null);
  const [catalog, setCatalog] = useState<StageCatalogEntry[]>([]);
  const [enteredByStage, setEnteredByStage] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [loadError,setLoadError] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [showSuggestionModal, setShowSuggestionModal] = useState(false);

  const fetchData = useCallback(async () => {
    try {
      setLoading(true);
      setLoadError(false);
      setActiveEpisode(null);

      const epRes = await fetch(`/api/patients/${patientId}/episodes`, {
        credentials: 'include',
      });
      if (!epRes.ok) throw new Error('Kezelések betöltése sikertelen.');
      const epData = await epRes.json();
      setEpisodes(epData.episodes ?? []);

      const available:PatientEpisode[]=epData.episodes??[];
      const {episode:openEp}=resolveTreatment(episodeId?available:available.filter(e=>e.status==='open'),episodeId);
      if (openEp) {
        const detailRes = await fetch(`/api/episodes/${openEp.id}`, {
          credentials: 'include',
        });
        if (!detailRes.ok) throw new Error('Kezelés betöltése sikertelen.');
        const detailData = await detailRes.json();
        if (detailData.episode?.id !== openEp.id || (dashboard && detailData.episode.patientId !== patientId)) throw new Error('A kiválasztott kezelés nem található.');
        setActiveEpisode(detailData.episode);

        const reason = detailData.episode?.reason;
        if (reason) {
          const catUrl = `/api/stage-catalog?reason=${encodeURIComponent(reason)}`;
          const catRes = await fetch(catUrl, { credentials: 'include' });
          if (catRes.ok) {
            const catData = await catRes.json();
            setCatalog(catData.catalog ?? []);
          }
        }

        // Stádium-belépési dátumok a horizontális idővonalhoz (mikor lépett be).
        try {
          const stagesRes = await fetch(`/api/patients/${patientId}/stages`, { credentials: 'include' });
          if (stagesRes.ok) {
            const sd = await stagesRes.json();
            const epEntry = (sd.timeline?.episodes ?? []).find(
              (e: { episodeId: string }) => e.episodeId === openEp.id
            );
            const map: Record<string, string> = {};
            // `stages` desc sorrendben jön → az utolsó felülírás a legkorábbi belépés.
            for (const ev of (epEntry?.stages ?? []) as Array<{ stageCode: string; at: string }>) {
              map[ev.stageCode] = ev.at;
            }
            setEnteredByStage(map);
          }
        } catch {
          /* non-critical */
        }
      } else {
        setActiveEpisode(null);
        setEnteredByStage({});
      }
    } catch (error) {
      setLoadError(true);
      console.error('Error fetching episode data:', error);
    } finally {
      setLoading(false);
    }
  }, [patientId,episodeId,dashboard]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  const getStageLabel = (code: string): string => {
    return catalog.find((c) => c.code === code)?.labelHu || stageDisplay(code).label;
  };

  const handleSuggestionAccepted = () => {
    setShowSuggestionModal(false);
    fetchData();
    onStageChanged?.();
  };

  const handleSuggestionDismissed = () => {
    setShowSuggestionModal(false);
    fetchData();
  };

  if (loading) {
    return (
      <div className="bg-white dark:bg-gray-900 rounded-lg border border-gray-200 dark:border-gray-800 p-4 sm:p-6">
        <div className="animate-pulse">
          <div className="h-6 bg-gray-200 dark:bg-gray-700 rounded w-1/3 mb-3"></div>
          <div className="h-4 bg-gray-200 dark:bg-gray-700 rounded w-1/2"></div>
        </div>
      </div>
    );
  }

  if(loadError)return <div role="alert" className="rounded-xl border p-4 text-sm">
    Nem sikerült betölteni a kezelést. <button type="button" className="min-h-11 underline" onClick={()=>void fetchData()}>Újrapróbálás</button>
  </div>;
  if (!activeEpisode && (episodeId||episodes.filter(e=>e.status==='open').length>1)) {
    return <section className="rounded-xl border p-4">
      <h3 className="font-semibold">{episodeId?'A kiválasztott kezelés nem található.':'Több kezelés van folyamatban.'}</h3>
      <a href={episodeOverviewHref(patientId)} className="mt-1 inline-flex min-h-11 items-center gap-2 font-medium text-medical-primary underline">
        Kezelés kiválasztása <ArrowRight className="h-4 w-4"/>
      </a>
    </section>;
  }
  if (!activeEpisode) {
    if (isDeceased) {
      return (
        <div className="bg-gray-50 dark:bg-gray-900 rounded-lg border border-gray-200 dark:border-gray-800 p-4 sm:p-6">
          <div className="flex items-start gap-3">
            <CheckCircle className="w-5 h-5 text-gray-500 dark:text-gray-400 flex-shrink-0 mt-0.5" />
            <div>
              <h3 className="font-semibold text-gray-900 dark:text-gray-100">Az ellátás lezárult</h3>
              <p className="text-sm text-gray-600 dark:text-gray-400 mt-1">
                A halálozási dátum rögzítve van. Új kezelés vagy kontroll nem indítható.
              </p>
            </div>
          </div>
        </div>
      );
    }

    return (
      <div className="bg-amber-50 dark:bg-amber-950/30 rounded-lg border border-amber-200 dark:border-amber-800/60 p-4 sm:p-6">
        <div className="flex items-start gap-3">
          <AlertTriangle className="w-5 h-5 text-amber-600 dark:text-amber-400 flex-shrink-0 mt-0.5" />
          <div className="flex-1">
            <h3 className="font-semibold text-amber-900 dark:text-amber-200">Nincs aktív kezelés</h3>
            <p className="text-sm text-amber-700 dark:text-amber-300/90 mt-1">
              A közös karton kezelés indítása nélkül is szerkeszthető.
            </p>
            <a
              href={`${episodeOverviewHref(patientId)}?new=1`}
              className="btn-primary mt-3 min-h-[44px]"
            >
              <Plus className="w-4 h-4" />
              Új kezelés indítása
            </a>
          </div>
        </div>
      </div>
    );
  }

  const narratives = [
    ['Kezelési terv', getUnassignedLegacyPlan(activeEpisode)],
    ['Felső állcsont', activeEpisode.treatmentPlanUpper?.trim()],
    ['Alsó állcsont', activeEpisode.treatmentPlanLower?.trim()],
  ].filter(([, text]) => !!text);
  const stageCode = activeEpisode.currentStageCode ?? 'STAGE_0';
  const stageLabel = dashboard && !activeEpisode.currentStageCode
    ? 'Nincs rögzített stádium'
    : activeEpisode.currentStageLabel && activeEpisode.currentStageLabel !== stageCode
      ? activeEpisode.currentStageLabel : getStageLabel(stageCode);
  const suggestion = activeEpisode.stageSuggestion;
  const stageIndex = parseInt(stageCode.replace('STAGE_', ''), 10);
  const orderedStages = [...catalog].sort((a, b) => a.orderIndex - b.orderIndex);
  const currentIdx = dashboard && !activeEpisode.currentStageCode ? -1 : orderedStages.findIndex((c) => c.code === stageCode);

  return (
    <>
      <div className="bg-white dark:bg-gray-900 rounded-lg border border-gray-200 dark:border-gray-800 p-4 sm:p-6">
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2">
            <Activity className="w-5 h-5 text-medical-primary" />
            <h3 className="text-lg font-semibold text-gray-900 dark:text-gray-100">Kezelés</h3>
          </div>
          {!dashboard && <button
            type="button" aria-expanded={expanded} aria-label="Kezelés részletei"
            onClick={() => setExpanded(!expanded)}
            className="grid h-11 w-11 shrink-0 place-items-center text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200"
          >
            {expanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </button>}
        </div>

        {/* Episode hero */}
        <div className="mb-4">
          <p className="text-base font-medium text-gray-900 dark:text-gray-100">{activeEpisode.chiefComplaint}</p>
          <div className="flex items-center gap-1.5 flex-wrap mt-1.5">
            <span className="text-xs px-2 py-0.5 rounded-full bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300">
              {activeEpisode.reason}
            </span>
            {activeEpisode.treatmentTypeLabel && (
              <span className="text-xs px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 dark:bg-blue-950/50 dark:text-blue-300">
                {activeEpisode.treatmentTypeLabel}
              </span>
            )}
          </div>
        </div>

        {dashboard && narratives.length > 0 && (
          <section aria-label="Szöveges kezelési terv" className="mb-4 space-y-2 border-y border-slate-200 py-3 text-sm dark:border-slate-700">
            {narratives.map(([label, text]) => <div key={label}>
              <h4 className="font-semibold text-teal-800 dark:text-teal-200">{label}</h4>
              <p className="whitespace-pre-wrap">{text}</p>
            </div>)}
          </section>
        )}

        {/* Meta: opened + provider */}
        <div className="grid grid-cols-2 gap-3 mb-4">
          <div className="flex items-center gap-2 min-w-0">
            <Calendar className="w-4 h-4 text-gray-400 dark:text-gray-500 shrink-0" />
            <div className="min-w-0">
              <p className="text-xs text-gray-500 dark:text-gray-400 leading-none">Megnyitva</p>
              <p className="text-sm text-gray-900 dark:text-gray-100 mt-0.5 break-words">
                {format(new Date(activeEpisode.openedAt), 'yyyy. MMM d.', { locale: hu })}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 min-w-0">
            <UserRound className="w-4 h-4 text-gray-400 dark:text-gray-500 shrink-0" />
            <div className="min-w-0">
              <p className="text-xs text-gray-500 dark:text-gray-400 leading-none">Kezelőorvos</p>
              <p className="text-sm text-gray-900 dark:text-gray-100 mt-0.5 break-words">
                {activeEpisode.assignedProviderName ?? '—'}
              </p>
            </div>
          </div>
        </div>

        {/* Stage progress — horizontal timeline (mikor lépett be az egyes stádiumokba) */}
        <div className="mb-4">
          <div className="flex items-center justify-between gap-2 mb-2">
            <span className={`px-3 py-1 rounded-full text-sm font-semibold border ${getStageColor(stageCode)}`}>
              {stageLabel}
            </span>
            {orderedStages.length > 0 && currentIdx >= 0 && (
              <span className="text-xs text-gray-500 dark:text-gray-400 shrink-0 tabular-nums">
                {currentIdx + 1} / {orderedStages.length} stádium
              </span>
            )}
          </div>

          {dashboard ? (
            <ol className="divide-y divide-slate-100 text-[13px] dark:divide-slate-800">
              {orderedStages.map((stage, i) => <li key={stage.code} aria-current={i === currentIdx ? 'step' : undefined}
                className={'flex flex-wrap items-baseline justify-between gap-x-3 py-1.5 ' +
                  (i === currentIdx ? 'font-semibold text-teal-800 dark:text-teal-200' : 'text-slate-600 dark:text-slate-300')}>
                <span>{stage.labelHu}</span>
                {enteredByStage[stage.code] && <time dateTime={enteredByStage[stage.code]} className="tabular-nums">
                  {new Date(enteredByStage[stage.code]).toLocaleDateString('hu-HU', { timeZone: 'Europe/Budapest' })}
                </time>}
              </li>)}
            </ol>
          ) : orderedStages.length > 0 ? (
            <div className="overflow-x-auto -mx-1 px-1 pb-1">
              <div className="flex items-start min-w-max pt-1">
                {orderedStages.map((cat, i) => {
                  const isCurrent = i === currentIdx;
                  const isPast = currentIdx >= 0 && i < currentIdx;
                  const entered = enteredByStage[cat.code];
                  const isLast = i === orderedStages.length - 1;
                  return (
                    <div key={cat.code} className="flex flex-col items-center" style={{ width: 90 }}>
                      <div className="flex items-center w-full h-4">
                        <div
                          className={`h-0.5 flex-1 ${
                            i === 0 ? 'opacity-0' : isPast || isCurrent ? 'bg-medical-primary' : 'bg-gray-200 dark:bg-gray-700'
                          }`}
                        />
                        <div
                          className={`w-3.5 h-3.5 rounded-full shrink-0 border-2 ${
                            isCurrent
                              ? 'bg-white dark:bg-gray-900 border-medical-primary ring-2 ring-medical-primary/30'
                              : isPast
                                ? 'bg-medical-primary border-medical-primary'
                                : 'bg-white dark:bg-gray-900 border-gray-300 dark:border-gray-600'
                          }`}
                          title={cat.labelHu}
                        />
                        {isLast ? (
                          <div className="flex-1 flex items-center">
                            <ChevronRight
                              className={`w-4 h-4 -ml-0.5 ${isPast || isCurrent ? 'text-medical-primary' : 'text-gray-300'}`}
                            />
                          </div>
                        ) : (
                          <div className={`h-0.5 flex-1 ${isPast ? 'bg-medical-primary' : 'bg-gray-200 dark:bg-gray-700'}`} />
                        )}
                      </div>
                      <p
                        className={`mt-1.5 text-center text-xs leading-tight px-0.5 ${
                          isCurrent ? 'font-semibold text-gray-900 dark:text-gray-100' : isPast ? 'text-gray-600 dark:text-gray-400' : 'text-gray-400 dark:text-gray-500'
                        }`}
                      >
                        {cat.labelHu}
                      </p>
                      <p className="mt-0.5 text-center text-xs text-gray-400 dark:text-gray-500 h-3">
                        {entered ? format(new Date(entered), 'MMM d.', { locale: hu }) : ''}
                      </p>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="flex justify-between text-xs text-gray-400 dark:text-gray-500 mt-1 px-0.5">
              <span>Kezdet</span>
              <span>Gondozás</span>
            </div>
          )}
        </div>

        {/* Stage suggestion banner */}
        {suggestion && (
          <div className="mb-2 rounded-lg border border-blue-200 bg-blue-50 p-3 text-sm text-blue-900 dark:border-blue-800 dark:bg-blue-950/40 dark:text-blue-200">
            <p className="flex items-start gap-2 font-semibold">
              <CheckCircle size={16} className="mt-0.5 shrink-0" />
              Javasolt stádium · {getStageLabel(suggestion.suggestedStage)}
            </p>
            <p className="mt-1 text-[13px]">
              {suggestion.fromStage && 'Korábbi stádium · ' + getStageLabel(suggestion.fromStage) + ' · '}
              {new Date(suggestion.computedAt).toLocaleString('hu-HU', { timeZone: 'Europe/Budapest' })}
            </p>
            {!!suggestion.ruleIds?.length && <p className="text-[13px]">Szabályok · {suggestion.ruleIds.join(', ')}</p>}
            <button type="button" className="mt-1 inline-flex min-h-11 items-center gap-2 font-semibold hover:underline"
              onClick={() => setShowSuggestionModal(true)}>Döntés a javaslatról <ArrowRight size={16} /></button>
          </div>
        )}

        {/* Primary action — always visible */}
        <a
          href={episodeOverviewHref(patientId,activeEpisode?.id)}
          className="inline-flex items-center gap-1.5 mt-1 text-sm font-medium text-medical-primary hover:text-medical-primary-dark"
        >
          Kezelési terv és időpontok
          <ArrowRight className="w-3.5 h-3.5" />
        </a>

        {/* Expanded details */}
        {!dashboard && expanded && (
          <div className="mt-4 pt-4 border-t border-gray-100 dark:border-gray-800 space-y-3">
            {/* Timeline chips */}
            <div className="flex flex-wrap gap-2">
              {catalog.map((cat) => {
                const catIndex = parseInt(cat.code.replace('STAGE_', ''), 10);
                const isCurrent = cat.code === stageCode;
                const isPast = catIndex < stageIndex;
                return (
                  <span
                    key={cat.code}
                    className={`text-xs px-2 py-1 rounded-full border ${
                      isCurrent
                        ? getStageColor(cat.code) + ' font-semibold ring-2 ring-offset-1 ring-medical-primary'
                        : isPast
                        ? 'bg-gray-50 dark:bg-gray-800/60 text-gray-500 dark:text-gray-500 border-gray-200 dark:border-gray-700 line-through'
                        : 'bg-white dark:bg-gray-900 text-gray-400 dark:text-gray-500 border-gray-100 dark:border-gray-800'
                    }`}
                  >
                    {cat.labelHu}
                  </span>
                );
              })}
            </div>

          </div>
        )}
      </div>

      {showSuggestionModal && suggestion && activeEpisode && (
        <StageSuggestionModal
          episodeId={activeEpisode.id}
          suggestion={suggestion}
          stageLabel={getStageLabel(suggestion.suggestedStage)}
          fromStageLabel={suggestion.fromStage ? getStageLabel(suggestion.fromStage) : undefined}
          stageVersion={activeEpisode.stageVersion ?? 0}
          onAccepted={handleSuggestionAccepted}
          onDismissed={handleSuggestionDismissed}
          onClose={() => setShowSuggestionModal(false)}
        />
      )}
    </>
  );
}
