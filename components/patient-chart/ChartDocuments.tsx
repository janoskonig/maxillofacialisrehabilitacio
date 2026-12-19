'use client';

import { FileText, FolderOpen } from 'lucide-react';
import { RemoteDataState } from '@/components/ui/RemoteDataState';
import { useRemoteData } from '@/hooks/useRemoteData';

export type DocumentRow = {
  patientId: string;
  id: string;
  filename: string;
  uploadedAt: string;
  uploadedByName?: string | null;
  description?: string | null;
  tags?: string[] | null;
};

export function ChartDocuments({ patientId, onDocuments }: { patientId: string; onDocuments: () => void }) {
  const url = '/api/patients/' + encodeURIComponent(patientId) + '/documents';
  const query = useRemoteData<{ documents: DocumentRow[] }>(url);
  const documents = (query.data?.documents ?? []).filter(doc => doc.patientId === patientId);

  return (
    <section aria-label="Dokumentumok" className="card min-w-0 text-sm">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-base font-semibold">
          <FolderOpen size={18} className="text-teal-700 dark:text-teal-300" />
          Dokumentumok{documents.length > 0 && ' (' + documents.length + ')'}
        </h2>
        <button className="min-h-11 font-medium text-teal-800 hover:underline dark:text-teal-200"
          type="button" onClick={onDocuments}>Dokumentumok kezelése</button>
      </div>
      <RemoteDataState status={query.status} label="A dokumentumok" onRetry={query.retry}>
        {!documents.length && <p>Még nincs feltöltött dokumentum.</p>}
        <ul className="grid gap-x-5 md:grid-cols-2">
          {documents.map(doc => {
            const day = new Date(doc.uploadedAt);
            return (
              <li key={doc.id} className="min-w-0 border-t border-slate-200 py-2 dark:border-slate-700">
                <a className="flex min-h-11 items-center gap-2 font-semibold text-teal-800 underline dark:text-teal-200"
                  href={url + '/' + encodeURIComponent(doc.id) + '?inline=true'} target="_blank" rel="noreferrer">
                  <FileText size={16} className="shrink-0" />
                  {doc.filename}
                </a>
                <p className="text-slate-600 dark:text-slate-300">{[
                  Number.isFinite(day.getTime()) && day.toLocaleDateString('hu-HU', { timeZone: 'Europe/Budapest' }),
                  doc.uploadedByName, Array.isArray(doc.tags) && doc.tags.join(', '),
                ].filter(Boolean).join(' · ')}</p>
                {doc.description && <p className="mt-1 whitespace-pre-wrap">{doc.description}</p>}
              </li>
            );
          })}
        </ul>
      </RemoteDataState>
    </section>
  );
}
