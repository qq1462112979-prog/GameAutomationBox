import { useEffect, useId, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { setViewportOverlayState } from "../../optical/core/optical-engine.js";
import { useOpticalContext } from "../../optical/react/OpticalProvider.js";

export type ConfirmDialogTone = "danger" | "warning" | "info";

export interface ConfirmDialogSecondaryAction {
  label: string;
  onClick: () => void;
}

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: ReactNode;
  details?: string[];
  confirmLabel: string;
  cancelLabel?: string;
  secondaryAction?: ConfirmDialogSecondaryAction;
  tone?: ConfirmDialogTone;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

const TONE_META: Record<ConfirmDialogTone, { bar: string; eyebrow: string }> = {
  danger: { bar: "bg-status-danger", eyebrow: "高风险操作确认" },
  warning: { bar: "bg-status-warning", eyebrow: "操作确认" },
  info: { bar: "bg-status-info", eyebrow: "请确认" },
};

/**
 * Blocking frosted confirmation dialog rendered as a body portal sibling pair:
 * `.optical-backdrop.optical-backdrop-frosted` (Z3.5) + `.optical-dialog-layer`
 * wrapping `.optical-dialog.optical-liquid-glass.optical-dialog-frosted` (Z5).
 */
export function ConfirmDialog({
  open,
  title,
  description,
  details,
  confirmLabel,
  cancelLabel = "取消",
  secondaryAction,
  tone = "warning",
  busy = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const titleId = useId();
  const descId = useId();
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const optical = useOpticalContext();
  const setOverlayOpen = optical?.setOverlayOpen ?? setViewportOverlayState;
  const toneMeta = TONE_META[tone];

  useEffect(() => {
    if (!open) return;
    setOverlayOpen(true);
    return () => {
      setOverlayOpen(false);
    };
  }, [open, setOverlayOpen]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (busy) return;
      event.preventDefault();
      onCancel();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, busy, onCancel]);

  useEffect(() => {
    if (!open) return;
    cancelRef.current?.focus();
  }, [open]);

  if (typeof document === "undefined") return null;

  const handleBackdropClick = () => {
    if (!open || busy) return;
    onCancel();
  };

  return createPortal(
    <>
      <div
        className="optical-backdrop optical-backdrop-frosted"
        data-open={open ? "true" : "false"}
        aria-hidden="true"
        onClick={handleBackdropClick}
      />
      <div
        className="optical-dialog-layer"
        data-open={open ? "true" : "false"}
        aria-hidden={open ? undefined : "true"}
      >
        <div
          className="optical-dialog optical-liquid-glass optical-dialog-frosted w-full max-w-[440px] rounded-opt-lg"
          data-open={open ? "true" : "false"}
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          aria-describedby={descId}
          aria-busy={busy || undefined}
        >
          <div className="optical-dialog-surface p-5">
            <div className="flex gap-3.5">
              <span
                className={`w-[2px] shrink-0 self-stretch rounded-full ${toneMeta.bar}`}
                aria-hidden="true"
              />
              <div className="min-w-0 flex-1">
                <p className="gab-eyebrow">{toneMeta.eyebrow}</p>
                <h2
                  id={titleId}
                  className="mt-1 text-base font-medium text-ink-primary"
                >
                  {title}
                </h2>
                <p
                  id={descId}
                  className="mt-2 text-xs leading-5 text-ink-secondary"
                >
                  {description}
                </p>

                {details && details.length > 0 ? (
                  <ul className="mt-3 space-y-1.5">
                    {details.map((item, index) => (
                      <li
                        key={`${index}-${item}`}
                        className="flex items-start gap-2 text-[11px] leading-5 text-ink-muted"
                      >
                        <span
                          className="mt-2 h-1 w-1 shrink-0 rounded-full bg-ink-subtle"
                          aria-hidden="true"
                        />
                        <span className="min-w-0 break-words">{item}</span>
                      </li>
                    ))}
                  </ul>
                ) : null}

                <div className="mt-5 flex flex-wrap items-center justify-end gap-2">
                  {secondaryAction ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={secondaryAction.onClick}
                      className="optical-btn-tonal inline-flex h-8 items-center justify-center whitespace-nowrap rounded-full px-3.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {secondaryAction.label}
                    </button>
                  ) : null}
                  <button
                    ref={cancelRef}
                    type="button"
                    disabled={busy}
                    onClick={onCancel}
                    className="optical-btn-tonal inline-flex h-8 items-center justify-center whitespace-nowrap rounded-full px-3.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {cancelLabel}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={onConfirm}
                    className="optical-btn-primary inline-flex h-8 items-center justify-center whitespace-nowrap rounded-full px-3.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {busy ? "处理中…" : confirmLabel}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </>,
    document.body
  );
}

export default ConfirmDialog;
