import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ModalShell } from "./ModalShell.js";
import { GabButton } from "../ui/index.js";

export type ConfirmTone = "danger" | "primary";

export interface ConfirmOptions {
  title: string;
  description?: ReactNode;
  details?: readonly string[];
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: ConfirmTone;
  /** Optional async work executed on confirm while locking the modal in a busy state. */
  onConfirm?: () => void | Promise<void>;
}

export type ConfirmFn = (options: ConfirmOptions) => Promise<boolean>;

interface PendingConfirm {
  options: ConfirmOptions;
  resolve: (confirmed: boolean) => void;
}

const ConfirmContext = createContext<ConfirmFn | null>(null);

/**
 * Provides imperative `useConfirm()` backed by a single root `<ModalShell>`
 * styled with upstream frosted confirmation dialog optics.
 */
export function ConfirmProvider({ children }: { children: ReactNode }) {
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

  const confirm = useCallback<ConfirmFn>((options) => {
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
      setErrorMessage(err instanceof Error ? err.message : "操作未能完成，请重试");
    }
  }, [busy, advanceQueue]);

  const options = active?.options;
  const tone: ConfirmTone = options?.tone ?? "primary";
  const confirmLabel = options?.confirmLabel ?? "确认";
  const cancelLabel = options?.cancelLabel ?? "取消";

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      <ModalShell
        open={active !== null}
        onClose={handleCancel}
        size="sm"
        variant="frosted"
        role="alertdialog"
        ariaLabel={options?.title ?? "确认操作"}
        hideCloseButton
        busy={busy}
        header={null}
        bodyClassName="p-5"
        footer={
          <>
            <GabButton
              variant="tonal"
              size="sm"
              disabled={busy}
              onClick={handleCancel}
              className="min-w-[72px]"
            >
              {cancelLabel}
            </GabButton>
            <GabButton
              variant={tone === "danger" ? "danger" : "primary"}
              size="sm"
              disabled={busy}
              onClick={() => {
                void handleConfirm();
              }}
              className="min-w-[76px]"
            >
              {busy ? "处理中…" : confirmLabel}
            </GabButton>
          </>
        }
      >
        {options ? (
          <div className="space-y-3">
            <div className="flex items-center gap-2.5">
              <span
                className="optical-toast-dot shrink-0"
                data-type={tone === "danger" ? "error" : "info"}
                aria-hidden="true"
              />
              <h2 className="text-sm font-semibold text-ink-primary optical-display-cjk">
                {options.title}
              </h2>
            </div>

            {options.description ? (
              <div className="text-xs leading-relaxed text-ink-secondary">
                {options.description}
              </div>
            ) : null}

            {options.details && options.details.length > 0 ? (
              <ul className="space-y-1 border-t border-b border-divider py-2.5 text-xs text-ink-muted">
                {options.details.map((detail, idx) => (
                  <li key={`${idx}-${detail}`} className="flex items-start gap-2">
                    <span
                      className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-ink-subtle"
                      aria-hidden="true"
                    />
                    <span className="min-w-0 break-words">{detail}</span>
                  </li>
                ))}
              </ul>
            ) : null}

            {errorMessage ? (
              <p className="optical-field-error" role="alert">
                {errorMessage}
              </p>
            ) : null}
          </div>
        ) : null}
      </ModalShell>
    </ConfirmContext.Provider>
  );
}

/** Imperative confirmation hook backed by the root `<ConfirmProvider>`. */
export function useConfirm(): ConfirmFn {
  const confirm = useContext(ConfirmContext);
  if (!confirm) {
    throw new Error("useConfirm must be used within a ConfirmProvider");
  }
  return confirm;
}

export default ConfirmProvider;
