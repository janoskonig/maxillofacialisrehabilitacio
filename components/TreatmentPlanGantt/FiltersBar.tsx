'use client';

import { useEffect, useState } from 'react';
import type { EpisodeStatusFilter, ZoomPreset, ProviderOption } from './types';
import { ZOOM_LABELS } from './constants';

export interface FiltersBarProps {
  status: EpisodeStatusFilter;
  onStatus: (v: EpisodeStatusFilter) => void;
  providerId: string;
  onProviderId: (id: string) => void;
  searchInput: string;
  onSearchInput: (v: string) => void;
  treatmentType: string;
  onTreatmentType: (v: string) => void;
  treatmentTypeOptions: string[];
  attentionOnly: boolean;
  onAttentionOnly: (v: boolean) => void;
  zoom: ZoomPreset;
  onZoom: (z: ZoomPreset) => void;
}

export function FiltersBar({
  status,
  onStatus,
  providerId,
  onProviderId,
  searchInput,
  onSearchInput,
  treatmentType,
  onTreatmentType,
  treatmentTypeOptions,
  attentionOnly,
  onAttentionOnly,
  zoom,
  onZoom,
}: FiltersBarProps) {
  const [providers, setProviders] = useState<ProviderOption[]>([]);
  const [provLoading, setProvLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/staff/assignable-providers', { credentials: 'include' });
        if (!res.ok) throw new Error('providers');
        const data = await res.json();
        if (!cancelled) setProviders(data.providers ?? []);
      } catch {
        if (!cancelled) setProviders([]);
      } finally {
        if (!cancelled) setProvLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="tg-filters">
      <label>Betegnév
        <input type="search" value={searchInput} onChange={(e) => onSearchInput(e.target.value)}
          placeholder="Keresés név szerint…" />
      </label>
      <label>Epizód
        <select value={status} onChange={(e) => onStatus(e.target.value as EpisodeStatusFilter)}>
          <option value="open">Nyitott</option>
          <option value="closed">Lezárt</option>
          <option value="all">Összes</option>
        </select>
      </label>
      <label>Orvos
        <select value={providerId} onChange={(e) => onProviderId(e.target.value)} disabled={provLoading}>
          <option value="">Minden orvos</option>
          {providers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </label>
      <label>Kezelés típusa
        <select value={treatmentType} onChange={(e) => onTreatmentType(e.target.value)}>
          <option value="">Mind</option>
          {treatmentTypeOptions.map((t) => <option key={t} value={t}>{t}</option>)}
        </select>
      </label>
      <label>Időablak
        <select value={zoom} onChange={(e) => onZoom(e.target.value as ZoomPreset)}>
          {(['14d', '30d', '90d', 'auto'] as ZoomPreset[]).map((z) =>
            <option key={z} value={z}>{ZOOM_LABELS[z]}</option>)}
        </select>
      </label>
      <label className="tg-attention">
        <input type="checkbox" checked={attentionOnly} onChange={(e) => onAttentionOnly(e.target.checked)} />
        Csak a 7 napon belül esedékes vagy lejárt tervű kezelések
      </label>
    </div>
  );
}
