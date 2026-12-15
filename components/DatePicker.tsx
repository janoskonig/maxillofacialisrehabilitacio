'use client';

import DatePickerLib from 'react-datepicker';
import { registerLocale } from 'react-datepicker';
import { hu } from 'date-fns/locale';
import 'react-datepicker/dist/react-datepicker.css';

// Register Hungarian locale
registerLocale('hu', hu);

interface DatePickerProps {
  id?: string;
  required?: boolean;
  selected: Date | null;
  onChange: (date: Date | null) => void;
  placeholder?: string;
  className?: string;
  disabled?: boolean;
  minDate?: Date;
  maxDate?: Date;
  isClearable?: boolean;
  dateFormat?: string;
  ariaInvalid?: boolean;
  ariaDescribedBy?: string;
}

export function DatePicker({
  id,
  required,
  selected,
  onChange,
  placeholder = 'Válasszon dátumot',
  className = 'form-input w-full',
  disabled = false,
  minDate,
  maxDate,
  isClearable = true,
  dateFormat = 'yyyy-MM-dd',
  ariaInvalid,
  ariaDescribedBy,
}: DatePickerProps) {
  // Convert string date to Date object if needed
  const selectedDate = selected instanceof Date ? selected : (selected ? new Date(selected) : null);

  return (
    <DatePickerLib
      id={id}
      required={required}
      selected={selectedDate}
      onChange={onChange}
      dateFormat={dateFormat}
      placeholderText={placeholder}
      className={className}
      disabled={disabled}
      minDate={minDate}
      maxDate={maxDate}
      locale={hu}
      isClearable={isClearable}
      ariaInvalid={ariaInvalid ? 'true' : undefined}
      ariaDescribedBy={ariaDescribedBy}
    />
  );
}





