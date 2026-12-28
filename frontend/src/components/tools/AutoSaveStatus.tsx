import {
  OpticalSaveStatus,
  type OpticalSaveStatusLabelMap,
} from "../../optical/react/index.js";
import type { AutoSaveStatus as AutoSaveStatusValue } from "../../hooks/useAutoSave.js";

export interface AutoSaveStatusIndicatorProps {
  status: AutoSaveStatusValue;
  errorMessage?: string | null;
  className?: string;
}

const GAB_AUTO_SAVE_LABELS: OpticalSaveStatusLabelMap = {
  idle: "",
  pending: "同步中…",
  saving: "同步中…",
  saved: "已同步",
  error: "同步失败",
};

/**
 * Quiet auto-save sync indicator (`同步中… / 已同步 / 同步失败` + inline error)
 * delegating to upstream `OpticalSaveStatus`. Renders a stable inline slot so
 * callers can keep it mounted permanently; intentionally omits `role="status"`.
 */
export function AutoSaveStatusIndicator({
  status,
  errorMessage,
  className = "",
}: AutoSaveStatusIndicatorProps) {
  return (
    <OpticalSaveStatus
      status={status}
      errorMessage={errorMessage}
      labels={GAB_AUTO_SAVE_LABELS}
      className={`gab-type-meta ${className}`.trim()}
    />
  );
}

export default AutoSaveStatusIndicator;
