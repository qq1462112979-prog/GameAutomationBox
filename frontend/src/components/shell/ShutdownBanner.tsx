import { useState } from "react";
import { TriangleAlert } from "lucide-react";
import { cancelShutdown } from "../../api/client.js";
import { OpticalCollapse } from "../../optical/react/index.js";
import { useGabStore, useGabToast } from "../../store/realtimeStore.js";

function describeError(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return "请稍后重试";
}

/**
 * Auto-shutdown countdown strip using measured-height `OpticalCollapse`.
 * The `pt-3` gap lives inside the collapsible child (Zero-Gap rule).
 */
export function ShutdownBanner() {
  const { shutdownRemaining, refreshState } = useGabStore();
  const toast = useGabToast();
  const [cancelling, setCancelling] = useState(false);

  const handleCancel = async () => {
    if (cancelling) return;
    setCancelling(true);
    try {
      const res = await cancelShutdown();
      if (res.success === false) {
        toast({
          type: "error",
          title: "取消自动关机失败",
          description: res.error || res.message || "后端返回失败",
        });
        return;
      }
      toast({
        type: "success",
        title: "已取消自动关机",
        description: res.message || "系统自动关机计划已取消",
      });
      void refreshState();
    } catch (error) {
      toast({
        type: "error",
        title: "取消自动关机失败",
        description: describeError(error),
      });
    } finally {
      setCancelling(false);
    }
  };

  return (
    <OpticalCollapse open={shutdownRemaining > 0} allowOverflowWhenSettled>
      <div className="pt-3" data-testid="shutdown-banner">
        <div
          className="flex flex-wrap items-center gap-3 rounded-opt-lg bg-surface-2 px-4 py-2.5 shadow-[var(--gab-shadow-modal)]"
          role="alert"
          aria-live="assertive"
        >
          <span
            className="h-8 w-[2px] shrink-0 rounded-opt-md bg-status-danger"
            aria-hidden="true"
          />
          <TriangleAlert
            className="h-4 w-4 shrink-0 text-status-danger"
            aria-hidden="true"
          />
          <p className="optical-tabular min-w-0 flex-1 whitespace-nowrap text-xs font-medium text-ink-primary">
            电脑将在 {shutdownRemaining} 秒后自动关机
          </p>
          <button
            type="button"
            disabled={cancelling}
            onClick={() => {
              void handleCancel();
            }}
            className="optical-btn-tonal inline-flex h-8 shrink-0 items-center justify-center whitespace-nowrap rounded-opt-md px-3.5 text-xs font-medium disabled:cursor-not-allowed "
          >
            {cancelling ? "取消中…" : "取消关机"}
          </button>
        </div>
      </div>
    </OpticalCollapse>
  );
}

export default ShutdownBanner;
