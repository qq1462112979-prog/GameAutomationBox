import { Download, Pause, RefreshCw } from "lucide-react";
import type { ToolUpdateProgressState } from "../../hooks/useToolUpdateRunner.js";
import { GabButton } from "../ui/index.js";

export interface ToolUpdateActionButtonProps {
  hasUpdate: boolean;
  latestVersion?: string;
  checkingUpdate?: boolean;
  updating?: boolean;
  progress?: ToolUpdateProgressState | null;
  onCheckUpdate: () => void;
  onExecuteUpdate: () => void;
  onCancelUpdate?: () => void;
}

const RING_RADIUS = 9.5;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

function buildProgressTitle(
  progress: ToolUpdateProgressState | null | undefined,
  percent: number,
  canCancel: boolean,
  isCancelling: boolean
): string {
  if (isCancelling) return "正在中止更新并清理临时文件…";
  const base =
    progress?.message?.trim() ||
    (progress?.status === "extracting"
      ? "正在解压并覆盖安装…"
      : progress?.status === "preparing"
        ? "正在准备更新…"
        : `正在更新工具本体 (${percent}%)`);
  if (!canCancel) {
    return `${base}（覆盖安装阶段不可中止）`;
  }
  return `${base} · 点击中止更新`;
}

/**
 * Tool card update control with smooth cross-transition between:
 * - Idle state: `Download` (update available) or `RefreshCw` (check update)
 * - Active update state: disabled/non-selectable original button replaced by
 *   a circular SVG progress ring wrapping a centered Pause/cancel button.
 */
export function ToolUpdateActionButton({
  hasUpdate,
  latestVersion,
  checkingUpdate = false,
  updating = false,
  progress,
  onCheckUpdate,
  onExecuteUpdate,
  onCancelUpdate,
}: ToolUpdateActionButtonProps) {
  const active = updating || progress?.active === true;
  const status = (progress?.status ?? "").trim().toLowerCase();
  const percent = progress ? Math.max(0, Math.min(100, Math.round(progress.percent))) : 0;
  const isCancelling = progress?.isCancelling === true || status === "cancelling";
  const canCancel =
    active &&
    !isCancelling &&
    Boolean(onCancelUpdate) &&
    progress?.cancellable !== false;
  const indeterminate =
    !active ||
    isCancelling ||
    status === "preparing" ||
    status === "extracting" ||
    (status === "downloading" && percent <= 0);

  const dashOffset = indeterminate
    ? RING_CIRCUMFERENCE * 0.72
    : RING_CIRCUMFERENCE * (1 - Math.max(4, percent) / 100);

  const progressTitle = buildProgressTitle(progress, percent, canCancel, isCancelling);
  const progressAriaLabel = isCancelling
    ? "正在中止更新"
    : canCancel
      ? `中止更新 (${percent}%)`
      : `更新中 ${percent}%`;

  return (
    <span
      className="gab-update-slot"
      data-updating={active ? "true" : "false"}
    >
      {/* Idle layer: becomes non-interactive & unselectable during active update */}
      <span
        className="gab-update-layer gab-update-layer-idle"
        data-visible={active ? "false" : "true"}
        aria-hidden={active || undefined}
      >
        {hasUpdate ? (
          <GabButton
            size="sm"
            variant="ghost"
            iconOnly
            className="text-accent-fg"
            onClick={onExecuteUpdate}
            disabled={checkingUpdate || active}
            tabIndex={active ? -1 : undefined}
            title={latestVersion ? `更新工具本体 (${latestVersion})` : "更新工具本体"}
            aria-label="更新本体"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
          </GabButton>
        ) : (
          <GabButton
            size="sm"
            variant="ghost"
            iconOnly
            onClick={onCheckUpdate}
            disabled={checkingUpdate || active}
            tabIndex={active ? -1 : undefined}
            aria-busy={checkingUpdate || undefined}
            title="检测工具更新"
            aria-label="检测更新"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${checkingUpdate ? "animate-spin" : ""}`.trim()}
              aria-hidden="true"
            />
          </GabButton>
        )}
      </span>

      {/* Active layer: circular progress ring + centered pause/cancel control */}
      <span
        className="gab-update-layer gab-update-layer-progress"
        data-visible={active ? "true" : "false"}
        aria-hidden={!active || undefined}
      >
        <button
          type="button"
          className="gab-update-progress-btn"
          onClick={(event) => {
            event.stopPropagation();
            if (canCancel && onCancelUpdate) {
              onCancelUpdate();
            }
          }}
          disabled={!canCancel}
          tabIndex={active ? 0 : -1}
          aria-busy={active || undefined}
          aria-label={progressAriaLabel}
          title={progressTitle}
          data-cancelling={isCancelling ? "true" : "false"}
          data-cancellable={canCancel ? "true" : "false"}
          data-indeterminate={indeterminate ? "true" : "false"}
        >
          <svg
            className={`gab-update-ring-svg ${
              indeterminate ? "gab-update-ring-indeterminate" : ""
            }`.trim()}
            viewBox="0 0 24 24"
            aria-hidden="true"
          >
            <circle
              className="gab-update-ring-track"
              cx="12"
              cy="12"
              r={RING_RADIUS}
            />
            <circle
              className="gab-update-ring-arc"
              cx="12"
              cy="12"
              r={RING_RADIUS}
              strokeDasharray={RING_CIRCUMFERENCE}
              strokeDashoffset={dashOffset}
            />
          </svg>
          <Pause
            className="gab-update-pause-icon h-2.5 w-2.5"
            aria-hidden="true"
          />
        </button>
      </span>
    </span>
  );
}

export default ToolUpdateActionButton;
