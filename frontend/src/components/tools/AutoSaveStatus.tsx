import { TriangleAlert } from "lucide-react";
import type { AutoSaveStatus as AutoSaveStatusValue } from "../../hooks/useAutoSave.js";

export interface AutoSaveStatusIndicatorProps {
  status: AutoSaveStatusValue;
  errorMessage?: string | null;
  className?: string;
}

/**
 * Quiet auto-save sync indicator (`保存中… / 已同步` + inline error).
 * Renders a stable inline slot (no mount/unmount churn, no animated spinner
 * flicker or layout jump) so callers can keep it mounted permanently.
 * Intentionally omits `role="status"` so it never collides with views that
 * expose their own primary status regions.
 */
export function AutoSaveStatusIndicator({
  status,
  errorMessage,
  className = "",
}: AutoSaveStatusIndicatorProps) {
  const isError = status === "error";
  const isIdle = status === "idle";
  const label =
    status === "saving" ? "保存中…" : status === "saved" ? "已同步" : "已同步";
  const dotClass =
    status === "saving" ? "bg-status-info" : "bg-status-success";
  return (
    <span
      aria-live="polite"
      aria-hidden={isIdle ? true : undefined}
      title={isError ? errorMessage ?? undefined : undefined}
      className={`gab-type-meta inline-flex min-h-[1.25rem] min-w-[4.25rem] shrink-0 items-center justify-end gap-1.5 transition-opacity duration-150 ${
        isIdle ? "pointer-events-none select-none opacity-0" : "opacity-100"
      } ${isError ? "text-status-danger" : "text-ink-muted"} ${className}`.trim()}
    >
      {isError ? (
        <>
          <TriangleAlert
            className="h-3 w-3 shrink-0 text-status-danger"
            aria-hidden="true"
          />
          <span className="min-w-0 truncate text-status-danger">
            {errorMessage || "保存失败"}
          </span>
        </>
      ) : (
        <>
          <span
            className={`h-1.5 w-1.5 shrink-0 rounded-full ${dotClass}`}
            aria-hidden="true"
          />
          <span className="shrink-0">{label}</span>
        </>
      )}
    </span>
  );
}

export default AutoSaveStatusIndicator;
