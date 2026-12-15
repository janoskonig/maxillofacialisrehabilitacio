'use client';

import { X, Calendar, Clock, MapPin, User } from 'lucide-react';
import { AppointmentDateTime } from '@/components/appointments/AppointmentDateTime';
import { useModalA11y } from '@/hooks/useModalA11y';

interface TimeSlot {
  id: string;
  startTime: string;
  cim: string | null;
  teremszam: string | null;
  dentistName: string | null;
  dentistEmail: string | null;
}

interface BookingModalProps {
  timeSlot: TimeSlot;
  onConfirm: () => void;
  onCancel: () => void;
  loading?: boolean;
}

export function BookingModal({ timeSlot, onConfirm, onCancel, loading = false }: BookingModalProps) {
  const modalRef = useModalA11y({ onClose: loading ? undefined : onCancel });
  const DEFAULT_CIM = '1088 Budapest, Szentkirályi utca 47';
  const displayCim = timeSlot.cim || DEFAULT_CIM;

  return (
    <div role="dialog" aria-modal="true" aria-labelledby="booking-modal-title" className="fixed inset-0 !m-0 bg-black bg-opacity-50 flex items-center justify-center z-[70] px-3 pt-[max(0.75rem,env(safe-area-inset-top))] pb-[max(0.75rem,env(safe-area-inset-bottom))]">
      <div ref={modalRef} tabIndex={-1} className="bg-white dark:bg-gray-900 rounded-lg max-w-md w-full shadow-xl outline-none flex flex-col max-h-full overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between p-4 sm:p-6 border-b shrink-0">
          <h2 id="booking-modal-title" className="text-xl font-bold text-gray-900 dark:text-gray-100">Időpont foglalása</h2>
          <button
            aria-label="Bezárás"
            onClick={onCancel}
            disabled={loading}
            className="p-2 -mr-2 text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Content */}
        <div className="p-3 sm:p-6 space-y-3 overflow-y-auto overscroll-contain min-h-0 break-words">
          <p className="text-gray-600 dark:text-gray-400">
            Kérjük, ellenőrizze a foglalás adatait.
          </p>

          <div className="bg-gray-50 dark:bg-gray-800/60 rounded-lg p-3 space-y-3">
            <div className="flex items-start gap-3">
              <Calendar className="w-5 h-5 text-medical-primary mt-0.5 flex-shrink-0" />
              <div>
                <div className="text-sm font-medium text-gray-500 dark:text-gray-400">Dátum és idő (budapesti idő szerint)</div>
                <div className="text-base font-semibold text-gray-900 dark:text-gray-100">
                  <AppointmentDateTime appointment={{ startTime: timeSlot.startTime }} format="full" />
                </div>
              </div>
            </div>

            {timeSlot.dentistName && (
              <div className="flex items-start gap-3">
                <User className="w-5 h-5 text-medical-primary mt-0.5 flex-shrink-0" />
                <div>
                  <div className="text-sm font-medium text-gray-500 dark:text-gray-400">Orvos</div>
                  <div className="text-base font-semibold text-gray-900 dark:text-gray-100">
                    {timeSlot.dentistName}
                  </div>
                </div>
              </div>
            )}

            <div className="flex items-start gap-3">
              <MapPin className="w-5 h-5 text-medical-primary mt-0.5 flex-shrink-0" />
              <div>
                <div className="text-sm font-medium text-gray-500 dark:text-gray-400">Helyszín</div>
                <div className="text-base font-semibold text-gray-900 dark:text-gray-100">
                  {displayCim}
                  {timeSlot.teremszam && ` • ${timeSlot.teremszam}. terem`}
                </div>
              </div>
            </div>
          </div>

        </div>

        {/* Footer */}
        <div className="flex flex-col sm:flex-row gap-2 p-3 sm:p-6 shrink-0 border-t bg-gray-50 dark:bg-gray-800/60">
          <button
            onClick={onCancel}
            disabled={loading}
            className="btn-secondary sm:flex-1"
          >
            Mégse
          </button>
          <button
            onClick={onConfirm}
            disabled={loading}
            className="btn-primary sm:flex-1 flex items-center justify-center gap-2"
          >
            {loading ? (
              <>
                <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-white"></div>
                <span>Foglalás...</span>
              </>
            ) : (
              <>
                <Clock className="w-4 h-4" />
                <span>Foglalás megerősítése</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}

