'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { CalendarClock, CheckCircle2, Loader2, ShieldCheck, ShieldOff, XCircle } from 'lucide-react';

interface PlanIssue {
  /** WP-1.1 óta a validátor csak error-szintű issue-t ad. */
  level: 'error';
  code: string;
  message: string;
  workPhaseCode?: string;
}

interface SequenceViolation {
  workPhaseCode: string;
  label?: string | null;
  bookedStart: string;
  blockingWorkPhaseCode: string;
  reason: string;
  message: string;
}

interface PlanValidationResponse {
  issues: PlanIssue[];
  approvable: boolean;
  approvedAt: string | null;
  approvedBy: string | null;
  sequenceViolations?: SequenceViolation[];
}

export interface PlanValidationPanelProps {
  episodeId: string;
  /** Optional — enables the "rebook on worklist" link from sequence-violation flags. */
  patientId?: string;
  /** Changes whenever the plan steps change → triggers a re-validation. */
  signature: string;
  /** Whether the current user may approve/revoke (write roles). */
  canEdit?: boolean;
}

/**
 * WP3: surfaces treatment-plan validation issues and the "approved / ready to book"
 * state for an episode. Re-validates whenever `signature` changes (i.e. after any
 * step edit in EpisodeStepsManager).
 *
 * WP-1.1: warning-szint nincs többé — a panel csak a strukturális hibákat
 * (INVALID_POOL, INVALID_DURATION), a jóváhagyást és a sorrend-eltérést mutatja.
 * Az üres terv jelzése a terv-kártya üres-állapota (EpisodeStepsManager), a
 * hosszú időtartam a szerkesztő sor inline hintje.
 */
