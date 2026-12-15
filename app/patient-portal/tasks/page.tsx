'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { PortalDocumentUpload } from '@/components/patient-portal/PortalDocumentUpload';
import { PortalLayout } from '@/components/patient-portal/PortalLayout';
import { ClipboardList, Loader2, ChevronRight, Stethoscope } from 'lucide-react';
import { format, parseISO, isValid } from 'date-fns';
import { hu } from 'date-fns/locale';

type PortalTaskItem = {
  kind: string;
  id: string;
  taskType?: string;
  title: string;
  sourceMessageId?: string;
  metadata?: { documentTag?: string };
  description?: string | null;
  href: string;
  createdAt?: string;
};

type PortalTreatmentPlanItem = {
  label: string;
  tervezettAtadasDatuma: string | null;
  elkeszult: boolean;
  detail?: string | null;
};

type PortalTreatmentPlan = {
  felso: PortalTreatmentPlanItem[];
  also: PortalTreatmentPlanItem[];
  arcotErinto: PortalTreatmentPlanItem[];
};

function formatPlanDate(isoOrDate: string | null): string | null {
  if (!isoOrDate) return null;
  const d = parseISO(isoOrDate.length > 10 ? isoOrDate : `${isoOrDate}T12:00:00`);
  if (!isValid(d)) return null;
  return format(d, 'yyyy. MMM d.', { locale: hu });
}

