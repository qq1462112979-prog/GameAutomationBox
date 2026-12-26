import { useCallback, useEffect, useRef, useState } from "react";

export type AutoSaveStatus = "idle" | "saving" | "saved" | "error";

export interface UseAutoSaveOptions<T> {
  save: (value: T) => Promise<void>;
  debounceMs?: number;
  validate?: (value: T) => string | null;
  onRollback?: () => void;
  onError?: (err: unknown) => void;
}

export interface UseAutoSaveResult<T> {
  schedule: (value: T) => void;
  flush: (value: T) => Promise<void>;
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
 * - Cleans up pending timers on unmount.
 * - Rolls back via `onRollback` and surfaces a concise `errorMessage` on
 *   validation failure or save rejection.
 */
export function useAutoSave<T>({
  save,
  debounceMs = 500,
  validate,
  onRollback,
  onError,
}: UseAutoSaveOptions<T>): UseAutoSaveResult<T> {
  const [status, setStatus] = useState<AutoSaveStatus>("idle");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const saveRef = useRef(save);
  const validateRef = useRef(validate);
  const onRollbackRef = useRef(onRollback);
  const onErrorRef = useRef(onError);
  saveRef.current = save;
  validateRef.current = validate;
  onRollbackRef.current = onRollback;
  onErrorRef.current = onError;

  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Monotonic request sequence: every schedule/flush invalidates any older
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
      requestSeqRef.current += 1;
    };
  }, [clearTimer]);

  const failValidation = useCallback((message: string) => {
    setStatus("error");
    setErrorMessage(message);
    onErrorRef.current?.(new Error(message));
    onRollbackRef.current?.();
  }, []);

  const runSave = useCallback(
    async (value: T, requestSeq: number): Promise<void> => {
      if (!mountedRef.current || requestSeq !== requestSeqRef.current) return;
      setStatus("saving");
      setErrorMessage(null);
      try {
        await saveRef.current(value);
        if (!mountedRef.current || requestSeq !== requestSeqRef.current) return;
        setStatus("saved");
        setErrorMessage(null);
      } catch (err) {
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
      requestSeqRef.current += 1;
      const requestSeq = requestSeqRef.current;
      const validationError = validateRef.current?.(value) ?? null;
      if (validationError) {
        failValidation(validationError);
        return;
      }
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        void runSave(value, requestSeq);
      }, Math.max(0, debounceMs));
    },
    [clearTimer, debounceMs, failValidation, runSave],
  );

  const flush = useCallback(
    async (value: T): Promise<void> => {
      clearTimer();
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

  const clearStatus = useCallback(() => {
    setStatus("idle");
    setErrorMessage(null);
  }, []);

  return { schedule, flush, status, errorMessage, clearStatus };
}

export default useAutoSave;
