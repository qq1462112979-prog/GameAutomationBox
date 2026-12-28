'use client';

import {
  createElement,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';

export type OpticalAutoSaveStatus =
  | 'idle'
  | 'pending'
  | 'saving'
  | 'saved'
  | 'error';

/** Back-compat alias for the quiet auto-save status union. */
export type AutoSaveStatus = OpticalAutoSaveStatus;

export interface OpticalAutoSaveContext {
  /** Returns true iff this invocation is still the latest active save and component is mounted. */
  isLatest: () => boolean;
}

/** Back-compat alias for the auto-save context. */
export type AutoSaveContext = OpticalAutoSaveContext;

export interface UseAutoSaveOptions<T> {
  save: (value: T, ctx: OpticalAutoSaveContext) => Promise<void>;
  debounceMs?: number;
  validate?: (value: T) => string | null;
  onRollback?: () => void;
  onError?: (err: unknown) => void;
  /**
   * When true (default), validation failures immediately invoke `onRollback` and
   * `onError`. Set to false for char-by-char editable fields so invalid in-progress
   * typing pauses saving and surfaces `errorMessage` without wiping user input.
   */
  rollbackOnValidationError?: boolean;
  /** Flush any pending valid debounced draft on unmount (default: true). */
  flushOnUnmount?: boolean;
  /** Register a beforeunload guard while saving or awaiting debounce (default: true). */
  warnOnBeforeUnload?: boolean;
}

export interface UseAutoSaveResult<T> {
  schedule: (value: T) => void;
  /** Immediately persist the given value (cancels any pending debounce). */
  flush: (value: T) => Promise<void>;
  /** Immediately persist the most recently scheduled draft, if any. */
  flushPending: () => Promise<void>;
  cancel: () => void;
  status: OpticalAutoSaveStatus;
  errorMessage: string | null;
  clearStatus: () => void;
}

function describeAutoSaveError(err: unknown): string {
  if (err instanceof Error && err.message.trim()) return err.message.trim();
  if (typeof err === 'string' && err.trim()) return err.trim();
  if (err && typeof err === 'object') {
    const record = err as Record<string, unknown>;
    const candidate = record.detail ?? record.error ?? record.message;
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
  }
  return '保存失败';
}

/**
 * Reusable debounced auto-save hook with quiet status reporting.
 *
 * - Debounces `schedule` and exposes immediate `flush` / `flushPending` / `cancel`.
 * - Tracks a monotonic sequence counter (`isLatest`) so out-of-order stale
 *   completions can never overwrite a newer save's status.
 * - Rolls back via `onRollback` and surfaces a concise `errorMessage` on rejection.
 * - Status transitions stay quiet (`idle` → `pending` → `saving` → `saved` | `error`)
 *   and never force consumers to disable their form or unmount controls.
 */
export function useAutoSave<T>({
  save,
  debounceMs = 500,
  validate,
  onRollback,
  onError,
  rollbackOnValidationError = true,
  flushOnUnmount = true,
  warnOnBeforeUnload = true,
}: UseAutoSaveOptions<T>): UseAutoSaveResult<T> {
  const [status, setStatus] = useState<OpticalAutoSaveStatus>('idle');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const saveRef = useRef(save);
  const validateRef = useRef(validate);
  const onRollbackRef = useRef(onRollback);
  const onErrorRef = useRef(onError);
  const rollbackOnValidationErrorRef = useRef(rollbackOnValidationError);
  const flushOnUnmountRef = useRef(flushOnUnmount);
  saveRef.current = save;
  validateRef.current = validate;
  onRollbackRef.current = onRollback;
  onErrorRef.current = onError;
  rollbackOnValidationErrorRef.current = rollbackOnValidationError;
  flushOnUnmountRef.current = flushOnUnmount;

  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingDraftRef = useRef<{ value: T; seq: number } | null>(null);
  const inFlightRef = useRef(false);
  const requestSeqRef = useRef(0);
  const mountedRef = useRef(true);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearTimer();
      const pending = pendingDraftRef.current;
      pendingDraftRef.current = null;
      requestSeqRef.current += 1;
      if (flushOnUnmountRef.current && pending !== null) {
        const validationError = validateRef.current?.(pending.value) ?? null;
        if (!validationError) {
          void Promise.resolve(
            saveRef.current(pending.value, { isLatest: () => false })
          ).catch(() => undefined);
        }
      }
    };
  }, [clearTimer]);

  useEffect(() => {
    if (!warnOnBeforeUnload || typeof window === 'undefined') return;
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      if (inFlightRef.current || pendingDraftRef.current !== null) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [warnOnBeforeUnload]);

  const failValidation = useCallback((message: string) => {
    setStatus('error');
    setErrorMessage(message);
    if (rollbackOnValidationErrorRef.current) {
      onErrorRef.current?.(new Error(message));
      onRollbackRef.current?.();
    }
  }, []);

  const runSave = useCallback(
    async (value: T, requestSeq: number): Promise<void> => {
      if (!mountedRef.current || requestSeq !== requestSeqRef.current) return;
      inFlightRef.current = true;
      setStatus('saving');
      setErrorMessage(null);
      try {
        await saveRef.current(value, {
          isLatest: () =>
            mountedRef.current && requestSeq === requestSeqRef.current,
        });
        if (requestSeq === requestSeqRef.current) {
          inFlightRef.current = false;
        }
        if (!mountedRef.current || requestSeq !== requestSeqRef.current) return;
        setStatus('saved');
        setErrorMessage(null);
      } catch (err) {
        if (requestSeq === requestSeqRef.current) {
          inFlightRef.current = false;
        }
        if (!mountedRef.current || requestSeq !== requestSeqRef.current) return;
        const message = describeAutoSaveError(err);
        setStatus('error');
        setErrorMessage(message);
        onErrorRef.current?.(err);
        onRollbackRef.current?.();
      }
    },
    []
  );

  const schedule = useCallback(
    (value: T) => {
      clearTimer();
      pendingDraftRef.current = null;
      requestSeqRef.current += 1;
      const requestSeq = requestSeqRef.current;
      const validationError = validateRef.current?.(value) ?? null;
      if (validationError) {
        failValidation(validationError);
        return;
      }
      setStatus('pending');
      setErrorMessage(null);
      pendingDraftRef.current = { value, seq: requestSeq };
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        if (pendingDraftRef.current?.seq === requestSeq) {
          pendingDraftRef.current = null;
        }
        void runSave(value, requestSeq);
      }, Math.max(0, debounceMs));
    },
    [clearTimer, debounceMs, failValidation, runSave]
  );

  const flush = useCallback(
    async (value: T): Promise<void> => {
      clearTimer();
      pendingDraftRef.current = null;
      requestSeqRef.current += 1;
      const requestSeq = requestSeqRef.current;
      const validationError = validateRef.current?.(value) ?? null;
      if (validationError) {
        failValidation(validationError);
        return;
      }
      await runSave(value, requestSeq);
    },
    [clearTimer, failValidation, runSave]
  );

  const flushPending = useCallback(async (): Promise<void> => {
    const pending = pendingDraftRef.current;
    if (!pending) return;
    await flush(pending.value);
  }, [flush]);

  const cancel = useCallback(() => {
    clearTimer();
    pendingDraftRef.current = null;
    inFlightRef.current = false;
    requestSeqRef.current += 1;
    setStatus((prev) => (prev === 'pending' ? 'idle' : prev));
  }, [clearTimer]);

  const clearStatus = useCallback(() => {
    setStatus('idle');
    setErrorMessage(null);
  }, []);

  return {
    schedule,
    flush,
    flushPending,
    cancel,
    status,
    errorMessage,
    clearStatus,
  };
}

