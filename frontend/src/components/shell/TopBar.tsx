import { useState } from "react";
import { Download, Minus, Smartphone, Square, X } from "lucide-react";
import type { NavView, RealtimeConnectionState } from "../../api/types.js";
import {
  executeTauriCloseFlow,
  isTauriShell,
  minimizeTauriWindow,
  toggleMaximizeTauriWindow,
} from "../../lib/tauri.js";
import { useGabStore } from "../../store/realtimeStore.js";

export interface TopBarProps {
  onNavigate?: (view: NavView) => void;
  onOpenRemote?: () => void;
  onAskClose?: () => void | Promise<void>;
}

const CONNECTION_META: Record<
  RealtimeConnectionState,
  { label: string; dot: string }
> = {
  connecting: { label: "重连中...", dot: "bg-status-warning" },
  connected: { label: "服务在线", dot: "bg-status-success" },
  reconnecting: { label: "重连中...", dot: "bg-status-warning" },
  polling: { label: "轮询模式", dot: "bg-status-info" },
  disconnected: { label: "已断开", dot: "bg-status-danger" },
};

function normalizeVersionLabel(raw: string | undefined): string {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return "v0.7.3";
  return trimmed.startsWith("v") ? trimmed : `v${trimmed}`;
}

/**
 * Sticky borderless `.optical-flat-nav` header living outside `#optical-viewport`.
 * Carries the Tauri drag region while marking every interactive control as non-drag.
 */
