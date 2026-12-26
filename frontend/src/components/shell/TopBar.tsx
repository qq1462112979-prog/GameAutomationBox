import type { ReactNode } from "react";
import {
  Download,
  LayoutDashboard,
  Minus,
  Monitor,
  PanelRightClose,
  PanelRightOpen,
  Settings,
  Square,
  Terminal,
  X,
} from "lucide-react";
import type { NavView } from "../../api/types.js";
import {
  executeTauriCloseFlow,
  isTauriShell,
  minimizeTauriWindow,
  toggleMaximizeTauriWindow,
} from "../../lib/tauri.js";
import {
  setActiveTab,
  setRightRailOpen,
  useActiveTab,
  useAppMeta,
  useQueueState,
  useRuntimeSelector,
  useSettings,
  useToolStates,
  useUiSelector,
  useWsStatus,
  type WsStatus,
} from "../../store/index.js";
import { GabButton } from "../ui/index.js";

export interface TopBarProps {
  onNavigate?: (view: NavView) => void;
  onAskClose?: () => void | Promise<void>;
}

type ConnectionDisplayState = WsStatus | "polling";

const CONNECTION_META: Record<
  ConnectionDisplayState,
  { label: string; dot: string; text: string }
> = {
  connecting: {
    label: "连接中...",
    dot: "bg-status-warning",
    text: "text-status-warning",
  },
  connected: {
    label: "服务在线",
    dot: "bg-status-success",
    text: "text-status-success",
  },
  reconnecting: {
    label: "重连中...",
    dot: "bg-status-warning",
    text: "text-status-warning",
  },
  polling: {
    label: "轮询模式",
    dot: "bg-status-info",
    text: "text-status-info",
  },
  disconnected: {
    label: "已断开",
    dot: "bg-status-danger",
    text: "text-status-danger",
  },
};

interface TopNavItem {
  id: NavView;
  label: string;
  icon: ReactNode;
}

const TOP_NAV_ITEMS: readonly TopNavItem[] = [
  {
    id: "dashboard",
    label: "任务序列",
    icon: <LayoutDashboard className="h-4 w-4" aria-hidden="true" />,
  },
  {
    id: "tools",
    label: "脚本库",
    icon: <Terminal className="h-4 w-4" aria-hidden="true" />,
  },
  {
    id: "webui",
    label: "WebUI",
    icon: <Monitor className="h-4 w-4" aria-hidden="true" />,
  },
  {
    id: "settings",
    label: "全局设置",
    icon: <Settings className="h-4 w-4" aria-hidden="true" />,
  },
];

const TOP_NAV_ITEM_CLASS =
  "gab-focus-text gab-type-card inline-flex h-8 shrink-0 cursor-pointer items-center gap-2 whitespace-nowrap rounded-opt-md px-2.5 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ink-subtle";

/**
 * Single-row Optical frosted glass TopBar (`.optical-flat-nav`).
 * Overlays the top edge (`fixed inset-x-0 top-0`) outside `#optical-viewport` so
 * scrolled content refracts authentically through `backdrop-filter: blur(18px) saturate(165%)`
 * and overlay DOF recession stays synchronized.
 */
