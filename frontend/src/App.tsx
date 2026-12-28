import { useCallback, useEffect, useRef, useState } from "react";
import { OpticalSlideView } from "./optical/react/index.js";
import {
  LayoutDashboard,
  RefreshCw,
  Settings,
  SlidersHorizontal,
  Smartphone,
  Terminal,
  Zap,
} from "lucide-react";
import { exitGab, notifyTray } from "./api/client.js";
import type { NavView } from "./api/types.js";
import {
  ContextMenuProvider,
  buildEditableContextMenuItems,
  isEditableContextTarget,
  useContextMenu,
  type ContextMenuItem,
} from "./components/common/ContextMenu.js";
import { DashboardView } from "./components/dashboard/DashboardView.js";
import { DiagnosticsRail } from "./components/diagnostics/DiagnosticsRail.js";
import { HistoryLogDrawer } from "./components/diagnostics/HistoryLogDrawer.js";
import {
  ModalShell,
  useConfirm,
  useToast,
} from "./components/overlay/index.js";
import { SettingsView } from "./components/settings/SettingsView.js";
import { RemoteAuthModal } from "./components/shell/RemoteAuthModal.js";
import { ShutdownBanner } from "./components/shell/ShutdownBanner.js";
import { TopBar } from "./components/shell/TopBar.js";
import { ToolsWorkspaceView } from "./components/tools/ToolsWorkspaceView.js";
import { ScrollEdgeFade } from "./components/ui/index.js";
import { WebuiView } from "./components/webui/WebuiView.js";
import {
  buildCloseWindowPrompt,
  buildExitActiveTasksPrompt,
  closeTauriWindow,
  normalizeCloseBehavior,
} from "./lib/tauri.js";
import {
  configStore,
  openSettingsTab,
  openWebuiForTool,
  runtimeStore,
  setActiveTab,
  useActiveTab,
  useAppMeta,
  useRuntimeSelector,
  useSettings,
  useUiSelector,
  wsBridge,
} from "./store/index.js";

export const ACTIVE_VIEW_STORAGE_KEY = "gab_next_active_view";
export const RAIL_OPEN_STORAGE_KEY = "gab_next_rail_open";

const DEFAULT_TERMINAL_FONT_SIZE = 13;
const MIN_TERMINAL_FONT_SIZE = 10;
const MAX_TERMINAL_FONT_SIZE = 20;

function isNavView(value: string): value is NavView {
  return (
    value === "dashboard" ||
    value === "tools" ||
    value === "webui" ||
    value === "settings"
  );
}

function normalizeUiDensity(value: unknown): "compact" | "standard" | "comfortable" {
  const raw = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (raw === "compact") return "compact";
  if (raw === "standard") return "standard";
  return "comfortable";
}

function normalizeTerminalFontSize(value: unknown): number {
  const parsed =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim()
        ? Number(value)
        : Number.NaN;
  if (!Number.isFinite(parsed)) return DEFAULT_TERMINAL_FONT_SIZE;
  return Math.min(
    MAX_TERMINAL_FONT_SIZE,
    Math.max(MIN_TERMINAL_FONT_SIZE, Math.round(parsed)),
  );
}

