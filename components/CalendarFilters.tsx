'use client';


interface CalendarFiltersProps {
  dentists: Array<{ email: string; name: string | null }>;
  selectedDentist: string | null;
  selectedStatus: string | null;
  onDentistChange: (dentist: string | null) => void;
  onStatusChange: (status: string | null) => void;
  onClear: () => void;
}

export function CalendarFilters({
  dentists,
  selectedDentist,
  selectedStatus,
  onDentistChange,
  onStatusChange,
  onClear,
}: CalendarFiltersProps) {
  return (
    <div className="flex gap-2 flex-wrap min-w-0 flex-auto">
      <select aria-label="Orvos" className="form-input min-w-0 !w-auto flex-1 max-w-full sm:max-w-[15rem]" value={selectedDentist || ''} onChange={e => onDentistChange(e.target.value || null)}>
        <option value="">Összes orvos</option>
        {selectedDentist && !dentists.some(d => d.email === selectedDentist) && <option value={selectedDentist}>{selectedDentist}</option>}
        {dentists.map(d => <option key={d.email} value={d.email}>{d.name || d.email}</option>)}
      </select>
      <select aria-label="Állapot" className="form-input min-w-0 !w-auto flex-1 max-w-full sm:max-w-[14rem]" value={selectedStatus || ''} onChange={e => onStatusChange(e.target.value || null)}>
        <option value="">Minden állapot</option>
        <option value="upcoming">Várható</option>
        <option value="completed">Teljesült</option>
        <option value="cancelled_by_doctor">Lemondva (orvos)</option>
        <option value="cancelled_by_patient">Lemondva (beteg)</option>
        <option value="no_show">Nem jelent meg</option>
        <option value="unsuccessful">Sikertelen próba</option>
      </select>
      {(selectedStatus || selectedDentist) && <button type="button" className="min-h-11 text-sm underline text-medical-primary" onClick={onClear}>Törlés</button>}
    </div>
  );
}
