import { Activity, Download, Minus, Square, X } from "lucide-react";
import type { NavView, RealtimeConnectionState } from "../../api/types.js";
import {
  executeTauriCloseFlow,
  isTauriShell,
  minimizeTauriWindow,
  toggleMaximizeTauriWindow,
} from "../../lib/tauri.js";
import {
  OpticalSegmentedControl,
  useOpticalConfig,
  type OpticalSegmentedOption,
  type OpticalTheme,
} from "../../optical/react/index.js";
import { useGabStore } from "../../store/realtimeStore.js";

export interface TopBarProps {
  onNavigate?: (view: NavView) => void;
  diagnosticsOpen?: boolean;
  onToggleDiagnostics?: () => void;
  onAskClose?: () => void | Promise<void>;
}

const THEME_OPTIONS: readonly OpticalSegmentedOption<OpticalTheme>[] = [
  { value: "oled", label: "OLED" },
  { value: "white", label: "White" },
  { value: "deep-cyan", label: "Deep Cyan" },
  { value: "eclipse-red", label: "Eclipse Red" },
];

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

function togglePillClass(active: boolean): string {
  return [
    "optical-tabular inline-flex h-7 min-w-[4.5rem] shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-[11px] font-medium transition-colors duration-150 cursor-pointer",
    active ? "bg-accent-bg text-ink-primary" : "optical-btn-tonal",
  ].join(" ");
}

/**
 * Sticky borderless `.optical-flat-nav` header living outside `#optical-viewport`.
 * Carries the Tauri drag region while marking every interactive control as non-drag.
 */
