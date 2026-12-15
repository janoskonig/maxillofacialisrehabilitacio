'use client';

import { formatDateTime } from '@/lib/dateUtils';
import DatePickerLib from 'react-datepicker';
import { registerLocale } from 'react-datepicker';
import { hu } from 'date-fns/locale';
import 'react-datepicker/dist/react-datepicker.css';

// Register Hungarian locale
registerLocale('hu', hu);

interface DateTimePickerProps {
  id?: string;
  selected: Date | null;
  onChange: (date: Date | null) => void;
  placeholder?: string;
  className?: string;
  disabled?: boolean;
  minDate?: Date;
  maxDate?: Date;
  isClearable?: boolean;
  dateFormat?: string;
  timeIntervals?: number;
  showTimeSelectOnly?: boolean;
}

export function DateTimePicker({
  id,
  selected,
  onChange,
  placeholder = 'Válasszon dátumot és időt',
  className = 'form-input w-full',
  disabled = false,
  minDate,
  maxDate,
  isClearable = true,
  dateFormat = 'yyyy-MM-dd HH:mm',
  timeIntervals = 15,
  showTimeSelectOnly = false,
}: DateTimePickerProps) {
  // Convert string date to Date object if needed
  const selectedDate = selected instanceof Date ? selected : (selected ? new Date(selected) : null);

  const showClinicTime = Intl.DateTimeFormat().resolvedOptions().timeZone !== 'Europe/Budapest';
  return (
    <>
      <DatePickerLib
        id={id}
        selected={selectedDate}
        onChange={onChange}
        showTimeSelect
        timeFormat="HH:mm"
        timeIntervals={timeIntervals}
        dateFormat={dateFormat}
        placeholderText={placeholder}
        className={className}
        disabled={disabled}
        minDate={minDate}
        maxDate={maxDate}
        locale={hu}
        isClearable={isClearable}
        showTimeSelectOnly={showTimeSelectOnly}
      />
      {showClinicTime && (
        <p role="status" className="mt-1 text-xs text-gray-600 dark:text-gray-300">
          Az időt az eszköz helyi ideje szerint adja meg.
          {selectedDate && Number.isFinite(selectedDate.getTime()) && (
            <strong className="block">Budapesti idő · {formatDateTime(selectedDate.toISOString())}</strong>
          )}
        </p>
      )}
    </>
  );
}