export function PlanValidationPanel({ episodeId, patientId, signature, canEdit = true }: PlanValidationPanelProps) {
  const [data, setData] = useState<PlanValidationResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [acting, setActing] = useState(false);

  const [error,setError] = useState('');
  const request = useRef<AbortController>();
  const load = useCallback(async () => {
    request.current?.abort();
    const current = new AbortController();
    request.current = current;
    setLoading(true);
    setError('');
    try {
      const res = await fetch(`/api/episodes/${episodeId}/plan-validation`, { signal: current.signal });
      if (!res.ok) throw new Error();
      const result = await res.json();
      if (!current.signal.aborted) setData(result);
    } catch {
      if (!current.signal.aborted) setError('Az ütemezés ellenőrzése nem sikerült.');
    } finally {
      if (!current.signal.aborted) setLoading(false);
    }
  }, [episodeId]);

  // Re-validate on mount and whenever the plan changes.
  useEffect(() => {
    void load();
    const controller = request.current;
    return () => controller?.abort();
  }, [load, signature]);

  const approve = async () => {
    setActing(true);
    try {
      const res = await fetch(`/api/episodes/${episodeId}/plan-validation`, { method: 'POST' });
      if (!res.ok) throw new Error();
      await load();
    } catch {
      setError('Az ütemezés jóváhagyását nem sikerült megerősíteni.');
    } finally {
      setActing(false);
    }
  };

  const revoke = async () => {
    setActing(true);
    try {
      const res = await fetch(`/api/episodes/${episodeId}/plan-validation`, { method: 'DELETE' });
      if (!res.ok) throw new Error();
      await load();
    } catch {
      setError('A jóváhagyás visszavonását nem sikerült megerősíteni.');
    } finally {
      setActing(false);
    }
  };

  if (error) return <div className="mb-4 rounded-lg border border-amber-300 px-3 text-sm" role="alert">
    {error} <button type="button" className="min-h-11 underline" onClick={()=>void load()}>Állapot újraellenőrzése</button>
  </div>;
  if (loading || !data) return null;

  const errors = data.issues;
  const clean = errors.length === 0;
  const approved = Boolean(data.approvedAt);

  return (
    <div className="mb-4 rounded-lg border border-gray-200 dark:border-gray-800 overflow-hidden text-sm">
      <div className="flex flex-wrap items-center justify-between gap-3 px-3 py-2 bg-gray-50 dark:bg-gray-800/60">
        <div className="flex items-center gap-2 min-w-0">
          {approved ? (
            <>
              <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-300 shrink-0" />
              <span className="font-medium text-emerald-700 dark:text-emerald-300">Ütemezés jóváhagyva</span>
              <span className="text-gray-500 dark:text-gray-400 truncate">
                {new Date(data.approvedAt as string).toLocaleString('hu-HU')}
              </span>
            </>
          ) : clean ? (
            <>
              <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-300 shrink-0" />
              <span className="font-medium text-emerald-700 dark:text-emerald-300">Az ütemezés foglalásra kész</span>
            </>
          ) : (
            <>
              <XCircle className="w-4 h-4 text-red-600 dark:text-red-300 shrink-0" />
              <span className="font-medium text-red-700 dark:text-red-300">{errors.length} hiba</span>
            </>
          )}
        </div>

        {canEdit && (
          <div className="shrink-0">
            {approved ? (
              <button
                onClick={revoke}
                disabled={acting}
                className="inline-flex items-center gap-1.5 px-2.5 min-h-11 py-1 rounded-md text-sm border border-gray-300 dark:border-gray-700 text-gray-600 dark:text-gray-400 hover:bg-white dark:hover:bg-gray-800 disabled:opacity-50"
              >
                {acting ? <Loader2 className="w-3 h-3 animate-spin" /> : <ShieldOff className="w-3 h-3" />}
                Ütemezés jóváhagyásának visszavonása
              </button>
            ) : (
              <button
                onClick={approve}
                disabled={acting || !data.approvable}
                title={data.approvable ? '' : 'Előbb javítsd a hibákat'}
                className="inline-flex items-center gap-1.5 px-2.5 min-h-11 py-1 rounded-md text-sm bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {acting ? <Loader2 className="w-3 h-3 animate-spin" /> : <ShieldCheck className="w-3 h-3" />}
                Ütemezés jóváhagyása
              </button>
            )}
          </div>
        )}
      </div>

      {errors.length > 0 && (
        <ul className="divide-y divide-gray-100 dark:divide-gray-800">
          {errors.map((issue, idx) => (
            <li key={`${issue.code}-${issue.workPhaseCode ?? idx}`} className="flex items-start gap-2 px-3 py-1.5">
              <XCircle className="w-3.5 h-3.5 text-red-500 dark:text-red-400 mt-0.5 shrink-0" />
              <span className="text-gray-700 dark:text-gray-300">{issue.message}</span>
            </li>
          ))}
        </ul>
      )}

      {(data.sequenceViolations?.length ?? 0) > 0 && (
        <div className="border-t border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40">
          <div className="flex items-center justify-between gap-2 px-3 py-1.5">
            <span className="flex items-center gap-1.5 text-amber-800 dark:text-amber-300 font-medium">
              <CalendarClock className="w-3.5 h-3.5 shrink-0" />
              Sorrend-eltérés a lefoglalt időpontokban — újrafoglalás szükséges
            </span>
            {patientId && (
              <a
                href={`/patients/${patientId}/planner?episodeId=${episodeId}&appointments=1`}
                className="shrink-0 inline-flex items-center gap-1 text-sm font-medium text-amber-800 dark:text-amber-300 underline hover:text-amber-900 dark:hover:text-amber-200"
              >
                Időpontok kezelése →
              </a>
            )}
          </div>
          <ul className="divide-y divide-amber-100 dark:divide-amber-900">
            {data.sequenceViolations!.map((v, idx) => (
              <li key={`${v.workPhaseCode}-${idx}`} className="flex items-start gap-2 px-3 py-1.5">
                <CalendarClock className="w-3.5 h-3.5 text-amber-500 dark:text-amber-400 mt-0.5 shrink-0" />
                <span className="text-gray-700 dark:text-gray-300">{v.message}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
