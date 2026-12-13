import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, ShieldAlert, Trash2, X } from 'lucide-react';

export interface ConfirmDangerOptions {
  title: string;
  message: string;
  detail?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'danger' | 'warning';
}

interface ActiveConfirmState extends ConfirmDangerOptions {
  resolve: (confirmed: boolean) => void;
}

interface ConfirmDialogContextValue {
  confirmDanger: (options: ConfirmDangerOptions) => Promise<boolean>;
}

const ConfirmDialogContext = createContext<ConfirmDialogContextValue | null>(null);

export const ConfirmDialogProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const [active, setActive] = useState<ActiveConfirmState | null>(null);
  const queueRef = useRef<ActiveConfirmState[]>([]);
  const activeRef = useRef<ActiveConfirmState | null>(null);
  activeRef.current = active;

  const pumpNext = useCallback(() => {
    const next = queueRef.current.shift() || null;
    setActive(next);
  }, []);

  const settle = useCallback(
    (confirmed: boolean) => {
      const current = activeRef.current;
      if (!current) return;
      activeRef.current = null;
      setActive(null);
      try {
        current.resolve(confirmed);
      } finally {
        window.setTimeout(pumpNext, 0);
      }
    },
    [pumpNext]
  );

  const confirmDanger = useCallback(
    (options: ConfirmDangerOptions): Promise<boolean> => {
      return new Promise<boolean>((resolve) => {
        const entry: ActiveConfirmState = {
          ...options,
          resolve,
        };
        if (!activeRef.current) {
          activeRef.current = entry;
          setActive(entry);
        } else {
          queueRef.current.push(entry);
        }
      });
    },
    []
  );

  useEffect(() => {
    if (!active) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        settle(false);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [active, settle]);

  useEffect(() => {
    return () => {
      if (activeRef.current) {
        activeRef.current.resolve(false);
        activeRef.current = null;
      }
      while (queueRef.current.length > 0) {
        const queued = queueRef.current.shift();
        queued?.resolve(false);
      }
    };
  }, []);

  const isWarning = active?.tone === 'warning';

  return (
    <ConfirmDialogContext.Provider value={{ confirmDanger }}>
      {children}
      {active &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="lumina-confirm-title"
            className="fixed inset-0 z-[120] flex items-center justify-center bg-black/72 backdrop-blur-md p-4"
            onClick={() => settle(false)}
          >
            <div
              className="w-full max-w-md rounded-3xl bg-[#1a0711]/96 border border-white/15 shadow-2xl p-5 sm:p-6 space-y-4 text-white"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-3 min-w-0">
                  <div
                    className={`w-10 h-10 rounded-2xl flex items-center justify-center shrink-0 border ${
                      isWarning
                        ? 'bg-amber-500/18 border-amber-400/35 text-amber-300'
                        : 'bg-rose-500/20 border-rose-400/35 text-rose-300'
                    }`}
                  >
                    {isWarning ? (
                      <AlertTriangle className="w-5 h-5" />
                    ) : (
                      <ShieldAlert className="w-5 h-5" />
                    )}
                  </div>
                  <div className="min-w-0">
                    <h3
                      id="lumina-confirm-title"
                      className="text-base font-semibold text-white leading-snug"
                    >
                      {active.title}
                    </h3>
                    <p className="text-[11px] text-white/50 mt-0.5">
                      危险操作二次确认 · 请确认后再继续
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => settle(false)}
                  aria-label="关闭确认弹窗"
                  className="p-1.5 rounded-xl text-white/50 hover:text-white hover:bg-white/10 transition-colors cursor-pointer shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="rounded-2xl bg-white/[0.04] border border-white/10 p-3.5 space-y-1.5">
                <p className="text-xs sm:text-sm text-white/90 leading-relaxed">
                  {active.message}
                </p>
                {active.detail && (
                  <p className="text-xs text-white/60 leading-relaxed">
                    {active.detail}
                  </p>
                )}
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-1">
                <button
                  type="button"
                  autoFocus
                  onClick={() => settle(false)}
                  className="px-4 py-2.5 rounded-xl bg-white/10 hover:bg-white/16 text-xs font-medium text-white/85 cursor-pointer transition-colors"
                >
                  {active.cancelLabel || '取消'}
                </button>
                <button
                  type="button"
                  onClick={() => settle(true)}
                  className={`px-4 py-2.5 rounded-xl text-xs font-semibold text-white flex items-center gap-1.5 shadow-lg cursor-pointer transition-colors ${
                    isWarning
                      ? 'bg-amber-600 hover:bg-amber-500'
                      : 'bg-rose-600 hover:bg-rose-500'
                  }`}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>{active.confirmLabel || '确认删除'}</span>
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </ConfirmDialogContext.Provider>
  );
};

export function useConfirmDialog(): ConfirmDialogContextValue {
  const ctx = useContext(ConfirmDialogContext);
  if (!ctx) {
    throw new Error('useConfirmDialog must be used within ConfirmDialogProvider');
  }
  return ctx;
}