function TreatmentPlanBlock({
  title,
  rows,
}: {
  title: string;
  rows: PortalTreatmentPlanItem[];
}) {
  if (rows.length === 0) return null;
  return (
    <div className="mt-4 first:mt-0">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400 mb-2">{title}</h3>
      <ul className="space-y-2">
        {rows.map((row, idx) => (
          <li
            key={`${title}-${idx}`}
            className="rounded-lg border border-gray-100 dark:border-gray-800 bg-gray-50/80 dark:bg-gray-800/60 px-3 py-2.5 text-sm"
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <span className="font-medium text-gray-900 dark:text-gray-100">{row.label}</span>
              <span
                className={`shrink-0 text-xs font-medium px-2 py-0.5 rounded-full ${
                  row.elkeszult ? 'bg-emerald-100 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-300' : 'bg-amber-100 dark:bg-amber-950/50 text-amber-900 dark:text-amber-200'
                }`}
              >
                {row.elkeszult ? 'Elkészült' : 'Tervezett'}
              </span>
            </div>
            {row.detail ? <p className="text-xs text-gray-600 dark:text-gray-400 mt-1">{row.detail}</p> : null}
            {formatPlanDate(row.tervezettAtadasDatuma) ? (
              <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                Tervezett átadás: {formatPlanDate(row.tervezettAtadasDatuma)}
              </p>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function PatientPortalTasksPage() {
  const { push } = useRouter();
  const [failed, setFailed] = useState(false);
  const [ohipUnavailable, setOhipUnavailable] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [loading, setLoading] = useState(true);
  const [items, setItems] = useState<PortalTaskItem[]>([]);
  const [treatmentPlan, setTreatmentPlan] = useState<PortalTreatmentPlan | null>(null);
  const [treatmentPlanHasRows, setTreatmentPlanHasRows] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    (async () => {
      try {
        const res = await fetch('/api/patient-portal/tasks', { credentials: 'include', signal: controller.signal, cache: 'no-store' });
        if (res.status === 401) {
          push('/patient-portal');
          return;
        }
        if (!res.ok) throw new Error('fail');
        const data = await res.json();
        if (controller.signal.aborted) return;
        setFailed(false);
        setOhipUnavailable(data.ohipStatusKnown === false);
        setItems(data.items || []);
        if (data.treatmentPlan && typeof data.treatmentPlan === 'object') {
          setTreatmentPlan(data.treatmentPlan as PortalTreatmentPlan);
        } else {
          setTreatmentPlan(null);
        }
        setTreatmentPlanHasRows(Boolean(data.treatmentPlanHasRows));
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    })();
    return () => controller.abort();
  }, [push, attempt]);

  return (
    <PortalLayout ohipPending={!failed && !ohipUnavailable && items.some(item => item.taskType === 'ohip14')}>
      <div className="max-w-2xl mx-auto">
        <h1 className="text-xl font-bold text-gray-900 dark:text-gray-100 mb-2">Feladataim</h1>
        <p className="text-sm text-gray-600 dark:text-gray-400 mb-6">
          Dokumentumkérések, kezelési terv és egyéb teendők egy helyen.
        </p>

        {failed && (
          <div className="card p-4 mb-4" role="alert">
            A feladatok és a kezelési terv betöltése nem sikerült.
            {(items.length > 0 || treatmentPlanHasRows) && ' A megjelenített adatok elavultak lehetnek.'}
            <button type="button" className="btn-secondary ml-2" onClick={() => setAttempt(n => n + 1)}>Újrapróbálás</button>
          </div>
        )}
        {!failed && ohipUnavailable && (
          <div className="card p-4 mb-4" role="alert">
            Az OHIP-14 kérdőív állapotát nem sikerült ellenőrizni.
            <button type="button" className="btn-secondary ml-2" onClick={() => setAttempt(n => n + 1)}>Újrapróbálás</button>
          </div>
        )}
        {loading ? (
          <div className="flex items-center gap-2 text-gray-500 dark:text-gray-400 py-8">
            <Loader2 className="w-6 h-6 animate-spin" />
            Betöltés...
          </div>
        ) : (
          <div className="space-y-6">
            {(!failed || treatmentPlanHasRows) && <section className="card p-4 sm:p-5" aria-labelledby="portal-treatment-plan-heading">
              <div className="flex items-start gap-3">
                <Stethoscope className="w-5 h-5 text-medical-primary flex-shrink-0 mt-0.5" aria-hidden />
                <div className="min-w-0 flex-1">
                  <h2 id="portal-treatment-plan-heading" className="text-base font-semibold text-gray-900 dark:text-gray-100">
                    Kezelési tervem
                  </h2>
                  {!treatmentPlanHasRows ? (
                    <p className="text-sm text-gray-600 dark:text-gray-400 mt-2">
                      A kezelőcsapat által rögzített kezelési terv tételei itt jelennek meg. Jelenleg nincs
                      megjeleníthető tétel.
                    </p>
                  ) : (
                    <>
                      <TreatmentPlanBlock title="Felső állcsont" rows={treatmentPlan?.felso ?? []} />
                      <TreatmentPlanBlock title="Alsó állcsont" rows={treatmentPlan?.also ?? []} />
                      <TreatmentPlanBlock title="Arcot érintő ellátás" rows={treatmentPlan?.arcotErinto ?? []} />
                    </>
                  )}
                </div>
              </div>
            </section>}

            {items.length === 0 ? !failed && !ohipUnavailable && (
              <div className="card p-8 text-center text-gray-600 dark:text-gray-400">
                <ClipboardList className="w-12 h-12 mx-auto mb-3 text-gray-300 dark:text-gray-600" />
                Jelenleg nincs nyitott feladat.
              </div>
            ) : (
              <ul className="space-y-2">
                {items.map((item) => (
                  <li key={item.id}>
                    {item.taskType === 'document_upload' && item.sourceMessageId ? (
                      <div id={`document-${item.id}`} className="scroll-mt-24">
                        <PortalDocumentUpload
                          title={item.title}
                          description={item.description || ''}
                          tag={item.metadata?.documentTag || 'egyeb'}
                          icon={<ClipboardList className="w-5 h-5" />}
                          sourceMessageId={item.sourceMessageId}
                          onUploaded={() => {
                            setItems(current => current.filter(task => task.id !== item.id));
                            setAttempt(n => n + 1);
                          }}
                        />
                      </div>
                    ) : <Link
                      href={item.href}
                      className="card p-4 flex items-center gap-3 hover:border-medical-primary/40 transition-colors"
                    >
                      <ClipboardList className="w-5 h-5 text-medical-primary flex-shrink-0" />
                      <div className="flex-1 min-w-0 text-left">
                        <p className="font-medium text-gray-900 dark:text-gray-100">{item.title}</p>
                        {item.description && (
                          <p className="text-sm text-gray-600 dark:text-gray-400 mt-0.5 line-clamp-2">{item.description}</p>
                        )}
                      </div>
                      <ChevronRight className="w-5 h-5 text-gray-400 dark:text-gray-500 flex-shrink-0" />
                    </Link>}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </PortalLayout>
  );
}