export function TopBar({
  onNavigate,
  onAskClose,
}: TopBarProps) {
  const settings = useSettings();
  const appMeta = useAppMeta();
  const wsStatus = useWsStatus();
  const pollingFallback = useRuntimeSelector((s) => s.pollingFallback);
  const trayStatus = useRuntimeSelector((s) => s.trayStatus);
  const toolStates = useToolStates();
  const queueState = useQueueState();
  const activeTab = useActiveTab();
  const rightRailOpen = useUiSelector((s) => s.rightRailOpen);

  const tauriShell = isTauriShell();
  const selfUpdate = appMeta.selfUpdate;
  const lastCheck = selfUpdate?.last_check ?? null;
  const hasUpdate = Boolean(lastCheck?.has_update);
  const latestVersion = lastCheck?.latest_version ?? "";

  const displayConnection: ConnectionDisplayState =
    pollingFallback && wsStatus !== "connected" ? "polling" : wsStatus;
  const connection = CONNECTION_META[displayConnection];
  const showConnectionWarning =
    displayConnection === "reconnecting" ||
    displayConnection === "polling" ||
    displayConnection === "disconnected";

  const trayActive = Boolean(trayStatus.active || appMeta.trayStatus.active);

  const handleNavigate = (view: NavView) => {
    if (onNavigate) {
      onNavigate(view);
      return;
    }
    setActiveTab(view);
  };

  const handleCloseWindow = () => {
    void executeTauriCloseFlow({
      behavior: settings.close_to_tray_behavior,
      trayRunning: trayActive,
      trayActive,
      runningTools: toolStates,
      queueRunning: Boolean(queueState.running),
      onAsk: async () => {
        await onAskClose?.();
      },
    });
  };

  return (
    <header
      className="optical-flat-nav fixed inset-x-0 top-0 z-50 h-12"
      data-tauri-drag-region
      data-testid="gab-topbar"
      data-connection-state={displayConnection}
    >
      <div
        className="flex h-full w-full items-center gap-3 px-3"
        data-tauri-drag-region
      >
        {/* Far-left brand: single clean 24px logo only */}
        <button
          type="button"
          data-tauri-drag-region="false"
          onClick={() => handleNavigate("dashboard")}
          aria-label="返回任务序列首页"
          title="GameAutomationBox"
          className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-opt-md transition-colors duration-150 hover:bg-surface-hover focus-visible:outline-[1.5px] focus-visible:outline-offset-2 focus-visible:outline-[var(--opt-focus-outline)]"
        >
          <svg
            viewBox="0 0 64 64"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
            className="h-5 w-5 shrink-0 text-ink-primary"
            aria-hidden="true"
          >
            <polygon
              points="32,10 42.08,27.47 15.86,37.96"
              fill="currentColor"
            />
            <polygon
              points="11.81,44.98 44.62,31.85 57,53.3 7,53.3"
              fill="currentColor"
              fillOpacity="0.44"
            />
          </svg>
        </button>

        {/* Left-aligned primary navigation: pure text luminance, zero badges/pills */}
        <nav
          aria-label="主导航"
          data-tauri-drag-region="false"
          className="gab-no-scrollbar flex min-w-0 items-center gap-1 overflow-x-auto"
        >
          {TOP_NAV_ITEMS.map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                data-tauri-drag-region="false"
                data-active={active ? "true" : undefined}
                aria-current={active ? "page" : undefined}
                onClick={() => handleNavigate(item.id)}
                className={TOP_NAV_ITEM_CLASS}
              >
                <span
                  className="inline-flex h-4 w-4 shrink-0 items-center justify-center"
                  aria-hidden="true"
                >
                  {item.icon}
                </span>
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        {/* Flexible middle drag spacer */}
        <div
          className="min-w-0 flex-1 self-stretch"
          data-tauri-drag-region
        />

        {/* Right controls */}
        <div
          className="flex shrink-0 items-center gap-1.5"
          data-tauri-drag-region="false"
        >
          {showConnectionWarning ? (
            <div
              role="status"
              aria-live="polite"
              title={`实时通道：${connection.label}`}
              className={`inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap px-1.5 text-xs font-medium ${connection.text}`}
            >
              <span
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${connection.dot}`}
                aria-hidden="true"
              />
              <span className="whitespace-nowrap">{connection.label}</span>
            </div>
          ) : null}

          {hasUpdate ? (
            <button
              type="button"
              data-tauri-drag-region="false"
              onClick={() => handleNavigate("settings")}
              title={
                latestVersion
                  ? `发现新版本 ${latestVersion}，前往全局设置查看`
                  : "前往全局设置查看自更新"
              }
              className="gab-focus-text inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-opt-md px-2 text-xs font-medium focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ink-subtle"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">发现新版本</span>
            </button>
          ) : null}

          <GabButton
            variant="ghost"
            size="sm"
            iconOnly
            data-tauri-drag-region="false"
            onClick={() => setRightRailOpen(!rightRailOpen)}
            aria-label={rightRailOpen ? "收起右侧诊断栏" : "展开右侧诊断栏"}
            aria-expanded={rightRailOpen}
            title={rightRailOpen ? "收起右侧诊断栏" : "展开右侧诊断栏"}
          >
            {rightRailOpen ? (
              <PanelRightClose className="h-4 w-4" aria-hidden="true" />
            ) : (
              <PanelRightOpen className="h-4 w-4" aria-hidden="true" />
            )}
          </GabButton>

          {tauriShell ? (
            <div
              className="flex shrink-0 items-center gap-0.5"
              data-tauri-drag-region="false"
            >
              <GabButton
                variant="ghost"
                size="sm"
                iconOnly
                data-tauri-drag-region="false"
                aria-label="最小化窗口"
                title="最小化窗口"
                onClick={() => {
                  void minimizeTauriWindow();
                }}
              >
                <Minus className="h-3.5 w-3.5" aria-hidden="true" />
              </GabButton>
              <GabButton
                variant="ghost"
                size="sm"
                iconOnly
                data-tauri-drag-region="false"
                aria-label="最大化或还原窗口"
                title="最大化或还原窗口"
                onClick={() => {
                  void toggleMaximizeTauriWindow();
                }}
              >
                <Square className="h-3 w-3" aria-hidden="true" />
              </GabButton>
              <GabButton
                variant="ghost"
                size="sm"
                iconOnly
                data-tauri-drag-region="false"
                aria-label="关闭窗口"
                title="关闭窗口"
                onClick={handleCloseWindow}
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </GabButton>
            </div>
          ) : (
            <a
              href="/legacy"
              data-tauri-drag-region="false"
              className="gab-focus-text inline-flex h-7 shrink-0 items-center gap-1 rounded-opt-md px-2 text-xs font-medium"
            >
              旧版控制台
            </a>
          )}
        </div>
      </div>
    </header>
  );
}

export default TopBar;
