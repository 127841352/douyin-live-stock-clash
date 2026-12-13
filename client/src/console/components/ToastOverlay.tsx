import { memo } from 'react';
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react';
import type { ConsoleToast } from '../types';

interface ToastOverlayProps {
  toasts: ConsoleToast[];
  onDismiss: (id: string) => void;
}

const KIND_STYLES: Record<
  ConsoleToast['kind'],
  { border: string; bg: string; iconColor: string; Icon: typeof CheckCircle2 }
> = {
  success: {
    border: 'border-[#00D084]/40',
    bg: 'bg-[#0F1B24]/95',
    iconColor: 'text-[#00D084]',
    Icon: CheckCircle2,
  },
  error: {
    border: 'border-[#FF3B4E]/50',
    bg: 'bg-[#21101B]/95',
    iconColor: 'text-[#FF3B4E]',
    Icon: XCircle,
  },
  warning: {
    border: 'border-[#FFD166]/45',
    bg: 'bg-[#211A10]/95',
    iconColor: 'text-[#FFD166]',
    Icon: AlertTriangle,
  },
  info: {
    border: 'border-[#38BDF8]/45',
    bg: 'bg-[#0F1A2B]/95',
    iconColor: 'text-[#38BDF8]',
    Icon: Info,
  },
};

function ToastOverlayImpl({ toasts, onDismiss }: ToastOverlayProps) {
  if (toasts.length === 0) return null;

  return (
    <div
      className="pointer-events-none fixed bottom-4 right-4 z-50 flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-2"
      aria-live="polite"
    >
      {toasts.map((toast) => {
        const style = KIND_STYLES[toast.kind];
        const Icon = style.Icon;
        return (
          <div
            key={toast.id}
            className={`pointer-events-auto flex items-start gap-2.5 rounded-xl border ${style.border} ${style.bg} px-3.5 py-2.5 shadow-2xl shadow-black/60 backdrop-blur-md transition-all`}
          >
            <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${style.iconColor}`} />
            <div className="min-w-0 flex-1">
              <div className="truncate text-xs font-semibold text-slate-100">
                {toast.title}
              </div>
              {toast.detail && (
                <div className="mt-0.5 line-clamp-2 text-[11px] text-slate-400">
                  {toast.detail}
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={() => onDismiss(toast.id)}
              className="rounded p-0.5 text-slate-500 transition hover:bg-slate-800 hover:text-slate-200"
              aria-label="关闭通知"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
}

export const ToastOverlay = memo(ToastOverlayImpl);
ToastOverlay.displayName = 'ToastOverlay';
