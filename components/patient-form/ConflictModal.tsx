'use client';

import { X, AlertTriangle } from 'lucide-react';
import { ApiError } from '@/lib/storage';
import { useModalA11y } from '@/hooks/useModalA11y';

interface ConflictModalProps {
  showConflictModal: boolean;
  conflictError: ApiError | null;
  onDismiss: () => void;
  onRefresh: () => void;
  onOverwrite: (() => Promise<void>) | null;
  userRole: string;
}

export function ConflictModal({
  showConflictModal,
  conflictError,
  onDismiss,
  onRefresh,
  onOverwrite,
  userRole,
}: ConflictModalProps) {
  const isOpen = showConflictModal && !!conflictError;
  const modalRef = useModalA11y({ active: isOpen, onClose: onDismiss });

  if (!isOpen || !conflictError) return null;

  const details = conflictError.details && typeof conflictError.details === 'object' && 'serverUpdatedAt' in conflictError.details
    ? conflictError.details as { serverUpdatedAt?: string; clientUpdatedAt?: string }
    : null;
  
  return (
    <div
      className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="conflict-modal-title"
    >
      <div ref={modalRef} tabIndex={-1} className="bg-white dark:bg-gray-900 rounded-lg shadow-xl max-w-md w-full outline-none">
        <div className="p-6">
          <div className="flex items-start mb-4">
            <AlertTriangle className="w-6 h-6 text-amber-600 dark:text-amber-300 mr-3 mt-0.5 flex-shrink-0" />
            <div className="flex-1">
              <h3 id="conflict-modal-title" className="text-lg font-semibold text-gray-900 dark:text-gray-100 mb-2">
                Konfliktus észlelve
              </h3>
              <p className="text-sm text-gray-700 dark:text-gray-300 mb-4">
                A beteg adatai közben megváltoztak. Frissítéskor a helyi módosítások elvesznek, a fogazati státusz és az implantátumok is a szerverről töltődnek be.
              </p>
              
              {details && (
                <details className="mb-4 text-xs text-gray-600 dark:text-gray-400">
                  <summary className="cursor-pointer hover:text-gray-800 dark:hover:text-gray-200 mb-2">
                    Részletek
                  </summary>
                  <div className="pl-4 space-y-1">
                    {conflictError.correlationId && (
                      <div>
                        <strong>Correlation ID:</strong> {String(conflictError.correlationId)}
                      </div>
                    )}
                    {details.serverUpdatedAt && (
                      <div>
                        <strong>Szerver frissítve:</strong>{' '}
                        {new Date(details.serverUpdatedAt).toLocaleString('hu-HU')}
                      </div>
                    )}
                    {details.clientUpdatedAt && (
                      <div>
                        <strong>Kliens verzió:</strong>{' '}
                        {new Date(details.clientUpdatedAt).toLocaleString('hu-HU')}
                      </div>
                    )}
                  </div>
                </details>
              )}
          </div>
          <button
            type="button"
            onClick={onDismiss}
            className="text-gray-400 dark:text-gray-500 hover:text-gray-600 dark:hover:text-gray-400"
            aria-label="Modal bezárása"
          >
            <X className="w-5 h-5" />
          </button>
          </div>

          <div className="flex flex-col gap-3">
          <button type="button" className="btn-secondary" onClick={onDismiss}>Megtartom a helyi módosításokat</button>
          <button
            type="button"
            onClick={onRefresh}
            className="flex-1 bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-md transition-colors text-sm font-medium"
          >
            Elvetés és frissítés…
          </button>
          
          {(userRole === 'admin' || userRole === 'fogpótlástanász') && onOverwrite && (
            <button
              type="button"
              onClick={onOverwrite}
              className="flex-1 bg-red-600 hover:bg-red-700 text-white px-4 py-2 rounded-md transition-colors text-sm font-medium"
            >
              Felülírás…
            </button>
          )}
          </div>
        </div>
      </div>
    </div>
  );
}
