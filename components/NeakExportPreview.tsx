'use client';

import { useState } from 'react';
import { Download } from 'lucide-react';
import { NeakPdfView } from './NeakPdfView';

const titles = ['Kísérőlevél', 'Kórtörténet és szakorvosi vélemény', 'Fogazati státusz', 'Kezelési terv', '150-es nyomtatvány', '152-es nyomtatvány'];

interface Props {
  files: { name: string; data: string }[];
  standalone: boolean;
  onDownload: (file?: number) => void;
  onEdit: () => void;
}

export function NeakExportPreview({ files, standalone, onDownload, onEdit }: Props) {
  const [index, setIndex] = useState(0);
  const [confirmed, setConfirmed] = useState(false);
  const item = files[index];
  const file = standalone ? 5 : index;
  return (
    <div className={standalone ? 'mx-auto grid min-w-0 max-w-3xl gap-2' : 'grid min-w-0 gap-4 lg:grid-cols-[minmax(14rem,2fr)_minmax(0,3fr)]'}>
      <div className="min-w-0 space-y-2">
        {!standalone && <select aria-label="Megjelenített irat" className="form-input min-h-11 w-full lg:hidden" value={index} onChange={event => setIndex(Number(event.target.value))}>
          {files.map((pdf, i) => <option key={pdf.name} value={i}>{titles[i]}</option>)}
        </select>}
        {!standalone && files.map((pdf, i) => <button
          key={pdf.name} type="button" aria-pressed={i === index} onClick={() => setIndex(i)}
          className={'hidden min-h-11 w-full rounded-lg lg:block px-3 py-2 text-left ' + (index === i
            ? 'bg-teal-100 font-semibold text-teal-950' : 'hover:bg-slate-100 dark:hover:bg-slate-800')}>
          {titles[i]}
        </button>)}
        <button type="button" className="min-h-11 underline" onClick={onEdit}>Összeállítás módosítása</button>
      </div>
      <NeakPdfView key={item.name} label={titles[file]} data={item.data}/>
      <div className={standalone ? "space-y-3" : "space-y-3 lg:col-span-2"}>
        <label className="flex min-h-11 items-center gap-3">
          <input type="checkbox" className="h-5 w-5 shrink-0" checked={confirmed} onChange={e => setConfirmed(e.target.checked)}/>
          Ellenőriztem az iratokat és a kiválasztott mellékleteket.
        </label>
        <div className="flex flex-wrap gap-2">
          {!standalone && <button type="button" className="btn-primary inline-flex min-h-11 items-center justify-center disabled:opacity-50" disabled={!confirmed} onClick={() => onDownload()}>
            <Download size={17} className="mr-2"/> Teljes csomag letöltése
          </button>}
          <button type="button" className="btn-secondary min-h-11 disabled:opacity-50" disabled={!confirmed} onClick={() => onDownload(file)}>
            Kijelölt PDF letöltése
          </button>
        </div>
      </div>
    </div>
  );
}
