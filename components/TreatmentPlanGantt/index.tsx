'use client';

import { useMemo, useState, useEffect, useCallback } from 'react';
import { useSearchParams, usePathname, useRouter } from 'next/navigation';
import { Calendar, Loader2, RefreshCw, Users, X } from 'lucide-react';
import type { EpisodeStatusFilter, ZoomPreset, TimelineEpisode, TimelineViewMode } from './types';
import { useTimelineData } from './useTimelineData';
import { useTimelineRange } from './useTimelineRange';
import { fallbackCounts, episodeNeedsAttention } from './episode-utils';
import { FiltersBar } from './FiltersBar';
import { ClinicTimeline } from './ClinicTimeline';
import './gantt.css';
import { EMPTY_EPISODES } from './empty-episodes';

function parseZoom(s: string | null): ZoomPreset {
  if (s === '14d' || s === '30d' || s === '90d' || s === 'auto') return s;
  // Az egyesített betegút-nézet alapból a teljes (hónapokat átfogó) stádium-
  // történetet mutatja → 'auto' tartomány az alapértelmezett.
  return 'auto';
}

function parseView(s: string | null): TimelineViewMode {
  if (s === 'stage' || s === 'steps' || s === 'merged') return s;
  return 'merged';
}

function parseStatus(s: string | null): EpisodeStatusFilter {
  if (s === 'open' || s === 'closed' || s === 'all') return s;
  return 'open';
}

