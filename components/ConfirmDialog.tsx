'use client';

import { useModalA11y } from '@/hooks/useModalA11y';
import { AlertTriangle } from 'lucide-react';

interface ConfirmDialogProps {
  message: string;
  isOpen: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  title?: string;
  confirmText?: string;
  cancelText?: string;
  type?: 'danger' | 'warning' | 'info';
}

export function ConfirmDialog({
  message,
  isOpen,
  onConfirm,
  onCancel,
  title = 'Megerősítés',
  confirmText = 'Igen',
  cancelText = 'Mégse',
  type = 'info'
}: ConfirmDialogProps) {
  const modal = useModalA11y({ active: isOpen, onClose: onCancel });
  if (!isOpen) return null;

  const colors = {
    danger: 'bg-red-50 dark:bg-red-950 border-red-200 dark:border-red-800',
    warning: 'bg-yellow-50 dark:bg-yellow-950 border-yellow-200 dark:border-yellow-800',
    info: 'bg-blue-50 dark:bg-blue-950 border-blue-200 dark:border-blue-800',
  };

  const buttonColors = {
    danger: 'bg-red-600 hover:bg-red-700',
    warning: 'bg-amber-800 hover:bg-amber-900',
    info: 'bg-blue-600 hover:bg-blue-700',
  };

  return (
    <div 
      className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-[110] p-3 md:p-4"
      onClick={onCancel}
    >
      <div 
        ref={modal}
        tabIndex={-1}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-title"
        aria-describedby="confirm-message"
        className={`${colors[type]} border rounded-xl shadow-xl p-4 md:p-6 max-w-md w-full max-h-[90dvh] overflow-y-auto [overflow-wrap:anywhere]`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start gap-4">
          <AlertTriangle className={`w-6 h-6 flex-shrink-0 mt-0.5 ${
            type === 'danger' ? 'text-red-600 dark:text-red-300' : 
            type === 'warning' ? 'text-yellow-600 dark:text-yellow-300' : 
            'text-blue-600 dark:text-blue-300'
          }`} />
          <div className="flex-1">
            <h3 id="confirm-title" className="text-lg font-semibold text-gray-900 dark:text-gray-100 mb-2">{title}</h3>
            <div id="confirm-message" className="text-sm text-gray-700 dark:text-gray-300 mb-4 whitespace-pre-line">{message}</div>
            <div className="flex flex-col sm:flex-row justify-end gap-2 sm:gap-3">
              <button
                type="button"
                onClick={onCancel}
                className="px-4 py-2.5 text-sm font-medium text-gray-700 dark:text-gray-300 bg-white dark:bg-gray-900 border border-gray-300 dark:border-gray-700 rounded-md hover:bg-gray-50 dark:hover:bg-gray-800/50 transition-colors min-h-[44px]"
              >
                {cancelText}
              </button>
              <button
                type="button"
                onClick={onConfirm}
                className={`px-4 py-2.5 text-sm font-medium text-white rounded-md transition-colors min-h-[44px] ${buttonColors[type]}`}
              >
                {confirmText}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
