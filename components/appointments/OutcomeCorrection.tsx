import { correctionReasons } from '@/lib/appointment-actions';

export function OutcomeCorrection({ reason, onChange, releaseSlot }: {
  reason: string;
  onChange: (reason: string) => void;
  releaseSlot: boolean;
}) {
  return (
    <div className="space-y-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100">
      <strong>Teljesült vizit helyesbítése</strong>
      <p>A kapcsolódó munkafázis újra foglalhatóvá válhat.
        {releaseSlot ? ' Az idősáv felszabadul.' : ' Az idősáv foglalt marad.'} A változást és az indokot naplózzuk.</p>
      <label className="block">
        Helyesbítés indoka
        <select required value={reason} onChange={event => onChange(event.target.value)} className="form-input w-full">
          <option value="">Válasszon indokot…</option>
          {correctionReasons.map(value => <option key={value} value={value}>{value}</option>)}
        </select>
      </label>
    </div>
  );
}
