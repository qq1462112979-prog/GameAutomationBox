'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { OpticalModal } from './OpticalModal.js';
import { OpticalButton } from './OpticalButton.js';

export interface OpticalConfirmOptions {
  title: ReactNode;
  message?: ReactNode;
  detail?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  /** Optional async work executed on confirm while the dialog is busy. */
  onConfirm?: () => void | Promise<void>;
}

export type OpticalConfirmFn = (options: OpticalConfirmOptions) => Promise<boolean>;

interface PendingConfirm {
  options: OpticalConfirmOptions;
  resolve: (confirmed: boolean) => void;
}

const ConfirmContext = createContext<OpticalConfirmFn | null>(null);

/**
 * Provides imperative `useOpticalConfirm()` backed by a single queued
 * `<OpticalModal>` + `<OpticalButton>` confirmation dialog. Every request
 * resolves cleanly with `true` on confirm or `false` on cancel / Escape /
 * backdrop click / unmount.
 */
export function OpticalConfirmProvider({ children }: { children: ReactNode }) {
  const [active, setActive] = useState<PendingConfirm | null>(null);
  const [busy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const queueRef = useRef<PendingConfirm[]>([]);
  const activeRef = useRef<PendingConfirm | null>(null);
  const mountedRef = useRef(true);

  activeRef.current = active;

  const advanceQueue = useCallback(() => {
    const next = queueRef.current.shift() ?? null;
    activeRef.current = next;
    setActive(next);
    setBusy(false);
    setErrorMessage(null);
  }, []);

  const confirm = useCallback<OpticalConfirmFn>((options) => {
    return new Promise<boolean>((resolve) => {
      const entry: PendingConfirm = { options, resolve };
      if (!activeRef.current) {
        activeRef.current = entry;
        setActive(entry);
        setBusy(false);
        setErrorMessage(null);
      } else {
        queueRef.current.push(entry);
      }
    });
  }, []);

  // Resolve all pending promises cleanly with `false` on unmount.
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (activeRef.current) {
        activeRef.current.resolve(false);
        activeRef.current = null;
      }
      while (queueRef.current.length > 0) {
        const entry = queueRef.current.shift();
        entry?.resolve(false);
      }
    };
  }, []);

  const handleCancel = useCallback(() => {
    if (busy || !activeRef.current) return;
    const current = activeRef.current;
    current.resolve(false);
    advanceQueue();
  }, [busy, advanceQueue]);

  const handleConfirm = useCallback(async () => {
    const current = activeRef.current;
    if (busy || !current) return;

    const asyncWork = current.options.onConfirm;
    if (!asyncWork) {
      current.resolve(true);
      advanceQueue();
      return;
    }

    setBusy(true);
    setErrorMessage(null);
    try {
      await asyncWork();
      if (!mountedRef.current) return;
      current.resolve(true);
      advanceQueue();
    } catch (err) {
      if (!mountedRef.current) return;
      setBusy(false);
      setErrorMessage(err instanceof Error ? err.message : 'Action failed. Please try again.');
    }
  }, [busy, advanceQueue]);

  const options = active?.options;
  const danger = options?.danger === true;
  const confirmLabel = options?.confirmLabel ?? 'Confirm';
  const cancelLabel = options?.cancelLabel ?? 'Cancel';
  const ariaLabel =
    typeof options?.title === 'string' && options.title.trim()
      ? options.title
      : danger
        ? 'Confirm destructive action'
        : 'Confirm action';

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      <OpticalModal
        open={active !== null}
        onClose={handleCancel}
        size="sm"
        glass
        role="alertdialog"
        ariaLabel={ariaLabel}
        ariaBusy={busy}
        hideCloseButton
        header={null}
        bodyClassName="p-5"
        footer={
          <>
            <OpticalButton
              variant="secondary"
              size="sm"
              disabled={busy}
              onClick={handleCancel}
              className="min-w-[72px]"
            >
              {cancelLabel}
            </OpticalButton>
            <OpticalButton
              variant={danger ? 'danger' : 'primary'}
              size="sm"
              loading={busy}
              disabled={busy}
              onClick={() => {
                void handleConfirm();
              }}
              className="min-w-[80px]"
            >
              {busy ? 'Working…' : confirmLabel}
            </OpticalButton>
          </>
        }
      >
        {options ? (
          <div className="space-y-3">
            <div className="flex items-center gap-2.5">
              <span
                className="optical-toast-dot shrink-0"
                data-type={danger ? 'error' : 'info'}
                aria-hidden="true"
              />
              <h2 className="optical-display-cjk text-sm font-semibold text-ink-primary">
                {options.title}
              </h2>
            </div>

            {options.message ? (
              <div className="text-xs leading-relaxed text-ink-secondary">
                {options.message}
              </div>
            ) : null}

            {options.detail ? (
              <div className="border-t border-b border-divider py-2.5 text-xs break-words text-ink-muted">
                {options.detail}
              </div>
            ) : null}

            {errorMessage ? (
              <p className="optical-field-error" role="alert">
                {errorMessage}
              </p>
            ) : null}
          </div>
        ) : null}
      </OpticalModal>
    </ConfirmContext.Provider>
  );
}

/** Imperative confirmation hook backed by `<OpticalConfirmProvider>`. */
export function useOpticalConfirm(): OpticalConfirmFn {
  const confirm = useContext(ConfirmContext);
  if (!confirm) {
    throw new Error('useOpticalConfirm must be used within an OpticalConfirmProvider');
  }
  return confirm;
}

export default OpticalConfirmProvider;
