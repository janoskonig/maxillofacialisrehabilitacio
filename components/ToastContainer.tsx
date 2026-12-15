'use client';

import { Toast } from './Toast';
import { ConfirmDialog } from './ConfirmDialog';
import { useToast } from '@/contexts/ToastContext';

export function ToastContainer() {
  const { toasts, confirmDialog, removeToast } = useToast();

  return (
    <>
      {toasts.length > 0 && (
        <div
          style={{ bottom: 'calc(max(var(--form-bottom-inset, 0px), var(--toast-clearance, 0px)) + 12px)' }}
          className="fixed right-2 sm:right-4 left-2 sm:left-auto z-[60] max-w-md grid gap-2 max-h-[45dvh] overflow-y-auto"
        >
          {toasts.map(toast => (
            <Toast
              key={toast.id}
              message={toast.message}
              type={toast.type}
              isVisible
              onClose={() => removeToast(toast.id)}
              duration={toast.duration}
            />
          ))}
        </div>
      )}
      {confirmDialog && (
        <ConfirmDialog
          message={confirmDialog.message}
          isOpen={!!confirmDialog}
          onConfirm={confirmDialog.onConfirm}
          onCancel={confirmDialog.onCancel}
          title={confirmDialog.options?.title}
          confirmText={confirmDialog.options?.confirmText}
          cancelText={confirmDialog.options?.cancelText}
          type={confirmDialog.options?.type}
        />
      )}
    </>
  );
}