export function TopBar({
  onNavigate,
  onOpenRemote,
  onAskClose,
}: TopBarProps) {
  const { state, selfUpdate, connectionState, authStatus, openSettingsTab } =
    useGabStore();
  const [brandIconFailed, setBrandIconFailed] = useState(false);

  const tauriShell = isTauriShell();
  const versionLabel = normalizeVersionLabel(
    selfUpdate?.current_version ?? "0.7.3"
  );
  const lastCheck = selfUpdate?.last_check ?? null;
  const hasUpdate = Boolean(lastCheck?.has_update);
  const latestVersion = lastCheck?.latest_version ?? "";
  const connection = CONNECTION_META[connectionState];
  const remoteEnabled = Boolean(
    state.config?.remote?.enabled ?? authStatus?.remote_enabled
  );

  const handleOpenRemote = () => {
    if (onOpenRemote) {
      onOpenRemote();
      return;
    }
    openSettingsTab("remote");
  };

  const handleCloseWindow = () => {
    void executeTauriCloseFlow({
      behavior: state.config?.settings?.close_to_tray_behavior,
      trayRunning: Boolean(state.tray_status?.active),
      trayActive: Boolean(state.tray_status?.active),
      runningTools: state.running_tools,
      queueRunning: Boolean(state.queue_state?.running),
      onAsk: async () => {
        await onAskClose?.();
      },
    });
  };

  return (
    <header
      className="optical-flat-nav border-b border-divider bg-surface-1"
      data-tauri-drag-region
      data-testid="gab-topbar"
    >
      <div
        className="mx-auto flex min-h-12 max-w-[1680px] flex-wrap items-center gap-2 px-3 py-2 sm:px-4"
        data-tauri-drag-region
      >
        <div
          className="mr-auto flex min-w-0 items-center gap-2"
          data-tauri-drag-region
        >
          {brandIconFailed ? (
            <span
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-surface-2 font-mono text-xs font-semibold text-ink-primary"
              aria-hidden="true"
            >
              GB
            </span>
          ) : (
            <img
              src="/static/assets/pwa-192.png"
              alt="GAB"
              className="h-7 w-7 rounded-lg object-contain shrink-0"
              onError={() => setBrandIconFailed(true)}
            />
          )}
          <span className="hidden whitespace-nowrap text-[13px] font-semibold tracking-tight text-ink-primary sm:inline">
            GameAutomationBox
          </span>
          <span className="whitespace-nowrap text-[13px] font-semibold tracking-tight text-ink-primary sm:hidden">
            GAB
          </span>
          <button
            type="button"
            data-tauri-drag-region="false"
            onClick={() => onNavigate?.("settings")}
            title={hasUpdate ? "前往全局设置查看自更新" : "查看版本与更新"}
            className="group inline-flex min-h-7 shrink-0 cursor-pointer items-center rounded-lg px-0.5 transition-colors duration-150 hover:bg-[rgba(16,185,129,0.10)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-fg/50"
          >
            <span className="gab-badge gab-badge-green optical-tabular font-mono tabular-nums">
              {versionLabel}
            </span>
          </button>
          {hasUpdate ? (
            <button
              type="button"
              data-tauri-drag-region="false"
              onClick={() => onNavigate?.("settings")}
              title="前往全局设置查看自更新"
              className="gab-btn gab-btn-blue-outline shrink-0 cursor-pointer whitespace-nowrap"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                发现新版本
                {latestVersion ? ` ${latestVersion}` : ""}
              </span>
            </button>
          ) : null}
          <span className="hidden border-l border-divider pl-2.5 text-xs whitespace-nowrap text-ink-secondary xl:inline">
            二游自动化日常控制台
          </span>
        </div>

        <div
          className="flex min-w-0 flex-wrap items-center justify-end gap-2"
          data-tauri-drag-region="false"
        >
          <div
            role="status"
            aria-live="polite"
            title={`实时通道：${connection.label}`}
            className="inline-flex h-7 min-w-[96px] shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-md bg-surface-2 px-2.5 text-xs text-ink-secondary"
          >
            <span
              className={`h-1.5 w-1.5 shrink-0 rounded-full ${connection.dot}`}
              aria-hidden="true"
            />
            <span className="whitespace-nowrap">{connection.label}</span>
          </div>

          <button
            id="btnRemotePortalTop"
            type="button"
            data-tauri-drag-region="false"
            onClick={handleOpenRemote}
            title="配置安卓移动入口与局域网/远程扫码控制"
            className="optical-btn-tonal inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-[13px] font-medium"
          >
            <Smartphone className="h-3.5 w-3.5" aria-hidden="true" />
            <span>安卓入口</span>
            <span
              id="remoteTopDot"
              aria-hidden="true"
              className={`h-1.5 w-1.5 shrink-0 rounded-full transition-colors duration-200 ${
                remoteEnabled
                  ? "bg-status-success ring-2 ring-status-success/25"
                  : "bg-ink-subtle"
              }`}
            />
          </button>

          {tauriShell ? (
            <div
              className="flex shrink-0 items-center gap-1"
              data-tauri-drag-region="false"
            >
              <button
                type="button"
                data-tauri-drag-region="false"
                aria-label="最小化窗口"
                title="最小化窗口"
                onClick={() => {
                  void minimizeTauriWindow();
                }}
                className="optical-btn-ghost inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg"
              >
                <Minus className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                data-tauri-drag-region="false"
                aria-label="最大化或还原窗口"
                title="最大化或还原窗口"
                onClick={() => {
                  void toggleMaximizeTauriWindow();
                }}
                className="optical-btn-ghost inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg"
              >
                <Square className="h-3 w-3" aria-hidden="true" />
              </button>
              <button
                type="button"
                data-tauri-drag-region="false"
                aria-label="关闭窗口"
                title="关闭窗口"
                onClick={handleCloseWindow}
                className="optical-btn-ghost inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          ) : (
            <a
              href="/legacy"
              data-tauri-drag-region="false"
              className="optical-btn-tonal inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-[13px] font-medium"
            >
              旧版控制台
              <span
                className="font-mono text-xs text-ink-muted"
                aria-hidden="true"
              >
                /
              </span>
            </a>
          )}
        </div>
      </div>
    </header>
  );
}

export default TopBar;
