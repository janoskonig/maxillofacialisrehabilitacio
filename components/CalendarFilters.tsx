'use client';

import { Filter, X } from 'lucide-react';
import { useState } from 'react';
import { useModalA11y } from '@/hooks/useModalA11y';
import { calendarStatuses } from '@/lib/calendar-view';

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
  const [isOpen, setIsOpen] = useState(false);
  const [dentist, setDentist] = useState(selectedDentist);
  const [status, setStatus] = useState(selectedStatus);
  const ref = useModalA11y({ active: isOpen, onClose: () => setIsOpen(false) });
  const hasActiveFilters = selectedDentist !== null || selectedStatus !== null;

  return (
    <div className="relative ml-auto">
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        onClick={() => {
          setDentist(selectedDentist);
          setStatus(selectedStatus);
          setIsOpen(true);
        }}
        className={`btn-secondary flex items-center gap-2 text-sm px-3 py-1.5 ${
          hasActiveFilters ? 'bg-blue-50 dark:bg-blue-950/40 border-blue-300 dark:border-blue-700' : ''
        }`}
      >
        <Filter className="w-3.5 h-3.5" />
        Szűrők
        {hasActiveFilters && (
          <span className="bg-blue-600 text-white text-xs rounded-full w-5 h-5 flex items-center justify-center">
            {(selectedDentist ? 1 : 0) + (selectedStatus ? 1 : 0)}
          </span>
        )}
      </button>

      {isOpen && (
        <>
          <div
            className="fixed inset-0 z-[70] bg-black/30"
            onClick={() => setIsOpen(false)}
          />
          <div ref={ref} role="dialog" aria-modal="true" aria-label="Szűrők" tabIndex={-1}
            className="fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-80 max-w-[calc(100vw-2rem)] max-h-[90dvh] overflow-y-auto bg-white dark:bg-gray-900 rounded-lg shadow-lg border border-gray-200 dark:border-gray-800 z-[71] p-4">
            <div className="flex items-center justify-between mb-4">
              <h3 className="font-semibold text-gray-900 dark:text-gray-100">Szűrők</h3>
              {hasActiveFilters && (
                <button
                  onClick={() => {
                    onClear();
                    setIsOpen(false);
                  }}
                  className="text-xs text-blue-600 dark:text-blue-400 hover:text-blue-800 dark:hover:text-blue-300 flex items-center gap-1"
                >
                  <X className="w-3 h-3" />
                  Törlés
                </button>
              )}
            </div>

            <div className="space-y-4">
              {/* Dentist Filter */}
              <div>
                <label htmlFor="calendar-dentist" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                  Fogpótlástanász
                </label>
                <select
                  id="calendar-dentist"
                  value={dentist || ''}
                  onChange={(e) => setDentist(e.target.value || null)}
                  className="form-select w-full text-sm"
                >
                  <option value="">Összes</option>
                  {dentists.map((dentist) => (
                    <option key={dentist.email} value={dentist.email}>
                      {dentist.name || dentist.email}
                    </option>
                  ))}
                </select>
              </div>

              {/* Status Filter */}
              <div>
                <label htmlFor="calendar-status" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                  Státusz
                </label>
                <select
                  id="calendar-status"
                  value={status || ''}
                  onChange={(e) => setStatus(e.target.value || null)}
                  className="form-select w-full text-sm"
                >
                  <option value="">Összes</option>
                  {calendarStatuses.map(item => (
                    <option key={item.key} value={item.key}>{item.label}</option>
                  ))}
                </select>
              </div>
            </div>

            <div className="flex gap-2 mt-4">
              <button type="button" className="btn-secondary flex-1" onClick={() => setIsOpen(false)}>Mégse</button>
              <button type="button" className="btn-primary flex-1" onClick={() => {
                onDentistChange(dentist);
                onStatusChange(status);
                setIsOpen(false);
              }}>Alkalmaz</button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
