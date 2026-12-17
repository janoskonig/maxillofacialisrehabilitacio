'use client';

import { useState } from 'react';
import type { listSourceReviews } from '@/lib/episode-source-ledger/service';

type Data = Awaited<ReturnType<typeof listSourceReviews>>;
type Props = { patientId: string; episodeId?: string | null };
const labels: Record<string, string> = {
  patient_anamnesis: 'Korábbi anamnézis',
  patient_referral: 'Korábbi beutaló',
  patient_treatment_plans: 'Korábbi kezelési terv',
  patient_dental_status: 'Korábbi fogazati státusz',
  patient_chart_revisions: 'Kartonváltozat',
  patient_documents: 'Dokumentum',
  clinical_document_packages: 'Kiadott csomag',
  ohip14_responses: 'OHIP-14 válasz',
  prostheses: 'Fogpótlás',
  appointments: 'Időpont',
  patient_episodes: 'Kezelési epizód',
  dental_status_snapshots: 'Fogazati állapot',
  prosthesis_repair_cases: 'Javítás',
};
const status: Record<string, string> = {
  review: 'Ellenőrzendő',
  retained: 'Korábbi karton · epizód nem ismert',
  linked: 'Kapcsolva',
  separate: 'Külön maradt',
  deferred: 'Későbbre halasztva',
};

export function EpisodeSourceReview(props: Props) {
  return <Review key={props.patientId} {...props} />;
}

function Review({ patientId, episodeId }: Props) {
  const [data, setData] = useState<Data>();
  const [sourceId, setSourceId] = useState('');
  const [target, setTarget] = useState('');
  const [reason, setReason] = useState('');
  const [choice, setChoice] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [requestKey, setKey] = useState('');
  const endpoint = `/api/patients/${patientId}/episode-source-review`;
  const item = data?.items.find((i) => i.id === sourceId);
  const allowedEpisode = item?.original_episode_id ?? item?.review_episode_id;
  const options = data?.episodes.filter((ep) => !allowedEpisode || ep.id === allowedEpisode);
  const reset = (id = '') => {
    setSourceId(id);
    setReason('');
    setTarget('');
    setChoice('');
    setMessage('');
    setKey(crypto.randomUUID());
  };
  async function load(save: boolean) {
    setBusy(true);
    setMessage('');
    try {
      if (save && item) {
        const response = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sourceId: item.id,
            expectedDecisionId: item.decisionId,
            requestKey,
            decision: choice,
            episodeId: choice === 'linked' ? target : null,
            reason,
          }),
        });
        if (!response.ok) throw new Error((await response.json()).error || 'A döntés nem rögzíthető.');
        reset();
      }
      const result = await fetch(endpoint, { cache: 'no-store' });
      if (!result.ok)
        throw new Error(
          save ? 'A döntés mentve. A lista frissítése nem sikerült.' : 'A lista nem érhető el.',
        );
      setData(await result.json());
      if (save) setMessage('A döntés bekerült a jegyzékbe.');
    } catch (e) {
      setMessage(e instanceof Error ? e.message : 'Sikertelen egyeztetés.');
    } finally {
      setBusy(false);
    }
  }
  const input = 'mt-1 block w-full min-w-0 rounded-lg border p-2 dark:bg-slate-950';
  return (
    <details
      className="rounded-xl border p-4 text-sm dark:border-slate-700"
      onToggle={(event) => {
        if (event.currentTarget.open && !data && !busy) void load(false);
      }}
    >
      <summary className="cursor-pointer font-semibold">Korábbi kartonadatok egyeztetése</summary>
      <p className="my-3 text-slate-600 dark:text-slate-300">
        A döntés csak hivatkozást rögzít. Az eredeti lelet, időpont és utánkövetés változatlan marad.
      </p>
      {!data?.items.length && !busy && data && <p>Nincs egyeztethető tétel az aktuális leltárban.</p>}
      {!!data?.items.length && (
        <fieldset disabled={busy} className="grid min-w-0 gap-4 sm:grid-cols-2">
          <div className="min-w-0">
            <label>
              Forrás
              <select className={input} value={sourceId} onChange={(e) => reset(e.target.value)}>
                <option value="">Válasszon tételt ({data.items.length})</option>
                {data.items.map((s, i) => (
                  <option key={s.id} value={s.id}>
                    {i + 1}. {labels[s.source_table] ?? s.source_table} ·{' '}
                    {s.field_path || s.preview || s.source_time?.slice(0, 10)} · {status[s.decision]}
                  </option>
                ))}
              </select>
            </label>
            {item && (
              <div className="mt-3 space-y-2 break-words rounded-lg bg-slate-50 p-3 dark:bg-slate-900">
                <strong>{status[item.decision]}</strong>
                <p>{item.preview || item.field_path || labels[item.source_table]}</p>
                {item.issue === 'appointment_phase_unassigned' && (
                  <p>
                    Az időpontnál nincs megadva epizód. A hozzá tartozó munkafázis alapján egyetlen epizód
                    választható. Ellenőrizze a kapcsolatot a döntés előtt.
                  </p>
                )}
                <p className="text-xs">
                  {item.source_time?.slice(0, 10)} · {item.source_key}
                </p>
                {item.episodeId && <p>{data.episodes.find((e) => e.id === item.episodeId)?.title}</p>}
                {item.reason && <p>{item.reason}</p>}
              </div>
            )}
          </div>
          {item && (
            <div className="min-w-0 space-y-3">
              <label className="block">
                Döntés
                <select value={choice} onChange={(e) => setChoice(e.target.value)} className={input}>
                  <option value="">Válasszon műveletet</option>
                  <option value="linked">Kapcsolás epizódhoz</option>
                  <option value="separate">Külön hagyom</option>
                  <option value="deferred">Későbbre halasztom</option>
                </select>
              </label>
              {choice === 'linked' && (
                <label className="block">
                  Célepizód
                  <select className={input} value={target} onChange={(e) => setTarget(e.target.value)}>
                    <option value="">Válasszon epizódot</option>
                    {options?.map((ep) => (
                      <option value={ep.id} key={ep.id}>
                        {ep.day} · {ep.title} {ep.id === episodeId ? '(megnyitva)' : ''}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label className="block">
                Indoklás
                <textarea
                  maxLength={1000}
                  className={input}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                />
              </label>
              <button
                type="button"
                className="btn-primary disabled:opacity-50"
                onClick={() => void load(true)}
                disabled={!reason.trim() || !choice || (choice === 'linked' && !target)}
              >
                Döntés rögzítése
              </button>
            </div>
          )}
        </fieldset>
      )}
      {busy && <p role="status">Egyeztetés folyamatban…</p>}
      {message && (
        <p className="mt-3" role="status">
          {message}
        </p>
      )}
      {!busy && (
        <button
          className="mt-3 underline"
          type="button"
          onClick={() => {
            reset();
            void load(false);
          }}
        >
          Lista frissítése
        </button>
      )}
    </details>
  );
}
