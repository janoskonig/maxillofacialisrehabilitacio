import { type ReactNode, useEffect, useRef } from 'react';
import { X } from 'lucide-react';

export function PlannerDialog({ title, children, onClose, busy = false, printable = false, wide = false }: {
  title: string; children: ReactNode; onClose: () => void; busy?: boolean; printable?: boolean; wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog ref={ref} className={printable ? 'vp-dialog vp-print' : wide ? 'vp-dialog vp-wide' : 'vp-dialog'} aria-label={title}
    onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <div className="vp-dialog-head"><h2>{title}</h2><button type="button" className="vp-icon" disabled={busy} aria-label="Bezárás" onClick={onClose}><X /></button></div>
    {children}
  </dialog>;
}