export type OpticalSaveStatusLabelMap = Partial<
  Record<OpticalAutoSaveStatus, ReactNode>
>;

export interface OpticalSaveStatusProps {
  status: OpticalAutoSaveStatus;
  errorMessage?: string | null;
  /** Optional per-status label overrides (idle / pending / saving / saved / error). */
  labels?: OpticalSaveStatusLabelMap;
  className?: string;
  ariaLive?: 'off' | 'polite' | 'assertive';
  testId?: string;
}

const DEFAULT_SAVE_STATUS_LABELS: Record<OpticalAutoSaveStatus, string> = {
  idle: '',
  pending: '待保存',
  saving: '保存中…',
  saved: '已同步',
  error: '保存失败',
};

/**
 * Minimal quiet auto-save status slot with pure inline SVG status icons.
 * Keeps a stable reserved inline footprint (`min-h` / `min-w`) and fades in/out
 * without mount churn, spinners, layout jump, or forced form disabling.
 */
export function OpticalSaveStatus({
  status,
  errorMessage,
  labels,
  className = '',
  ariaLive = 'polite',
  testId,
}: OpticalSaveStatusProps) {
  const isIdle = status === 'idle';
  const isError = status === 'error';
  const label = labels?.[status] ?? DEFAULT_SAVE_STATUS_LABELS[status];
  const content: ReactNode[] = [];

  if (isError) {
    content.push(
      createElement(
        'svg',
        {
          key: 'icon',
          width: 12,
          height: 12,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 2,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': true,
          className: 'h-3 w-3 shrink-0 text-status-danger',
        },
        createElement('path', {
          key: 'outline',
          d: 'M10.3 3.8 2.5 17.3A2 2 0 0 0 4.2 20h15.6a2 2 0 0 0 1.7-2.7L13.7 3.8a2 2 0 0 0-3.4 0Z',
        }),
        createElement('path', { key: 'stem', d: 'M12 9v4' }),
        createElement('path', { key: 'dot', d: 'M12 17h.01' })
      )
    );
    content.push(
      createElement(
        'span',
        { key: 'label', className: 'min-w-0 truncate text-status-danger' },
        errorMessage && errorMessage.trim() ? errorMessage : label
      )
    );
  } else {
    if (status === 'saved') {
      content.push(
        createElement(
          'svg',
          {
            key: 'icon',
            width: 12,
            height: 12,
            viewBox: '0 0 24 24',
            fill: 'none',
            stroke: 'currentColor',
            strokeWidth: 2.5,
            strokeLinecap: 'round',
            strokeLinejoin: 'round',
            'aria-hidden': true,
            className: 'h-3 w-3 shrink-0 text-status-success',
          },
          createElement('path', { key: 'check', d: 'm5 12 4.5 4.5L19 7' })
        )
      );
    } else {
      const dotClass =
        status === 'pending'
          ? 'bg-status-warning'
          : status === 'saving'
            ? 'bg-status-info'
            : 'bg-ink-subtle';
      content.push(
        createElement('span', {
          key: 'dot',
          'aria-hidden': true,
          className: `h-1.5 w-1.5 shrink-0 rounded-full ${dotClass}`,
        })
      );
    }
    content.push(
      createElement('span', { key: 'label', className: 'shrink-0' }, label)
    );
  }

  return createElement(
    'span',
    {
      'aria-live': ariaLive,
      'aria-hidden': isIdle ? true : undefined,
      'aria-atomic': true,
      title: isError ? (errorMessage ?? undefined) : undefined,
      'data-status': status,
      'data-testid': testId,
      className: [
        'optical-save-status inline-flex min-h-[1.25rem] min-w-[4.25rem] shrink-0 items-center justify-end gap-1.5 text-[11px] leading-4 transition-opacity duration-150',
        isIdle ? 'pointer-events-none select-none opacity-0' : 'opacity-100',
        isError ? 'text-status-danger' : 'text-ink-muted',
        className,
      ]
        .filter(Boolean)
        .join(' '),
    },
    ...content
  );
}

export default useAutoSave;
