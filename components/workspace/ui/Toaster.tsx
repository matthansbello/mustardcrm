'use client';

import { CheckCircle2, AlertCircle, X } from 'lucide-react';
import { useToasts } from '@/lib/workspace/client/toast';

export function Toaster() {
  const { toasts, dismiss } = useToasts();
  return (
    <div aria-live="polite" className="pointer-events-none fixed bottom-4 left-1/2 z-[90] flex w-[min(92vw,420px)] -translate-x-1/2 flex-col gap-2">
      {toasts.map((t) => (
        <div
          key={t.id}
          role="status"
          className="pointer-events-auto flex items-center gap-2.5 rounded-lg border border-line bg-surface-2 px-3.5 py-2.5 text-sm text-fg shadow-popover"
        >
          {t.tone === 'error' ? (
            <AlertCircle className="h-4 w-4 shrink-0 text-rose-300" />
          ) : t.tone === 'success' ? (
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-300" />
          ) : null}
          <span className="min-w-0 flex-1">{t.message}</span>
          {t.action && (
            <button
              className="btn btn-ghost btn-sm text-accent-fg"
              onClick={() => {
                t.action!.onClick();
                dismiss(t.id);
              }}
            >
              {t.action.label}
            </button>
          )}
          <button aria-label="Dismiss" onClick={() => dismiss(t.id)} className="text-fg-subtle hover:text-fg">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
}
