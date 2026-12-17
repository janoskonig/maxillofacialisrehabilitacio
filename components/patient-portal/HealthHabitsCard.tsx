'use client';

import { useEffect, useRef, useState } from 'react';
import { HeartPulse, Check } from 'lucide-react';
import { useToast } from '@/contexts/ToastContext';
import type { HabitAnswers, HabitEpisode } from '@/lib/portal-habits';
import { HabitSummary } from './HabitSummary';

type Profile = { legacy: HabitAnswers; episodes: HabitEpisode[]; readOnly: boolean };
const url = '/api/patient-portal/health-habits';
const episodeLabel = (episode: HabitEpisode) =>
  `Kezelés kezdete · ${episode.openedOn} · ${episode.episodeId.slice(0, 8)}`;

export function HealthHabitsCard() {
  const { showToast } = useToast();
  const [profile, setProfile] = useState<Profile | null>(null);
  const [selected, setSelected] = useState('');
  const [patch, setPatch] = useState<Partial<HabitAnswers>>({});
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  const [saving, setSaving] = useState(false);
  const [reload, setReload] = useState(0);
  const request = useRef<string | null>(null);
  const open = profile?.episodes.filter((ep) => ep.editable && !profile.readOnly) ?? [];
  const episode = open.find((ep) => ep.episodeId === selected);
  const answers = { ...episode?.answers, ...patch };
  const dirty = Object.keys(patch).length > 0;

  useEffect(() => {
    const ac = new AbortController();
    fetch(url, { credentials: 'include', cache: 'no-store', signal: ac.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error();
        const data: Profile = await res.json();
        if (ac.signal.aborted) return;
        const linked = new URLSearchParams(window.location.search).get('habitsEpisode');
        const target = !data.readOnly && data.episodes.find((ep) => ep.editable && ep.episodeId === linked);
        setSelected(target ? target.episodeId : '');
        setProfile(data);
        setError(
          linked && !target && !data.readOnly ? 'Az emlékeztetőben szereplő kezelés már nem elérhető.' : '',
        );
      })
      .catch(() => {
        if (!ac.signal.aborted) setError('Az adatokat nem sikerült betölteni.');
      });
    return () => ac.abort();
  }, [reload]);

  function reset(next: string) {
    if (dirty && !window.confirm('Elveti a még el nem mentett válaszokat?')) return false;
    setPatch({});
    setConflict(false);
    setError('');
    request.current = null;
    setSelected(next);
    return true;
  }

  function edit(changes: Partial<HabitAnswers>) {
    request.current = null;
    setPatch((old) => ({ ...old, ...changes }));
  }

  const save = async () => {
    if (!episode || saving || !dirty || conflict) return;
    setSaving(true);
    setError('');
    try {
      request.current ??= crypto.randomUUID();
      const response = await fetch(url, {
        method: 'PUT',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          episodeId: episode.episodeId,
          version: episode.version,
          requestKey: request.current,
          answers: patch,
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        setConflict([401, 403, 404, 409].includes(response.status));
        setError(data.error || 'A mentés nem sikerült.');
        return;
      }
      if (data.episode?.episodeId !== episode.episodeId) throw new Error();
      setProfile(
        (old) =>
          old && {
            ...old,
            episodes: old.episodes.map((row) => (row.episodeId === episode.episodeId ? data.episode : row)),
          },
      );
      request.current = null;
      setPatch({});
      showToast('Köszönjük! Válaszait mentettük, és kezelőorvosa ellenőrizheti őket.', 'success');
    } catch {
      setError('A mentést nem sikerült megerősíteni. Próbálja újra ugyanitt.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <section
      id="health-habits"
      tabIndex={-1}
      className="scroll-mt-28 space-y-4 rounded-lg border border-gray-200 bg-white p-4 sm:p-6 dark:border-gray-800 dark:bg-gray-900"
    >
      <h2 className="flex items-center gap-2 text-base font-semibold sm:text-lg">
        <HeartPulse className="h-5 w-5 text-medical-primary" aria-hidden="true" />
        Egészségi adataim
      </h2>
      {!profile && !error && <p role="status">Adatok betöltése…</p>}
      {profile &&
        (!open.length ? (
          <p className="text-sm">
            {profile.readOnly
              ? 'A beteg nevében csak az adatok megtekintése lehetséges.'
              : 'Új válasz aktív kezeléshez adható meg.'}
          </p>
        ) : (
          <label className="block text-sm font-medium">
            Melyik kezeléséhez adja meg a válaszokat?
            <select
              className="form-input mt-1 w-full"
              disabled={saving}
              value={selected}
              onChange={(e) => reset(e.target.value)}
            >
              <option value="">Válasszon aktív kezelést</option>
              {open.map((ep) => (
                <option key={ep.episodeId} value={ep.episodeId}>
                  {episodeLabel(ep)}
                </option>
              ))}
            </select>
          </label>
        ))}
      {episode && (
        <fieldset disabled={saving || conflict} className="min-w-0 space-y-4">
          <legend className="text-sm">
            Válaszait a kezelőorvosa ellenőrizheti. Az üresen hagyott mezőkben megmarad a korábbi válasza.
          </legend>
          {episode.submittedAt && (
            <p className="text-xs">
              Utolsó beküldés ·{' '}
              {new Date(episode.submittedAt).toLocaleString('hu-HU', { timeZone: 'Europe/Budapest' })}
            </p>
          )}
          <label className="block text-sm font-medium">
            Dohányzik? Ha igen, mennyit?
            <input
              id="habit-dohanyzas"
              value={answers.dohanyzasSzam ?? ''}
              maxLength={500}
              onChange={(e) => edit({ dohanyzasSzam: e.target.value })}
              className="form-input mt-1 w-full"
              placeholder="Például napi 10 szál vagy nem dohányzom"
            />
          </label>
          <label className="block text-sm font-medium">
            Fogyaszt alkoholt? Ha igen, milyen gyakran?
            <input
              id="habit-alkohol"
              value={answers.alkoholfogyasztas ?? ''}
              maxLength={500}
              onChange={(e) => edit({ alkoholfogyasztas: e.target.value })}
              className="form-input mt-1 w-full"
              placeholder="Például hetente vagy nem fogyasztok"
            />
          </label>
          {(['felso', 'also'] as const).map((jaw) => {
            if (episode[`${jaw}FogpotlasVan`] !== true) return null;
            const key = `${jaw}FogpotlasElegedett` as const;
            const problem = `${jaw}FogpotlasProblema` as const;
            return (
              <fieldset key={jaw}>
                <legend className="mb-2 text-sm font-medium">
                  Elégedett a{jaw === 'felso' ? ' felső' : 'z alsó'} fogpótlásával?
                </legend>
                <div className="flex flex-wrap gap-3 text-sm">
                  {[true, false].map((choice) => (
                    <label key={String(choice)} className="cursor-pointer rounded-lg border p-3">
                      <input
                        type="radio"
                        name={key}
                        className="mr-2"
                        checked={answers[key] === choice}
                        onChange={() => edit({ [key]: choice, ...(choice ? { [problem]: null } : {}) })}
                      />
                      {choice ? 'Igen, elégedett vagyok' : 'Nem vagyok elégedett'}
                    </label>
                  ))}
                </div>
                {answers[key] === false && (
                  <textarea
                    maxLength={500}
                    value={answers[problem] ?? ''}
                    onChange={(e) => edit({ [problem]: e.target.value })}
                    className="form-input mt-2 w-full"
                    rows={2}
                    placeholder="Ha szeretné, röviden írja le a problémát."
                    aria-label={
                      jaw === 'felso' ? 'Probléma a felső fogpótlással' : 'Probléma az alsó fogpótlással'
                    }
                  />
                )}
              </fieldset>
            );
          })}
          <button
            type="button"
            onClick={save}
            disabled={!dirty}
            className="btn-primary flex w-full items-center justify-center gap-2 px-5 py-2.5 disabled:opacity-60 sm:w-auto"
          >
            <Check className="h-4 w-4" aria-hidden="true" />
            {saving ? 'Mentés…' : 'Válaszaim mentése'}
          </button>
        </fieldset>
      )}
      {error && (
        <div role="alert" className="text-sm text-red-700 dark:text-red-300">
          <p>{error}</p>
          <button
            type="button"
            className="underline"
            onClick={() => {
              if (reset('')) {
                setProfile(null);
                setReload((v) => v + 1);
              }
            }}
          >
            Adatok frissítése
          </button>
        </div>
      )}
      {profile?.episodes
        .filter((ep) => ep.answers && (!ep.editable || profile.readOnly))
        .map((ep) => (
          <details key={ep.episodeId} className="border-t pt-3 text-sm">
            <summary className="cursor-pointer">{episodeLabel(ep)} · utolsó válaszok</summary>
            <HabitSummary answers={ep.answers!} />
          </details>
        ))}
      {profile && Object.values(profile.legacy).some((v) => v != null && v !== '') && (
        <details className="border-t pt-3 text-sm">
          <summary className="cursor-pointer">Korábbi kartonadatok · csak olvasható</summary>
          <HabitSummary answers={profile.legacy} />
        </details>
      )}
    </section>
  );
}
