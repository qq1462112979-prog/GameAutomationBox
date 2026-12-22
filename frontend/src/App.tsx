import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { exitGab } from "./api/client.js";
import type { NavView } from "./api/types.js";
import {
  DiagnosticsRail,
  type ConfirmRequest,
} from "./components/diagnostics/DiagnosticsRail.js";
import {
  ConfirmDialog,
  type ConfirmDialogSecondaryAction,
  type ConfirmDialogTone,
} from "./components/shell/ConfirmDialog.js";
import { LeftNav } from "./components/shell/LeftNav.js";
import { RemoteAuthModal } from "./components/shell/RemoteAuthModal.js";
import { ShutdownBanner } from "./components/shell/ShutdownBanner.js";
import { TopBar } from "./components/shell/TopBar.js";
import { closeTauriWindow } from "./lib/tauri.js";

const DashboardView = lazy(() =>
  import("./components/dashboard/DashboardView.js").then((m) => ({
    default: m.DashboardView,
  }))
);
const ToolsWorkspaceView = lazy(() =>
  import("./components/tools/ToolsWorkspaceView.js").then((m) => ({
    default: m.ToolsWorkspaceView,
  }))
);
const WebuiView = lazy(() =>
  import("./components/webui/WebuiView.js").then((m) => ({
    default: m.WebuiView,
  }))
);
const SettingsView = lazy(() =>
  import("./components/settings/SettingsView.js").then((m) => ({
    default: m.SettingsView,
  }))
);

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

function isNavView(value: string | null): value is NavView {
  return (
    value === "dashboard" ||
    value === "tools" ||
    value === "webui" ||
    value === "settings"
  );
}

function readActiveView(): NavView {
  if (typeof window === "undefined") return "dashboard";
  try {
    const saved = window.localStorage.getItem(ACTIVE_VIEW_STORAGE_KEY);
    return isNavView(saved) ? saved : "dashboard";
  } catch {
    return "dashboard";
  }
}

function readRailOpen(): boolean {
  if (typeof window === "undefined") return true;
  try {
    const saved = window.localStorage.getItem(RAIL_OPEN_STORAGE_KEY);
    if (saved === "false" || saved === "0") return false;
    if (saved === "true" || saved === "1") return true;
    return true;
  } catch {
    return true;
  }
}

export default function App() {
  const [activeView, setActiveView] = useState<NavView>(readActiveView);
  const [railOpen, setRailOpen] = useState<boolean>(readRailOpen);
  const [confirmRequest, setConfirmRequest] = useState<AppConfirmRequest | null>(
    null
  );
  const [confirmBusy, setConfirmBusy] = useState(false);

  useEffect(() => {
    try {
      window.localStorage.setItem(ACTIVE_VIEW_STORAGE_KEY, activeView);
    } catch {
      // localStorage unavailable: keep in-memory view state only.
    }
  }, [activeView]);

  useEffect(() => {
    try {
      window.localStorage.setItem(RAIL_OPEN_STORAGE_KEY, String(railOpen));
    } catch {
      // localStorage unavailable: keep in-memory rail state only.
    }
  }, [railOpen]);

  const handleToggleRail = useCallback(() => {
    setRailOpen((prev) => !prev);
  }, []);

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
    setConfirmRequest({
      title: "退出 GAB 控制台？",
      message:
        "关闭桌面窗口前，请选择彻底退出 GAB（停止正在运行的工具并关闭后端），或仅关闭当前窗口。",
      confirmLabel: "彻底退出 GAB",
      tone: "warning",
      secondaryAction: {
        label: "仅关闭窗口",
        onClick: () => {
          setConfirmRequest(null);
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
  }, []);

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
        diagnosticsOpen={railOpen}
        onToggleDiagnostics={handleToggleRail}
        onAskClose={handleAskClose}
      />

      <div id="optical-viewport">
        <div className="mx-auto max-w-[1680px] px-4 sm:px-6">
          <ShutdownBanner />
        </div>

        <div className="mx-auto flex max-w-[1680px] flex-col items-start gap-4 px-4 py-4 sm:px-6 lg:flex-row">
          <LeftNav activeView={activeView} onNavigate={setActiveView} />

          <main className="w-full min-w-0 flex-1">
            <Suspense
              fallback={
                <div className="rounded-2xl bg-surface-1 p-6 text-sm text-ink-muted">
                  正在加载视图...
                </div>
              }
            >
              {activeView === "dashboard" ? (
                <DashboardView onNavigate={setActiveView} />
              ) : activeView === "tools" ? (
                <ToolsWorkspaceView />
              ) : activeView === "webui" ? (
                <WebuiView />
              ) : (
                <SettingsView />
              )}
            </Suspense>
          </main>

          {railOpen ? (
            <div
              className="w-full shrink-0 xl:w-[448px]"
              data-testid="gab-diagnostics-rail"
            >
              <DiagnosticsRail onRequestConfirm={handleRequestConfirm} />
            </div>
          ) : null}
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
