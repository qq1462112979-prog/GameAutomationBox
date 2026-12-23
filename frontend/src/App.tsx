import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  Activity,
  ChevronLeft,
  Cpu,
  LayoutDashboard,
  ListChecks,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Settings,
  SlidersHorizontal,
  Smartphone,
  Terminal,
  Zap,
} from "lucide-react";
import { exitGab, notifyTray } from "./api/client.js";
import {
  ContextMenuProvider,
  buildEditableContextMenuItems,
  isEditableContextTarget,
  useContextMenu,
  type ContextMenuItem,
} from "./components/common/ContextMenu.js";
import { DashboardView } from "./components/dashboard/DashboardView.js";
import {
  DiagnosticsRail,
  type ConfirmRequest,
} from "./components/diagnostics/DiagnosticsRail.js";
import { SettingsView } from "./components/settings/SettingsView.js";
import {
  ConfirmDialog,
  type ConfirmDialogSecondaryAction,
  type ConfirmDialogTone,
} from "./components/shell/ConfirmDialog.js";
import { LeftNav } from "./components/shell/LeftNav.js";
import { RemoteAuthModal } from "./components/shell/RemoteAuthModal.js";
import { ShutdownBanner } from "./components/shell/ShutdownBanner.js";
import { TopBar } from "./components/shell/TopBar.js";
import { ToolsWorkspaceView } from "./components/tools/ToolsWorkspaceView.js";
import { WebuiView } from "./components/webui/WebuiView.js";
import { closeTauriWindow } from "./lib/tauri.js";
import {
  STORAGE_SIDEBAR_COLLAPSED,
  usePersistedBoolean,
} from "./lib/uiMemory.js";
import {
  useGabStore,
  type RightRailTab,
} from "./store/realtimeStore.js";

export const ACTIVE_VIEW_STORAGE_KEY = "gab_next_active_view";
export const RAIL_OPEN_STORAGE_KEY = "gab_next_rail_open";

interface AppConfirmRequest {
  title: string;
  message: string;
  confirmLabel: string;
  tone: ConfirmDialogTone;
  details?: string[];
  secondaryAction?: ConfirmDialogSecondaryAction;
  onConfirm: () => void | Promise<void>;
}

interface RailQuickAction {
  tab: RightRailTab;
  label: string;
  icon: ReactNode;
}

const RAIL_QUICK_ACTIONS: readonly RailQuickAction[] = [
  {
    tab: "all",
    label: "全部监控",
    icon: <ListChecks className="h-4 w-4" aria-hidden="true" />,
  },
  {
    tab: "processes",
    label: "进程监控",
    icon: <Cpu className="h-4 w-4" aria-hidden="true" />,
  },
  {
    tab: "terminal",
    label: "终端日志",
    icon: <Terminal className="h-4 w-4" aria-hidden="true" />,
  },
  {
    tab: "diagnostics",
    label: "异常诊断",
    icon: <Activity className="h-4 w-4" aria-hidden="true" />,
  },
];

const LEGACY_RAIL_TAB: Record<RightRailTab, string> = {
  all: "all",
  processes: "procs",
  terminal: "monitor",
  diagnostics: "diagnostics",
};