export function TopBar({
  onNavigate,
  diagnosticsOpen = false,
  onToggleDiagnostics,
  onAskClose,
}: TopBarProps) {
  const { state, selfUpdate, connectionState } = useGabStore();
  const { config, updateConfig } = useOpticalConfig();

  const tauriShell = isTauriShell();
  const versionLabel = selfUpdate?.current_version ?? "v0.7.3";
  const lastCheck = selfUpdate?.last_check ?? null;
  const hasUpdate = Boolean(lastCheck?.has_update);
  const latestVersion = lastCheck?.latest_version ?? "";
  const connection = CONNECTION_META[connectionState];
  const remoteEnabled = Boolean(state.config?.remote?.enabled);
  const anomalyCount = state.anomalies?.length ?? 0;

  const handleThemeChange = (theme: OpticalTheme) => {
    updateConfig({ theme });
  };

  const togglePrism = () => {
    updateConfig({ prism: config.prism === "apo" ? "on" : "apo" });
  };

  const toggleAmbient = () => {
    updateConfig({ ambient: config.ambient === "on" ? "off" : "on" });
  };

  const handleCloseWindow = () => {
    void executeTauriCloseFlow(
      state.config?.settings?.close_to_tray_behavior,
      Boolean(state.tray_status?.active),
      async () => {
        await onAskClose?.();
      }
    );
  };

  return (
    <header className="optical-flat-nav" data-tauri-drag-region data-testid="gab-topbar">
      <div
        className="mx-auto flex min-h-12 max-w-[1440px] flex-wrap items-center gap-2 px-3 py-2 sm:px-4"
        data-tauri-drag-region
      >
        <div className="mr-auto flex min-w-0 items-center gap-2" data-tauri-drag-region>
          <span
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-opt-sm bg-surface-2 font-mono text-[10px] font-semibold text-ink-primary"
            aria-hidden="true"
          >
            GB
          </span>
          <span className="whitespace-nowrap text-sm font-semibold tracking-tight text-ink-primary">
            GAB
          </span>
          <span className="optical-tabular inline-flex h-6 shrink-0 items-center whitespace-nowrap rounded-full bg-surface-2 px-2 font-mono text-[10px] text-ink-muted">
            {versionLabel}
          </span>
          {hasUpdate ? (
            <button
              type="button"
              data-tauri-drag-region="false"
              onClick={() => onNavigate?.("settings")}
              title="前往全局设置查看自更新"
              className="inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-accent-bg px-2.5 text-[11px] font-medium text-accent-fg cursor-pointer transition-colors duration-150 hover:bg-surface-hover"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                发现新版本
                {latestVersion ? ` ${latestVersion}` : ""}
              </span>
            </button>
          ) : null}
        </div>

        <div
          className="flex min-w-0 flex-wrap items-center justify-end gap-2"
          data-tauri-drag-region="false"
        >
          <div
            role="status"
            aria-live="polite"
            title={`实时通道：${connection.label}`}
            className="inline-flex h-7 min-w-[96px] shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full bg-surface-2 px-2.5 text-[11px] text-ink-secondary"
          >
            <span
              className={`h-1.5 w-1.5 shrink-0 rounded-full ${connection.dot}`}
              aria-hidden="true"
            />
            <span className="whitespace-nowrap">{connection.label}</span>
          </div>

          {remoteEnabled ? (
            <span
              className="inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-surface-2 px-2.5 text-[11px] text-ink-muted"
              title="远程访问已启用"
            >
              <span
                className="h-1.5 w-1.5 shrink-0 rounded-full bg-status-info"
                aria-hidden="true"
              />
              远程
            </span>
          ) : null}

          <div data-tauri-drag-region="false" className="shrink-0">
            <OpticalSegmentedControl
              options={THEME_OPTIONS}
              value={config.theme}
              onChange={handleThemeChange}
              ariaLabel="主题模式"
              tabClassName="text-[11px]"
            />
          </div>

          <button
            type="button"
            data-tauri-drag-region="false"
            aria-pressed={config.prism === "apo"}
            onClick={togglePrism}
            className={togglePillClass(config.prism === "apo")}
            title={`切换色散棱镜 / APO 单色聚光（当前：${config.prism === "apo" ? "apo" : "on"}）`}
          >
            <span
              className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                config.prism === "apo" ? "bg-accent-fg" : "bg-ink-subtle"
              }`}
              aria-hidden="true"
            />
            APO
          </button>

          <button
            type="button"
            data-tauri-drag-region="false"
            aria-pressed={config.ambient === "on"}
            onClick={toggleAmbient}
            className={togglePillClass(config.ambient === "on")}
            title={`切换环境光谱呼吸（当前：${config.ambient}）`}
          >
            <span
              className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                config.ambient === "on" ? "bg-accent-fg" : "bg-ink-subtle"
              }`}
              aria-hidden="true"
            />
            Ambient
          </button>

          <button
            type="button"
            data-tauri-drag-region="false"
            aria-label="切换诊断侧栏"
            aria-pressed={diagnosticsOpen}
            title="切换右侧诊断侧栏"
            onClick={() => onToggleDiagnostics?.()}
            className={`inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-xs font-medium cursor-pointer transition-colors duration-150 ${
              diagnosticsOpen ? "bg-accent-bg text-ink-primary" : "optical-btn-tonal"
            }`}
          >
            <Activity className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="hidden sm:inline">诊断</span>
            {anomalyCount > 0 ? (
              <span className="optical-tabular inline-flex h-5 min-w-[20px] items-center justify-center whitespace-nowrap rounded-full bg-status-danger px-1.5 font-mono text-[10px] font-semibold text-canvas">
                {anomalyCount}
              </span>
            ) : null}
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
                className="optical-btn-ghost inline-flex h-7 w-7 items-center justify-center rounded-full cursor-pointer"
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
                className="optical-btn-ghost inline-flex h-7 w-7 items-center justify-center rounded-full cursor-pointer"
              >
                <Square className="h-3 w-3" aria-hidden="true" />
              </button>
              <button
                type="button"
                data-tauri-drag-region="false"
                aria-label="关闭窗口"
                title="关闭窗口"
                onClick={handleCloseWindow}
                className="optical-btn-ghost inline-flex h-7 w-7 items-center justify-center rounded-full cursor-pointer"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          ) : (
            <a
              href="/legacy"
              data-tauri-drag-region="false"
              className="optical-btn-tonal inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-xs font-medium"
            >
              旧版控制台
              <span className="font-mono text-[10px] text-ink-muted" aria-hidden="true">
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