export function TreatmentPlanGantt({ onOpenPlans }: {
  onOpenPlans?: (episodes: TimelineEpisode[]) => void;
} = {}) {
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();

  const mergeParams = useCallback(
    (updates: Record<string, string | null | undefined>) => {
      const n = new URLSearchParams(sp.toString());
      for (const [key, val] of Object.entries(updates)) {
        if (val === undefined || val === null || val === '') n.delete(key);
        else n.set(key, val);
      }
      router.replace(`${pathname}?${n.toString()}`, { scroll: false });
    },
    [router, pathname, sp]
  );

  const patientId = sp.get('tplan_patient') || undefined;
  const status = parseStatus(sp.get('tplan_status'));
  const setStatus = (v: EpisodeStatusFilter) => mergeParams({ tplan_status: v });

  const providerId = sp.get('tplan_pid') ?? '';
  const setProviderId = (id: string) => mergeParams({ tplan_pid: id || null });

  const zoom = parseZoom(sp.get('tplan_zoom'));
  const setZoom = (z: ZoomPreset) => mergeParams({ tplan_zoom: z });

  const viewMode = parseView(sp.get('tplan_view'));
  const setViewMode = (v: TimelineViewMode) => mergeParams({ tplan_view: v });

  const treatmentType = sp.get('tplan_type') ?? '';
  const setTreatmentType = (v: string) => mergeParams({ tplan_type: v || null });

  const attentionOnly = sp.get('tplan_attn') === '1';
  const setAttentionOnly = (v: boolean) => mergeParams({ tplan_attn: v ? '1' : null });

  const [searchInput, setSearchInput] = useState(() => sp.get('tplan_q') ?? '');
  const [searchDebounced, setSearchDebounced] = useState(() => sp.get('tplan_q') ?? '');

  useEffect(() => {
    const t = window.setTimeout(() => setSearchDebounced(searchInput.trim()), 300);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  useEffect(() => {
    const cur = sp.get('tplan_q') ?? '';
    if (cur !== searchDebounced) {
      mergeParams({ tplan_q: searchDebounced || null });
    }
  }, [searchDebounced, sp, mergeParams]);

  const [refreshTrigger, setRefreshTrigger] = useState(0);
  useEffect(() => {
    const refresh = () => setRefreshTrigger(value => value + 1);
    window.addEventListener('treatment-flow:changed', refresh);
    return () => window.removeEventListener('treatment-flow:changed', refresh);
  }, []);
  const { episodes, meta, loading, error, careError, loadMore, loadingMore, moreError } = useTimelineData({
    status,
    providerId,
    searchDebounced,
    patientId,
    refreshTrigger,
  });

  const nowMs = meta?.serverNow ? new Date(meta.serverNow).getTime() : Date.now();

  const filtered = useMemo(() => {
    let list = episodes;
    if (treatmentType) {
      list = list.filter((e) => (e.treatmentTypeLabel ?? '') === treatmentType);
    }
    if (attentionOnly) {
      list = list.filter((e) => episodeNeedsAttention(e, nowMs));
    }
    return list;
  }, [episodes, treatmentType, attentionOnly, nowMs]);

  const treatmentTypeOptions = useMemo(() => {
    const s = new Set<string>();
    for (const e of episodes) {
      if (e.treatmentTypeLabel) s.add(e.treatmentTypeLabel);
    }
    return Array.from(s).sort((a, b) => a.localeCompare(b, 'hu'));
  }, [episodes]);

  const episodesForRange = useMemo(
    () => (zoom === 'auto' ? filtered : EMPTY_EPISODES),
    [zoom, filtered]
  );

  const axis = useTimelineRange(zoom, episodesForRange, meta?.serverNow ?? null);

  // Keep the selection across name searches and pages. One patient may
  // have several open episodes, but may enter the group only once.
  const [picked, setPicked] = useState<TimelineEpisode[]>([]);
  const toggle = useCallback((episode: TimelineEpisode) => {
    setPicked(previous => {
      if (previous.some(e => e.episodeId === episode.episodeId)) {
        return previous.filter(e => e.episodeId !== episode.episodeId);
      }
      if (episode.patientDeceased || episode.status !== 'open' || previous.length >= 5 || previous.some(e => e.patientId === episode.patientId)) return previous;
      return [...previous, episode];
    });
  }, []);
  const selected = picked.map(p => episodes.find(e => e.episodeId === p.episodeId) ?? p);
  const attention = fallbackCounts(filtered, nowMs).actionNeededIn7d;
  return (
    <div className="tg">
      {patientId && <div className="tg-message">
        <span>{episodes[0]?.patientName || 'Kiválasztott beteg'} · teljes betegút</span>
        <button type="button" onClick={() => mergeParams({ tplan_patient: null })}>Minden beteg</button>
      </div>}
      {careError && <p role="alert" className="tg-message">{careError}</p>}
      <FiltersBar
        status={status}
        onStatus={setStatus}
        providerId={providerId}
        onProviderId={setProviderId}
        searchInput={searchInput}
        onSearchInput={setSearchInput}
        treatmentType={treatmentType}
        onTreatmentType={setTreatmentType}
        treatmentTypeOptions={treatmentTypeOptions}
        attentionOnly={attentionOnly}
        onAttentionOnly={setAttentionOnly}
        zoom={zoom}
        onZoom={setZoom}
      />

      <div className="tg-cohort">
        <button type="button" className="tg-chip" aria-label="Idővonal frissítése" disabled={loading || loadingMore}
          onClick={() => { setPicked([]); setRefreshTrigger(value => value + 1); }}>
          <RefreshCw size={15} aria-hidden />Frissítés
        </button>
        {onOpenPlans && <>
          <span className="tg-count" aria-live="polite"><Users size={16} aria-hidden />{selected.length} / 5 beteg</span>
          {!selected.length && <span>Jelölj ki betegenként egy nyitott kezelést.</span>}
          {selected.map(ep => <button key={ep.episodeId} type="button" className="tg-chip"
            aria-label={ep.patientName + ' eltávolítása'} onClick={() => toggle(ep)}>
            {ep.patientName}<X size={14} aria-hidden />
          </button>)}
          <button type="button" className="tg-primary" disabled={loading || !!error || !selected.length || selected.some(e => e.status !== 'open' || e.patientDeceased)}
            onClick={() => onOpenPlans(selected)}>Kijelölt tervek megnyitása</button>
        </>}
      </div>
      {loading && <div className="tg-empty" role="status"><Loader2 className="animate-spin" size={18} />
        Kezelési tervek betöltése…</div>}
      {error && <div role="alert" className="tg-message">{error}</div>}
      {!loading && !error && !filtered.length && <div className="tg-empty">
        <Calendar size={20} aria-hidden />
        {episodes.length ? 'Nincs a szűrőknek megfelelő epizód.' : 'Nincs megjeleníthető kezelési terv.'}
      </div>}
      {!loading && !error && filtered.length > 0 && (
        <ClinicTimeline episodes={filtered} meta={meta} axis={axis} viewMode={viewMode}
          onView={setViewMode} zoom={zoom} onZoom={setZoom} attention={attention}
          picked={selected} onToggle={onOpenPlans ? toggle : undefined} />
      )}
      {!loading && !error && meta?.nextOffset != null && (
        <div className="tg-message" role="status">
          <span>Betöltve {episodes.length} / {meta.matchingEpisodes} kezelés. A szűrők és a számlálók a betöltött sorokra vonatkoznak.</span>
          {moreError && <span role="alert">A további kezeléseket nem sikerült betölteni.</span>}
          <button type="button" disabled={loadingMore} onClick={loadMore}>
            {loadingMore ? 'Betöltés…' : moreError ? 'Újrapróbálás' : 'További kezelések'}
          </button>
        </div>
      )}
    </div>
  );
}