function AppShell() {
  const {
    state,
    activeView,
    setActiveView,
    settingsSubTab,
    openSettingsTab,
    refreshState,
    rightRailTab,
    rightRailCollapsed,
    rightRailWide,
    setRightRailCollapsed,
    focusRightSection,
  } = useGabStore();
  const { openMenu } = useContextMenu();
  const mainRef = useRef<HTMLElement | null>(null);

  const [sidebarCollapsed, setSidebarCollapsed] = usePersistedBoolean(
    STORAGE_SIDEBAR_COLLAPSED,
    false
  );
  const [confirmRequest, setConfirmRequest] = useState<AppConfirmRequest | null>(
    null
  );
  const [confirmBusy, setConfirmBusy] = useState(false);

  // Preserve the legacy rail-open storage flag consumed by older shells.
  useEffect(() => {
    try {
      window.localStorage.setItem(
        RAIL_OPEN_STORAGE_KEY,
        String(!rightRailCollapsed)
      );
    } catch {
      // localStorage unavailable: keep in-memory rail state only.
    }
  }, [rightRailCollapsed]);

  // Reset the scroll container whenever the active view changes to avoid
  // carrying the previous view's scroll offset into a newly opened view.
  useEffect(() => {
    try {
      mainRef.current?.scrollTo?.({ top: 0 });
    } catch {
      if (mainRef.current) mainRef.current.scrollTop = 0;
    }
    if (typeof window !== "undefined" && typeof window.scrollTo === "function") {
      try {
        window.scrollTo(0, 0);
      } catch {
        // Ignore environments that do not implement window scrolling.
      }
    }
  }, [activeView]);

  // Global context-menu dispatcher. Specific workspace cards/steps can call
  // `event.preventDefault()` in their own handlers to take priority.
  useEffect(() => {
    const handleContextMenu = (event: MouseEvent) => {
      if (event.defaultPrevented) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest("[data-context-menu='true']")) {
        event.preventDefault();
        return;
      }

      // 100% takeover: suppress native WebView/browser context menu everywhere.
      event.preventDefault();

      const editable = isEditableContextTarget(event.target);
      if (editable) {
        openMenu(event, buildEditableContextMenuItems(editable), {
          key: "editable",
          targetId: editable.id || undefined,
        });
        return;
      }

      const iconClass = "h-3.5 w-3.5 shrink-0";
      const items: ContextMenuItem[] = [
        {
          id: "workspace-refresh",
          label: "刷新全量状态",
          hint: "同步",
          icon: <RefreshCw className={iconClass} aria-hidden="true" />,
          onSelect: () => {
            void refreshState();
          },
        },
        {
          id: "workspace-dashboard",
          label: "前往控制台",
          icon: <LayoutDashboard className={iconClass} aria-hidden="true" />,
          onSelect: () => setActiveView("dashboard"),
        },
        {
          id: "workspace-tools",
          label: "前往脚本库",
          icon: <Terminal className={iconClass} aria-hidden="true" />,
          onSelect: () => setActiveView("tools"),
        },
        {
          id: "workspace-adapters",
          label: "打开脚本适配器中心",
          icon: <SlidersHorizontal className={iconClass} aria-hidden="true" />,
          onSelect: () => openSettingsTab("adapters"),
        },
        {
          id: "workspace-settings",
          label: "打开全局系统设置",
          icon: <Settings className={iconClass} aria-hidden="true" />,
          onSelect: () => openSettingsTab("general"),
        },
        {
          id: "workspace-remote",
          label: "配置安卓远程入口",
          icon: <Smartphone className={iconClass} aria-hidden="true" />,
          onSelect: () => openSettingsTab("remote"),
        },
        {
          id: "workspace-sidebar",
          label: sidebarCollapsed ? "展开左侧导航栏" : "收起左侧导航栏",
          icon: sidebarCollapsed ? (
            <PanelLeftOpen className={iconClass} aria-hidden="true" />
          ) : (
            <PanelLeftClose className={iconClass} aria-hidden="true" />
          ),
          onSelect: () => setSidebarCollapsed((prev) => !prev),
        },
      ];

      openMenu(event, items, {
        key: "workspace",
        targetId: "global",
        title: "GameAutomationBox",
        subtitle: "工作台快捷菜单",
        icon: <Zap className="h-3.5 w-3.5" aria-hidden="true" />,
      });
    };

    document.addEventListener("contextmenu", handleContextMenu);
    return () => document.removeEventListener("contextmenu", handleContextMenu);
  }, [
    openMenu,
    refreshState,
    setActiveView,
    openSettingsTab,
    setSidebarCollapsed,
    sidebarCollapsed,
  ]);

  const anomalyCount = (state.anomalies ?? []).length;
  const handleToggleSidebar = useCallback(() => {
    setSidebarCollapsed((prev) => !prev);
  }, [setSidebarCollapsed]);

  const handleQuickRailAction = useCallback(
    (tab: RightRailTab) => {
      try {
        window.localStorage.setItem("gab_next_right_tab", LEGACY_RAIL_TAB[tab]);
      } catch {
        // localStorage unavailable: tab switches in-memory only.
      }
      focusRightSection(tab);
    },
    [focusRightSection]
  );

  const handleRequestConfirm = useCallback((request: ConfirmRequest) => {
    setConfirmRequest({
      title: request.title,
      message: request.message,
      confirmLabel: request.confirmText ?? "确认",
      tone: request.isDanger ? "danger" : "warning",
      onConfirm: request.onConfirm,
    });
  }, []);

  const handleAskClose = useCallback(() => {
    const behavior = state.config?.settings?.close_to_tray_behavior;
    const trayActive = Boolean(state.tray_status?.active);

    if (behavior === "exit") {
      setConfirmRequest({
        title: "确认彻底退出 GAB",
        message:
          "当前仍有自动化任务或序列正在运行。确定要中止任务并彻底退出 GameAutomationBox 吗？",
        confirmLabel: "停止任务并退出",
        tone: "danger",
        onConfirm: async () => {
          try {
            await exitGab(true);
          } catch {
            // Backend may close before responding; still close the desktop window.
          }
          await closeTauriWindow();
        },
      });
      return;
    }

    setConfirmRequest({
      title: "退出 GAB 控制台？",
      message:
        "关闭桌面窗口前，请选择彻底退出 GAB（停止正在运行的工具并关闭后端），或仅关闭当前窗口。",
      confirmLabel: "彻底退出 GAB",
      tone: "warning",
      secondaryAction: {
        label: trayActive ? "最小化到托盘" : "仅关闭窗口",
        onClick: () => {
          setConfirmRequest(null);
          if (trayActive) {
            void notifyTray("minimized_to_tray").catch(() => {});
          }
          void closeTauriWindow();
        },
      },
      onConfirm: async () => {
        try {
          await exitGab(true);
        } catch {
          // Backend may close before responding; still close the desktop window.
        }
        await closeTauriWindow();
      },
    });
  }, [
    state.config?.settings?.close_to_tray_behavior,
    state.tray_status?.active,
  ]);

  const handleCancelConfirm = useCallback(() => {
    if (confirmBusy) return;
    setConfirmRequest(null);
  }, [confirmBusy]);

  const handleConfirm = useCallback(async () => {
    if (!confirmRequest || confirmBusy) return;
    setConfirmBusy(true);
    try {
      await confirmRequest.onConfirm();
    } catch {
      // Action handlers surface their own errors via toast.
    } finally {
      setConfirmBusy(false);
      setConfirmRequest(null);
    }
  }, [confirmRequest, confirmBusy]);

  return (
    <>
      <TopBar
        onNavigate={setActiveView}
        onOpenRemote={() => openSettingsTab("remote")}
        onAskClose={handleAskClose}
      />

      <div
        id="optical-viewport"
        className="flex min-h-[calc(100dvh_-_3rem)] flex-col"
      >
        <ShutdownBanner />

        <div className="flex min-h-0 min-w-0 flex-1 flex-col lg:flex-row lg:items-stretch">
          <LeftNav
            activeView={activeView}
            onNavigate={setActiveView}
            collapsed={sidebarCollapsed}
            onToggleCollapse={handleToggleSidebar}
          />

          <main
            ref={mainRef}
            className="gab-workspace-main min-w-0 flex-1 lg:h-[calc(100dvh_-_3rem)] lg:overflow-y-auto"
          >
            <div
              key={activeView}
              className="gab-view-enter min-w-0"
              data-active-view={activeView}
            >
              {activeView === "dashboard" ? (
                <DashboardView onNavigate={setActiveView} />
              ) : activeView === "tools" ? (
                <ToolsWorkspaceView />
              ) : activeView === "webui" ? (
                <WebuiView />
              ) : (
                <SettingsView
                  key={settingsSubTab}
                  initialTab={settingsSubTab}
                />
              )}
            </div>
          </main>

          <div
            className={`min-w-0 shrink-0 transition-[width] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
              rightRailCollapsed
                ? "w-full lg:w-[44px]"
                : rightRailWide
                  ? "w-full lg:max-w-[48vw] lg:w-[540px] xl:w-[600px]"
                  : "w-full lg:max-w-[48vw] lg:w-[400px] xl:w-[440px]"
            }`}
            data-rail-collapsed={rightRailCollapsed ? "true" : "false"}
            data-rail-wide={rightRailWide ? "true" : "false"}
          >
            {rightRailCollapsed ? (
              <aside
                aria-label="折叠的右侧诊断栏"
                className="flex w-full min-w-0 shrink-0 flex-row items-center gap-1 border-t border-divider bg-surface-1 px-2 py-2 lg:h-[calc(100dvh_-_3rem)] lg:w-[44px] lg:flex-col lg:border-l lg:border-t-0 lg:px-0 lg:py-3"
              >
                <button
                  type="button"
                  aria-label="展开右侧诊断栏"
                  title="展开右侧诊断栏"
                  onClick={() => setRightRailCollapsed(false)}
                  className="optical-btn-ghost inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full"
                >
                  <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                </button>
                <div
                  className="mx-1 h-5 w-px shrink-0 bg-divider lg:mx-0 lg:my-1 lg:h-px lg:w-5"
                  aria-hidden="true"
                />
                {RAIL_QUICK_ACTIONS.map((action) => {
                  const active = rightRailTab === action.tab;
                  return (
                    <button
                      key={action.tab}
                      type="button"
                      aria-label={action.label}
                      title={action.label}
                      aria-pressed={active}
                      onClick={() => handleQuickRailAction(action.tab)}
                      className={`inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-opt-sm transition-colors duration-150 ${
                        active
                          ? "bg-accent-bg text-ink-primary"
                          : "text-ink-muted hover:bg-surface-hover hover:text-ink-primary"
                      }`}
                    >
                      {action.icon}
                    </button>
                  );
                })}
                {anomalyCount > 0 ? (
                  <span
                    className="optical-tabular inline-flex min-w-5 shrink-0 items-center justify-center rounded-full bg-status-danger/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold leading-none text-status-danger lg:mt-1"
                    title={`${anomalyCount} 条异常`}
                    aria-label={`${anomalyCount} 条异常`}
                  >
                    {anomalyCount > 99 ? "99+" : anomalyCount}
                  </span>
                ) : null}
                <span className="hidden min-w-0 select-none text-[11px] font-medium tracking-[0.2em] text-ink-secondary [writing-mode:vertical-rl] lg:mt-1 lg:block">
                  监控诊断
                </span>
              </aside>
            ) : null}

            <div
              className={
                rightRailCollapsed
                  ? "hidden"
                  : "min-w-0 lg:sticky lg:top-12 lg:h-[calc(100dvh_-_3rem)] lg:w-full lg:overflow-hidden"
              }
              data-testid={
                rightRailCollapsed ? undefined : "gab-diagnostics-rail"
              }
            >
              <DiagnosticsRail
                key={rightRailTab}
                onRequestConfirm={handleRequestConfirm}
              />
            </div>
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={confirmRequest !== null}
        title={confirmRequest?.title ?? ""}
        description={confirmRequest?.message ?? ""}
        details={confirmRequest?.details}
        confirmLabel={confirmRequest?.confirmLabel ?? "确认"}
        tone={confirmRequest?.tone ?? "warning"}
        secondaryAction={confirmRequest?.secondaryAction}
        busy={confirmBusy}
        onConfirm={() => {
          void handleConfirm();
        }}
        onCancel={handleCancelConfirm}
      />
      <RemoteAuthModal />
    </>
  );
}

export default function App() {
  return (
    <ContextMenuProvider>
      <AppShell />
    </ContextMenuProvider>
  );
}
