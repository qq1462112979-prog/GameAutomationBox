import { useEffect, useState } from "react";
import { TriangleAlert } from "lucide-react";
import { cancelShutdown } from "../../api/client.js";
import { OpticalCollapse } from "../../optical/react/index.js";
import {
  runtimeStore,
  useShutdownRemaining,
} from "../../store/index.js";
import { useToast } from "../overlay/index.js";
import { describeError } from "../ui/FormPrimitives.js";
import { GabButton } from "../ui/index.js";

/**
 * Auto-shutdown countdown strip using measured-height `OpticalCollapse`.
 * The `pt-3` gap lives inside the collapsible child (Zero-Gap rule).
 */
export function ShutdownBanner() {
  const shutdownRemaining = useShutdownRemaining();
  const toast = useToast();
  const [cancelling, setCancelling] = useState(false);

  const active = shutdownRemaining > 0;

  // Smooth local 1-second countdown between WebSocket updates.
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => {
      runtimeStore.tickShutdownCountdown();
    }, 1000);
    return () => {
      window.clearInterval(timer);
    };
  }, [active]);

  const handleCancel = async () => {
    if (cancelling) return;
    setCancelling(true);
    try {
      const res = await cancelShutdown();
      if (res.success === false) {
        toast.error(
          "取消自动关机失败",
          res.error || res.message || "后端返回失败",
        );
        return;
      }
      runtimeStore.setShutdownRemainingSeconds(0);
      toast.success(
        "已取消自动关机",
        res.message || "系统自动关机计划已取消",
      );
      void runtimeStore.refreshRuntime().catch(() => {});
    } catch (error) {
      toast.error("取消自动关机失败", describeError(error, "请稍后重试"));
    } finally {
      setCancelling(false);
    }
  };

  return (
    <OpticalCollapse open={active} allowOverflowWhenSettled>
      <div className="pb-3" data-testid="shutdown-banner">
        <div
          className="optical-liquid-glass flex flex-wrap items-center gap-3 rounded-opt-lg bg-surface-2 px-4 py-2.5 shadow-[var(--gab-shadow-modal)]"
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
          <GabButton
            variant="tonal"
            size="md"
            disabled={cancelling}
            onClick={() => {
              void handleCancel();
            }}
          >
            {cancelling ? "取消中…" : "取消关机"}
          </GabButton>
        </div>
      </div>
    </OpticalCollapse>
  );
}

export default ShutdownBanner;
