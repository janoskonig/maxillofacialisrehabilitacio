'use client';

import { useId, useRef, useState } from 'react';
import { Loader2, Upload, X } from 'lucide-react';
import { useToast } from '@/contexts/ToastContext';

type UploadProps = {
  title: string;
  description: string;
  tag: string;
  icon: React.ReactNode;
  onUploaded: () => void;
  uploadedDocuments?: { tags: string[] }[];
  sourceMessageId?: string;
};

export function PortalDocumentUpload({
  title, description, tag, icon, onUploaded, uploadedDocuments = [], sourceMessageId,
}: UploadProps) {
  const [open, setOpen] = useState(!tag);
  const [files, setFiles] = useState<File[]>([]);
  const [uploading, setUploading] = useState(false);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const noteId = useId();
  const { showToast } = useToast();
  const requireDescription = !tag && !sourceMessageId;
  const imagesOnly = ['op', 'foto'].includes(tag.toLowerCase());
  const count = uploadedDocuments.filter(doc => doc.tags?.includes(tag)).length;

  function selectFiles(input: HTMLInputElement) {
    const chosen = Array.from(input.files || []);
    input.value = '';
    if (!chosen.length) return;
    if (imagesOnly && chosen.some(file => !file.type.startsWith('image/'))) {
      showToast('Ehhez a dokumentumtípushoz csak képfájlok tölthetők fel.', 'error');
      return;
    }
    setFiles(chosen);
    setError('');
  }

  function reset() {
    setOpen(!tag);
    setFiles([]);
    setNote('');
    setError('');
  }

  async function upload() {
    if (uploading || !files.length || (requireDescription && !note.trim())) return;
    setUploading(true);
    const failed: File[] = [];
    let message = '';
    for (const file of files) {
      try {
        const body = new FormData();
        body.append('file', file);
        body.append('tags', JSON.stringify(tag ? [tag] : []));
        if (note.trim()) body.append('description', note.trim());
        if (sourceMessageId) body.append('sourceMessageId', sourceMessageId);
        const response = await fetch('/api/patient-portal/documents', { method: 'POST', body, credentials: 'include' });
        if (!response.ok) {
          const result = await response.json().catch(() => ({}));
          throw new Error(result.error || 'A feltöltés sikertelen.');
        }
      } catch (reason) {
        failed.push(file);
        message = reason instanceof Error && !(reason instanceof TypeError)
          ? reason.message : 'Ellenőrizze az internetkapcsolatot.';
      }
    }

    const uploaded = files.length - failed.length;
    if (failed.length) {
      setFiles(failed);
      setError(`${uploaded} fájl feltöltve, ${failed.length} fájl feltöltése sikertelen. ${message}`);
    } else {
      reset();
      showToast(sourceMessageId ? 'A kért dokumentum beérkezett.' : `${uploaded} fájl sikeresen feltöltve`, 'success');
    }
    setUploading(false);
    if (uploaded) onUploaded();
  }

  return (
    <div className="card p-4 sm:p-5">
      <div className="flex flex-wrap gap-3 items-center justify-between">
        <div className="flex items-start gap-2 min-w-0 flex-1">
          <div className="p-2 bg-blue-50 dark:bg-blue-950/40 rounded-lg text-blue-600 dark:text-blue-300">{icon}</div>
          <div className="min-w-0 break-words">
            <h3 className="text-sm sm:text-base font-semibold">{title}</h3>
            {description && <p className="text-xs sm:text-sm text-gray-600 dark:text-gray-400 mt-1">{description}</p>}
          </div>
        </div>
        {!open && (
          <button type="button" className="btn-primary mobile-touch-target flex gap-2 items-center text-sm"
            onClick={() => setOpen(true)} aria-label={`Feltöltés – ${title}`}>
            <Upload className="w-4 h-4" /> Feltöltés
          </button>
        )}
        {open && tag && (
          <button type="button" className="btn-secondary mobile-touch-target" aria-label="Feltöltés bezárása"
            onClick={reset} disabled={uploading}><X className="w-4 h-4" /></button>
        )}
      </div>
      {open && (
        <div className="mt-4 space-y-3">
          <input ref={inputRef} type="file" multiple={!sourceMessageId} disabled={uploading}
            onChange={event => selectFiles(event.currentTarget)} className="hidden"
            accept={imagesOnly ? 'image/*' : undefined} />
          <button type="button" onClick={() => inputRef.current?.click()} disabled={uploading}
            className="btn-secondary w-full mobile-touch-target text-sm">
            {files.length ? `${files.length} fájl kiválasztva` : sourceMessageId ? 'Fájl kiválasztása' : 'Fájlok kiválasztása'}
          </button>
          {files.length > 0 && (
            <>
              <ul className="text-sm max-h-32 overflow-y-auto">
                {files.map((file, index) => <li className="break-all" key={index}>{file.name}</li>)}
              </ul>
              <label className="form-label text-sm" htmlFor={noteId}>
                Dokumentum leírása {requireDescription ? '*' : '(opcionális)'}
                {files.length > 1 && ' – minden fájlhoz ugyanaz'}
              </label>
              <textarea id={noteId} value={note} onChange={event => setNote(event.target.value)}
                className="form-input w-full" rows={2} required={requireDescription} disabled={uploading} />
              {error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p>}
              <button type="button" disabled={uploading || (requireDescription && !note.trim())} onClick={upload}
                className="btn-primary w-full mobile-touch-target flex items-center justify-center gap-2 text-sm">
                {uploading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
                {uploading ? 'Feltöltés...' : error ? 'Újrapróbálás' : 'Feltöltés'} ({files.length} fájl)
              </button>
            </>
          )}
        </div>
      )}
      {count > 0 && <p className="mt-3 pt-3 border-t text-sm">Feltöltött dokumentumok: {count}</p>}
    </div>
  );
}