function AppShell() {
  const activeTab = useActiveTab();
  const rightRailOpen = useUiSelector((s) => s.rightRailOpen);
  const settings = useSettings();
  const appMeta = useAppMeta();
  const trayStatus = useRuntimeSelector((s) => s.trayStatus);

  const { openMenu } = useContextMenu();
  const confirm = useConfirm();
  const toast = useToast();

  const mainRef = useRef<HTMLElement | null>(null);
  const [historyRunId, setHistoryRunId] = useState<string | null>(null);
  const [closeAskOpen, setCloseAskOpen] = useState(false);
  const [closeAskBusy, setCloseAskBusy] = useState(false);

  // Mark the document as the desktop shell (locks root viewport scroll; /m mobile untouched).
  useEffect(() => {
    if (typeof document === "undefined") return;
    const root = document.documentElement;
    root.dataset.gabShell = "desktop";
    return () => {
      delete root.dataset.gabShell;
    };
  }, []);

  // Bootstrap stores + WebSocket bridge once on mount, tear down cleanly on unmount.
  useEffect(() => {
    let disposed = false;
    void (async () => {
      const ok = await wsBridge.bootstrap();
      if (!disposed && ok) {
        void configStore.refreshAll().catch(() => {});
      }
    })();

    return () => {
      disposed = true;
      wsBridge.stop();
    };
  }, []);

  // Sync persisted UI density & terminal font size onto document root.
  const settingsUiDensity = settings.ui_density;
  const settingsTerminalFontSize = settings.terminal_font_size;
  useEffect(() => {
    if (typeof document === "undefined") return;
    const root = document.documentElement;
    root.dataset.uiDensity = normalizeUiDensity(settingsUiDensity);
    const fontSize = normalizeTerminalFontSize(settingsTerminalFontSize);
    root.style.setProperty("--gab-terminal-font-size", `${fontSize}px`);
    root.style.setProperty("--terminal-font-size", `${fontSize}px`);
  }, [settingsUiDensity, settingsTerminalFontSize]);

  // Preserve the legacy rail-open storage flag consumed by older shells/tests.
  useEffect(() => {
    try {
      window.localStorage.setItem(RAIL_OPEN_STORAGE_KEY, String(rightRailOpen));
    } catch {
      // localStorage unavailable: keep in-memory rail state only.
    }
  }, [rightRailOpen]);

  // Reset main scroll position whenever the active view changes.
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
  }, [activeTab]);

  // Global context-menu dispatcher (specific cards/steps can preventDefault() to take priority).
  useEffect(() => {
    const handleContextMenu = (event: MouseEvent) => {
      if (event.defaultPrevented) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest("[data-context-menu='true']")) {
        event.preventDefault();
        return;
      }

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
            void configStore
              .refreshAll()
              .then(() => runtimeStore.refreshRuntime())
              .then(() => {
                toast.success("状态已刷新");
              })
              .catch(() => {
                toast.error("刷新状态失败");
              });
          },
        },
        {
          id: "workspace-dashboard",
          label: "前往控制台",
          icon: <LayoutDashboard className={iconClass} aria-hidden="true" />,
          onSelect: () => setActiveTab("dashboard"),
        },
        {
          id: "workspace-tools",
          label: "前往脚本库",
          icon: <Terminal className={iconClass} aria-hidden="true" />,
          onSelect: () => setActiveTab("tools"),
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
  }, [openMenu, toast]);

  const handleNavigateTab = useCallback((tab: string) => {
    if (isNavView(tab)) {
      setActiveTab(tab);
      return;
    }
    if (tab === "remote" || tab === "adapters" || tab === "general") {
      openSettingsTab(tab);
    }
  }, []);

  const handleOpenHistoryLog = useCallback((runId: string) => {
    const trimmed = runId.trim();
    if (!trimmed) return;
    setHistoryRunId(trimmed);
  }, []);

  const handleOpenWebui = useCallback((toolId: string) => {
    openWebuiForTool(toolId);
  }, []);

  const trayActive = Boolean(trayStatus.active || appMeta.trayStatus.active);

  const handleAskClose = useCallback(async () => {
    const behavior = normalizeCloseBehavior(settings.close_to_tray_behavior);
    if (behavior === "exit") {
      const prompt = buildExitActiveTasksPrompt();
      const confirmed = await confirm({
        title: prompt.title,
        description: prompt.message,
        confirmLabel: prompt.confirmText,
        cancelLabel: prompt.cancelText,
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
      if (!confirmed) return;
      return;
    }

    setCloseAskOpen(true);
  }, [confirm, settings.close_to_tray_behavior]);

  const handleCloseToTray = useCallback(async () => {
    if (closeAskBusy) return;
    setCloseAskOpen(false);
    if (trayActive) {
      void notifyTray("minimized_to_tray").catch(() => {});
    }
    await closeTauriWindow();
  }, [closeAskBusy, trayActive]);

  const handleConfirmExitGab = useCallback(async () => {
    if (closeAskBusy) return;
    setCloseAskBusy(true);
    try {
      try {
        await exitGab(true);
      } catch {
        // Backend may close before responding; still close the desktop window.
      }
      await closeTauriWindow();
    } finally {
      setCloseAskBusy(false);
      setCloseAskOpen(false);
    }
  }, [closeAskBusy]);

  const closeAskPrompt = buildCloseWindowPrompt(trayActive);

  return (
    <div className="relative flex h-dvh w-full flex-col overflow-hidden bg-canvas">
      <TopBar
        onNavigate={setActiveTab}
        onAskClose={handleAskClose}
      />

      <div
        id="optical-viewport"
        className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden pt-12"
      >
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden lg:flex-row">
          <div className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
            <main
              ref={mainRef}
              className="gab-workspace-main gab-scroll-thin gab-scroll-stable min-h-0 min-w-0 flex-1 overflow-x-clip overflow-y-auto lg:h-full"
            >
              <div className="gab-view-container shrink-0">
                <ShutdownBanner />
              </div>
            <OpticalSlideView
              activeKey={activeTab}
              order={["dashboard", "tools", "webui", "settings"]}
              className="min-w-0"
              paneClassName="min-w-0"
            >
              <div
                className={
                  activeTab === "webui"
                    ? "min-w-0 w-full"
                    : "gab-view-container min-w-0"
                }
                data-active-view={activeTab}
              >
                {activeTab === "dashboard" ? (
                  <DashboardView
                    onOpenHistoryLog={handleOpenHistoryLog}
                    onNavigateTab={handleNavigateTab}
                  />
                ) : activeTab === "tools" ? (
                  <ToolsWorkspaceView onOpenWebui={handleOpenWebui} />
                ) : activeTab === "webui" ? (
                  <WebuiView />
                ) : (
                  <SettingsView />
                )}
              </div>
            </OpticalSlideView>
            </main>
            <ScrollEdgeFade
              targetRef={mainRef}
              topHeight={40}
              bottomHeight={40}
              rightInset={8}
            />
          </div>

          <DiagnosticsRail onOpenHistoryLog={handleOpenHistoryLog} />
        </div>
      </div>

      <HistoryLogDrawer
        runId={historyRunId}
        onClose={() => setHistoryRunId(null)}
      />

      <ModalShell
        open={closeAskOpen}
        onClose={() => {
          if (!closeAskBusy) setCloseAskOpen(false);
        }}
        size="sm"
        variant="frosted"
        role="alertdialog"
        ariaLabel={closeAskPrompt.title}
        hideCloseButton
        busy={closeAskBusy}
        header={null}
        bodyClassName="p-5"
        footer={
          <>
            <button
              type="button"
              disabled={closeAskBusy}
              onClick={() => setCloseAskOpen(false)}
              className="optical-btn-ghost inline-flex h-8 cursor-pointer items-center justify-center whitespace-nowrap rounded-full px-3 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50"
            >
              {closeAskPrompt.cancelText}
            </button>
            <button
              type="button"
              disabled={closeAskBusy}
              onClick={() => {
                void handleCloseToTray();
              }}
              className="optical-btn-tonal inline-flex h-8 cursor-pointer items-center justify-center whitespace-nowrap rounded-full px-3.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50"
            >
              {closeAskPrompt.altText || "最小化到托盘"}
            </button>
            <button
              type="button"
              disabled={closeAskBusy}
              onClick={() => {
                void handleConfirmExitGab();
              }}
              className="inline-flex h-8 cursor-pointer items-center justify-center whitespace-nowrap rounded-full bg-[var(--gab-status-danger-bg)] px-3.5 text-xs font-medium text-[var(--gab-status-danger-fg)] transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {closeAskBusy ? "退出中…" : closeAskPrompt.confirmText}
            </button>
          </>
        }
      >
        <div className="space-y-2.5">
          <div className="flex items-center gap-2.5">
            <span
              className="optical-toast-dot shrink-0"
              data-type="error"
              aria-hidden="true"
            />
            <h2 className="optical-display-cjk text-sm font-semibold text-ink-primary">
              {closeAskPrompt.title}
            </h2>
          </div>
          <p className="text-xs leading-relaxed text-ink-secondary">
            {closeAskPrompt.message}
          </p>
        </div>
      </ModalShell>

      <RemoteAuthModal />
    </div>
  );
}

export default function App() {
  return (
    <ContextMenuProvider>
      <AppShell />
    </ContextMenuProvider>
  );
}
