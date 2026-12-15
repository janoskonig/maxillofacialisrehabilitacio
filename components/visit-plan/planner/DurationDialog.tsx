import { useState } from 'react';
import { Check } from 'lucide-react';
import { dateLabel, shorterThanPlanned, slotHours, type PlannerSlot, type PlannerVisit } from './model';
import { PlannerDialog } from './PlannerDialog';

type Props = {
  visit: PlannerVisit;
  slot: PlannerSlot;
  onSave: () => Promise<void>;
  onClose: () => void;
  stale: boolean;
};

export function DurationDialog({ visit, slot, onSave, onClose, stale }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const shorter = shorterThanPlanned(slot, visit);
  const disabled = busy || stale || !shorter;

  async function save() {
    if (disabled) return;
    setBusy(true);
    setError('');
    try {
      await onSave();
      onClose();
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : 'Az időtartam mentése nem sikerült.');
      setBusy(false);
    }
  }

  return <PlannerDialog title="Tervezett időtartam módosítása" onClose={onClose} busy={busy}>
    <p className="vp-kicker">{visit.title}</p>
    {shorter && <h3>{visit.minutes} perc → {slot.durationMinutes} perc</h3>}
    <div className="vp-check-date">
      <strong>{dateLabel(slot.startTime, true)}</strong>
      <strong>{slotHours(slot, visit)}</strong>
    </div>
    <p>Csak akkor rövidítsd le az alkalmat, ha ennyi idő elég a kezelésre. A mentés csak a kezelési tervet módosítja. Az időpontot külön kell lefoglalnod.</p>
    {!busy && (error || stale || !shorter) &&
      <p role="alert" className="vp-notice">{error || 'A terv vagy az időpont megváltozott. Válassz újra időpontot.'}</p>}
    <div className="vp-dialog-actions">
      <button type="button" className="vp-secondary" disabled={busy} onClick={onClose}>Mégse</button>
      <button type="button" className="vp-primary" disabled={disabled} onClick={save}>
        <Check />{busy ? 'Mentés…' : 'Időtartam mentése'}
      </button>
    </div>
  </PlannerDialog>;
}
