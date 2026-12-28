import { useCallback, useEffect, useRef, useState } from "react";

export type AutoSaveStatus = "idle" | "saving" | "saved" | "error";

export interface AutoSaveContext {
  /** Returns true iff this invocation is still the latest active save and component is mounted. */
  isLatest: () => boolean;
}

export interface UseAutoSaveOptions<T> {
  save: (value: T, ctx: AutoSaveContext) => Promise<void>;
  debounceMs?: number;
  validate?: (value: T) => string | null;
  onRollback?: () => void;
  onError?: (err: unknown) => void;
  /**
   * When true (default), validation failures immediately invoke `onRollback` and `onError`.
   * Set to false for char-by-char editable fields (e.g. PIN) so invalid in-progress typing
   * pauses saving and surfaces `errorMessage` without wiping the user's input.
   */
  rollbackOnValidationError?: boolean;
  /** Flush any pending valid debounced draft on unmount (default: true). */
  flushOnUnmount?: boolean;
  /** Register a beforeunload guard while saving or awaiting debounce (default: true). */
  warnOnBeforeUnload?: boolean;
}

export interface UseAutoSaveResult<T> {
  schedule: (value: T) => void;
  flush: (value: T) => Promise<void>;
  flushPending: () => Promise<void>;
  cancel: () => void;
  status: AutoSaveStatus;
  errorMessage: string | null;
  clearStatus: () => void;
}

function describeAutoSaveError(err: unknown): string {
  if (err instanceof Error && err.message.trim()) return err.message.trim();
  if (typeof err === "string" && err.trim()) return err.trim();
  if (err && typeof err === "object") {
    const record = err as Record<string, unknown>;
    const candidate = record.detail ?? record.error ?? record.message;
    if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
  }
  return "保存失败";
}

/**
 * Reusable debounced auto-save hook for Wave 2 views.
 * - Tracks a monotonic sequence counter so out-of-order stale completions never
 *   overwrite a newer save's status.
 * - Flushes pending valid drafts on unmount (unless explicitly cancelled or disabled)
 *   and warns on `beforeunload` while a save is pending/in-flight.
 * - Rolls back via `onRollback` and surfaces a concise `errorMessage` on save rejection
 *   (and optionally on validation failure when `rollbackOnValidationError !== false`).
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
  const [status, setStatus] = useState<AutoSaveStatus>("idle");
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
  // Monotonic request sequence: every schedule/flush/cancel invalidates any older
  // in-flight save so a late resolve/reject can never overwrite newer state.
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
            saveRef.current(pending.value, { isLatest: () => false }),
          ).catch(() => undefined);
        }
      }
    };
  }, [clearTimer]);

  useEffect(() => {
    if (!warnOnBeforeUnload || typeof window === "undefined") return;
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      if (inFlightRef.current || pendingDraftRef.current !== null) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [warnOnBeforeUnload]);

  const failValidation = useCallback((message: string) => {
    setStatus("error");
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
      setStatus("saving");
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
        setStatus("saved");
        setErrorMessage(null);
      } catch (err) {
        if (requestSeq === requestSeqRef.current) {
          inFlightRef.current = false;
        }
        if (!mountedRef.current || requestSeq !== requestSeqRef.current) return;
        const message = describeAutoSaveError(err);
        setStatus("error");
        setErrorMessage(message);
        onErrorRef.current?.(err);
        onRollbackRef.current?.();
      }
    },
    [],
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
      pendingDraftRef.current = { value, seq: requestSeq };
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        if (pendingDraftRef.current?.seq === requestSeq) {
          pendingDraftRef.current = null;
        }
        void runSave(value, requestSeq);
      }, Math.max(0, debounceMs));
    },
    [clearTimer, debounceMs, failValidation, runSave],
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
    [clearTimer, failValidation, runSave],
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
  }, [clearTimer]);

  const clearStatus = useCallback(() => {
    setStatus("idle");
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

export default useAutoSave;
