'use client';

import { useEffect,useState } from 'react';
import type { PatientEpisode, ReasonType } from '@/lib/types';
import { useToast } from '@/contexts/ToastContext';
import { Plus, Loader2 } from 'lucide-react';

interface PatientEpisodeFormProps {
  patientId: string;
  patientReason?: ReasonType | null;
  onEpisodeCreated?: (episode: PatientEpisode) => void;
  /** Beágyazott mód: nincs saját kártya-keret és nyitó gomb — a szülő vezérli a láthatóságot. */
  embedded?: boolean;
  /** Beágyazott módban hívódik Mégse-re és sikeres létrehozás után. */
  onClose?: () => void;
  onStateChange?:(state:{dirty:boolean;saving:boolean})=>void;
}

export function PatientEpisodeForm({
  patientId,
  onEpisodeCreated,
  embedded = false,
  onClose,
  onStateChange,
}: PatientEpisodeFormProps) {
  const { showToast } = useToast();
  const [open, setOpen] = useState(embedded);
  const [caseTitle,setCaseTitle]=useState('');
  const [saving, setSaving] = useState(false);

  const dirty=!!caseTitle;
  useEffect(()=>{onStateChange?.({dirty,saving});},[dirty,saving,onStateChange]);
  useEffect(()=>()=>onStateChange?.({dirty:false,saving:false}),[onStateChange]);

  const submit = async () => {
    setSaving(true);
    try {
      const res = await fetch(`/api/patients/${patientId}/episodes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          caseTitle:caseTitle.trim()||null,
        }),
      });

      const data = await res.json();

      if (!res.ok) {
        throw new Error(data.message || data.error || 'Hiba a kezelés elindításakor');
      }

      showToast('A kezelés elindult.', 'success');
      setCaseTitle('');
      setOpen(embedded);
      if (embedded) onClose?.();
      onEpisodeCreated?.(data.episode);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Hiba a kezelés elindításakor', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await submit();
  };

  return (
    <div className={embedded ? '' : 'bg-white dark:bg-gray-900 rounded-lg border border-gray-200 dark:border-gray-800 p-4'}>
      {!open && !embedded ? (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="flex items-center gap-2 text-medical-primary hover:text-medical-primary-dark font-medium"
        >
          <Plus className="w-5 h-5" />
          Új kezelés indítása
        </button>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-4">
          <h4 className="font-semibold text-gray-900 dark:text-gray-100">Új kezelés</h4>
          <p className="text-sm text-gray-500 dark:text-gray-400 -mt-2">Az indokot és a panaszt a vizsgálat során adhatod meg.</p>

          <div><label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Rövid megnevezés · opcionális<input type="text" maxLength={500} value={caseTitle} onChange={e=>setCaseTitle(e.target.value)} className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-sm dark:border-gray-700 dark:bg-gray-900" placeholder="Például: felső végleges fogpótlás"/></label></div>
          <div className="flex flex-wrap gap-2">
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-2 px-4 py-2 bg-medical-primary text-white rounded-md hover:bg-medical-primary-dark disabled:opacity-50 text-sm"
            >
              {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
              Kezelés indítása
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => {
                setCaseTitle('');
                if (embedded) onClose?.();
                else setOpen(false);
              }}
              className="px-4 py-2 border border-gray-300 dark:border-gray-700 rounded-md text-sm text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800/50"
            >
              Mégse
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
