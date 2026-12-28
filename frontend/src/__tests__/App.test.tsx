import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../App.js";
import type { AppStatePayload, GameProcessesPayload } from "../api/types.js";
import { ConfirmProvider, ToastProvider } from "../components/overlay/index.js";
import { OpticalProvider, type OpticalConfig } from "../optical/react/index.js";
import {
  resetConfigStore,
  resetLogStore,
  resetProcessMonitorStore,
  resetRuntimeStore,
  resetUiStore,
  wsBridge,
} from "../store/index.js";

const GAB_DEFAULTS: OpticalConfig = {
  theme: "oled",
  prism: "apo",
  ambient: "off",
  font: "geist",
};

const AUTH_STATUS = {
  is_local: true,
  auth_required: false,
  authenticated: true,
  remote_enabled: true,
};

const INSTANCE_INFO = {
  pid: 4242,
  base_dir: "/srv/gab",
  is_admin: true,
  web_exists: true,
  running_tools_count: 2,
  queue_running: true,
};

const SELF_UPDATE_STATUS = {
  current_version: "v0.7.3-next",
  is_portable: true,
  is_git_source: false,
  last_check: {
    success: true,
    has_update: false,
    latest_version: "v0.7.3-next",
  },
};

const GAME_PROCESSES: GameProcessesPayload = {
  summary: { total_running: 2, total_memory_mb: 512 },
  emulators: [],
  games: [
    {
      pid: 9001,
      name: "game.exe",
      display_name: "测试游戏",
      memory_mb: 512,
      uptime_str: "00:05:00",
    },
  ],
  tools: [],
  others: [],
};

const APP_STATE: AppStatePayload = {
  config: {
    games: [{ id: "g1", name: "测试游戏", platform: "pc" }],
    tools: [
      {
        id: "t1",
        name: "每日签到",
        game_id: "g1",
        adapter_id: "demo",
        root_dir: "",
        cli_exec_path: "",
        gui_exec_path: "",
        web_ui_url: "",
        require_admin: false,
        update: {
          method: "github_release",
          github_repo: "",
          builtin_updater_cmd: "",
          branch: "main",
          current_version: "1.0.0",
          latest_version: "1.0.0",
          last_check_time: null,
        },
        notes: "",
      },
      {
        id: "t2",
        name: "素材采集",
        game_id: "g1",
        adapter_id: "demo",
        root_dir: "",
        cli_exec_path: "",
        gui_exec_path: "",
        web_ui_url: "",
        require_admin: false,
        update: {
          method: "github_release",
          github_repo: "",
          builtin_updater_cmd: "",
          branch: "main",
          current_version: "1.0.0",
          latest_version: "1.0.0",
          last_check_time: null,
        },
        notes: "",
      },
    ],
    processes: [],
    queues: [{ id: "q1", name: "默认队列" }],
    schedules: [{ id: "s1", name: "每日计划", enabled: true }],
    remote: { enabled: true },
    settings: { close_to_tray_behavior: "ask" },
  },
  adapters: { demo: { id: "demo" } },
  running_tools: {
    t1: {
      tool_id: "t1",
      tool_name: "每日签到",
      run_kind: "task",
      elapsed_seconds: 65,
      pid: 9001,
    },
    svc: {
      tool_id: "svc",
      tool_name: "Web 服务",
      run_kind: "service",
      web_port: 8899,
      pid: 9002,
    },
  },
  queue_state: {
    running: true,
    queue_name: "默认队列",
    current_step_index: 0,
    total_steps: 2,
    current_tool_name: "每日签到",
  },
  schedule_states: {},
  shutdown_remaining_seconds: 0,
  history: [
    {
      run_id: "run-1",
      tool_name: "每日签到",
      status: "成功",
      duration_seconds: 12,
    },
  ],
  anomalies: [],
  logs: ["[GAB系统] 启动完成", "[t1] 正在执行每日签到"],
  tray_status: { supported: true, active: false, state: "idle", tooltip: "GAB" },
};

class MockWebSocket {
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  readonly url: string;

  constructor(url: string) {
    this.url = url;
  }

  close(): void {}

  send(_data: string): void {}
}

function ensureInertSupport(): void {
  if ("inert" in HTMLElement.prototype) return;
  Object.defineProperty(HTMLElement.prototype, "inert", {
    configurable: true,
    get(this: HTMLElement) {
      return this.hasAttribute("inert");
    },
    set(this: HTMLElement, value: boolean) {
      if (value) {
        this.setAttribute("inert", "");
      } else {
        this.removeAttribute("inert");
      }
    },
  });
}

function resetAllStores(): void {
  wsBridge.stop();
  resetConfigStore();
  resetRuntimeStore();
  resetLogStore();
  resetProcessMonitorStore();
  resetUiStore();
}

function renderShell() {
  return render(
    <OpticalProvider defaults={GAB_DEFAULTS} storageKey="optical-lens-config-v3">
      <ToastProvider>
        <ConfirmProvider>
          <App />
        </ConfirmProvider>
      </ToastProvider>
    </OpticalProvider>,
  );
}

function okJson(payload: unknown): Response {
  return {
    ok: true,
    status: 200,
    statusText: "OK",
    json: async () => payload,
  } as Response;
}

function errorJson(status: number, payload: unknown): Response {
  return {
    ok: false,
    status,
    statusText: "Error",
    json: async () => payload,
  } as Response;
}

function installFetchMock() {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/api/remote/auth-status")) {
      return okJson(AUTH_STATUS);
    }
    if (url.includes("/api/system/instance-info")) {
      return okJson(INSTANCE_INFO);
    }
    if (url.includes("/api/system/tray-status")) {
      return okJson({
        success: true,
        tray: { supported: true, active: false, state: "idle", tooltip: "GAB" },
        autostart: { available: true, registered: true, enabled: true },
      });
    }
    if (url.includes("/api/system/self-update/status")) {
      return okJson(SELF_UPDATE_STATUS);
    }
    if (url.includes("/api/system/game-processes")) {
      return okJson({ success: true, data: GAME_PROCESSES });
    }
    if (url.includes("/api/adapters")) {
      return okJson({ success: true, adapters: [] });
    }
    if (url.includes("/api/tools/local-discovery/summary")) {
      return okJson({
        success: true,
        tools_dir: "tools",
        total_count: 0,
        managed_count: 0,
        unmanaged_count: 0,
        unmanaged_folders: [],
      });
    }
    if (url.includes("/api/state")) {
      return okJson(APP_STATE);
    }
    if (url.includes("/api/system/kill-all-games")) {
      return okJson({ success: true, message: "已清理残留进程" });
    }
    if (url.includes("/api/system/exit")) {
      return okJson({ success: true, message: "exiting" });
    }
    if (url.includes("/api/events/poll")) {
      return okJson({
        logs: [],
        running_tools: {},
        queue_state: { running: false },
        schedule_states: {},
        shutdown_remaining_seconds: 0,
      });
    }
    return errorJson(404, { detail: "Not found" });
  });
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("WebSocket", MockWebSocket);
  return fetchMock;
}

describe("GAB Optical Console Shell", () => {
  beforeEach(() => {
    ensureInertSupport();
    window.localStorage.clear();
    resetAllStores();
    for (const attr of [
      "data-theme",
      "data-prism",
      "data-ambient",
      "data-font",
      "data-optical-reduced",
      "data-overlay-open",
    ]) {
      document.documentElement.removeAttribute(attr);
    }
  });

  afterEach(() => {
    cleanup();
    resetAllStores();
    vi.unstubAllGlobals();
    window.localStorage.clear();
    delete window.__TAURI_INTERNALS__;
    delete window.__TAURI__;
  });

  it("renders TopBar outside #optical-viewport with live shell, nav, main view and diagnostics rail", async () => {
    installFetchMock();
    renderShell();

    const topbar = screen.getByTestId("gab-topbar");
    const viewport = document.getElementById("optical-viewport");
    expect(viewport).not.toBeNull();
    expect(topbar).toHaveClass("optical-flat-nav", "fixed", "inset-x-0", "top-0");
    expect(topbar.parentElement).not.toBe(viewport);
    expect(viewport?.contains(topbar)).toBe(false);

    const nav = within(screen.getByTestId("gab-topbar")).getByRole("navigation", {
      name: "主导航",
    });
    expect(await screen.findByTestId("view-dashboard")).toBeInTheDocument();

    expect(within(nav).getByRole("button", { name: /脚本库/ })).toHaveClass("gab-type-card");
    expect(within(nav).getByRole("button", { name: /任务序列/ })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(within(nav).queryByRole("button", { name: /安卓入口/ })).not.toBeInTheDocument();
    expect(screen.queryByTestId("gab-left-nav")).not.toBeInTheDocument();

    const terminal = await screen.findByRole("region", { name: "终端日志" });
    await waitFor(() => {
      expect(terminal).toHaveTextContent(/GAB系统.*启动完成/);
    });
    // Terminal log viewport must not trap rail wheel scrolling with overscroll-contain.
    expect(terminal.querySelector(".overscroll-contain")).toBeNull();
    await waitFor(() => {
      expect(screen.getByText(/2 运行\s*·\s*512\s*MB/)).toBeInTheDocument();
    });

    expect(within(topbar).queryByRole("button", { name: "切换诊断侧栏" })).not.toBeInTheDocument();
    expect(within(topbar).queryAllByRole("radio")).toHaveLength(0);

    const rail = await screen.findByRole("complementary", { name: "右侧诊断与监控" });
    // Rail top chrome bar is removed; left boundary drag resizer controls width and TopBar toggles collapse
    expect(within(rail).queryByRole("button", { name: "收起诊断侧栏" })).not.toBeInTheDocument();
    expect(within(rail).getByRole("separator", { name: "拖拽调整右侧诊断栏宽度" })).toBeInTheDocument();
    const collapseBtn = within(topbar).getByRole("button", { name: "收起右侧诊断栏" });
    expect(collapseBtn).toBeInTheDocument();
    fireEvent.click(collapseBtn);
    await waitFor(() => {
      expect(
        screen.queryByRole("complementary", { name: "右侧诊断与监控" }),
      ).not.toBeInTheDocument();
    });
    const collapsedRail = screen.getByRole("complementary", { name: "实时诊断边栏" });
    expect(collapsedRail).toBeInTheDocument();
    // Collapsed rail must keep width transition intact (never overridden by transition-colors).
    expect(collapsedRail).toHaveClass("optical-rail-dock", "gab-rail-dock");
    expect(collapsedRail).not.toHaveClass("transition-colors");
    expect(within(collapsedRail).queryByRole("button", { name: "展开诊断侧栏" })).not.toBeInTheDocument();
    expect(within(collapsedRail).queryByText("监控诊断")).not.toBeInTheDocument();
    expect(within(topbar).getByRole("button", { name: "展开右侧诊断栏" })).toBeInTheDocument();
    expect(window.localStorage.getItem("gab_next_rail_open")).toBe("false");

    // Clicking anywhere on the collapsed rail strip expands it
    fireEvent.click(collapsedRail);
    expect(
      await screen.findByRole("complementary", { name: "右侧诊断与监控" }),
    ).toBeInTheDocument();
    expect(within(topbar).getByRole("button", { name: "收起右侧诊断栏" })).toBeInTheDocument();
    expect(window.localStorage.getItem("gab_next_rail_open")).toBe("true");
  });

  it("switches active views from TopBar navigation and persists selection", async () => {
    installFetchMock();
    renderShell();

    const nav = within(screen.getByTestId("gab-topbar")).getByRole("navigation", {
      name: "主导航",
    });
    fireEvent.click(within(nav).getByRole("button", { name: /全局设置/ }));

    expect(await screen.findByTestId("view-settings")).toBeInTheDocument();
    expect(
      await screen.findByRole("heading", { name: "系统设置" }),
    ).toBeInTheDocument();
    const generalTab = await screen.findByTestId("general-settings-tab");
    expect(generalTab).toBeInTheDocument();
    expect(generalTab).toHaveAttribute("data-settings-scroll-lock", "true");
    expect(
      await screen.findByRole("heading", { name: "外观与主题" }),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole("heading", { name: "托盘与开机自启" }),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole("heading", { name: "执行与日志偏好" }),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole("heading", { name: "路径与网络代理" }),
    ).toBeInTheDocument();
    const sectionNav = screen.getByRole("navigation", {
      name: "系统设置区块导航",
    });
    const desktopAnchorRail = sectionNav.querySelector(".optical-anchor-desktop");
    expect(desktopAnchorRail).not.toBeNull();
    const trayAnchorBtn = within(desktopAnchorRail as HTMLElement).getByRole(
      "button",
      { name: /托盘与开机自启/ },
    );
    expect(trayAnchorBtn).toBeInTheDocument();
    expect(
      within(desktopAnchorRail as HTMLElement).getByRole("button", {
        name: /路径与网络代理/,
      }),
    ).toBeInTheDocument();
    fireEvent.click(trayAnchorBtn);
    expect(trayAnchorBtn).toHaveAttribute("aria-current", "location");
    expect(
      document.querySelector('[data-active-view="settings"]'),
    ).toHaveClass("gab-view-container");
    expect(window.localStorage.getItem("gab_next_active_view")).toBe("settings");
    expect(within(nav).getByRole("button", { name: /全局设置/ })).toHaveAttribute(
      "aria-current",
      "page",
    );

    // WebUI view stays full-bleed without max-width container cap
    fireEvent.click(within(nav).getByRole("button", { name: /^WebUI$/ }));
    await waitFor(() => {
      const webuiView = document.querySelector('[data-active-view="webui"]');
      expect(webuiView).not.toBeNull();
      expect(webuiView).not.toHaveClass("gab-view-container");
    });
  });

  it("updates data-theme across upstream Optical Lens presets in AppearanceSection", async () => {
    installFetchMock();
    renderShell();

    expect(document.documentElement.dataset.theme).toBe("oled");
    expect(within(screen.getByTestId("gab-topbar")).queryAllByRole("radio")).toHaveLength(0);

    const nav = within(screen.getByTestId("gab-topbar")).getByRole("navigation", {
      name: "主导航",
    });
    fireEvent.click(within(nav).getByRole("button", { name: /全局设置/ }));
    expect(await screen.findByTestId("general-settings-tab")).toBeInTheDocument();

    const themeGroup = await screen.findByRole("radiogroup", { name: "表面阶梯主题" });
    fireEvent.click(within(themeGroup).getByRole("radio", { name: "Optical White" }));
    await waitFor(() => {
      expect(document.documentElement.dataset.theme).toBe("white");
    });
    expect(
      within(themeGroup).getByRole("radio", { name: "Optical White" }),
    ).toHaveAttribute("aria-checked", "true");

    fireEvent.click(within(themeGroup).getByRole("radio", { name: "Deep Cyan" }));
    await waitFor(() => {
      expect(document.documentElement.dataset.theme).toBe("deep-cyan");
    });

    fireEvent.click(within(themeGroup).getByRole("radio", { name: "Eclipse Red" }));
    await waitFor(() => {
      expect(document.documentElement.dataset.theme).toBe("eclipse-red");
    });
  });

  it("opens ConfirmProvider for destructive rail actions, applies inert, executes on confirm, and unmounts layer when closed", async () => {
    const fetchMock = installFetchMock();
    renderShell();

    await screen.findByRole("region", { name: "游戏与进程监控" });
    fireEvent.click(screen.getByRole("button", { name: "清理残留" }));

    const dialog = await screen.findByRole("alertdialog");
    expect(
      within(dialog).getByRole("heading", { name: "清理全部残留进程？" }),
    ).toBeInTheDocument();

    const viewport = document.getElementById("optical-viewport") as (HTMLElement & {
      inert?: boolean;
    }) | null;
    expect(viewport).not.toBeNull();

    await waitFor(() => {
      expect(document.documentElement).toHaveAttribute("data-overlay-open", "true");
    });
    expect(viewport?.inert).toBe(true);
    expect(viewport?.getAttribute("aria-hidden")).toBe("true");
    expect(document.querySelector(".optical-flat-nav")?.getAttribute("aria-hidden")).toBe("true");

    fireEvent.click(within(dialog).getByRole("button", { name: "清理残留" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/system/kill-all-games",
        expect.objectContaining({ method: "POST" }),
      );
    });
    // ModalShell unmounts cleanly when closed: no zombie .optical-dialog-layer remains.
    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
      expect(document.querySelector(".optical-dialog-layer")).toBeNull();
    });
    await waitFor(() => {
      expect(viewport?.inert).toBe(false);
    });
    expect(document.documentElement).not.toHaveAttribute("data-overlay-open");
  });

  it("routes the Tauri close request through ModalShell with exit and window-only actions and unmounts when closed", async () => {
    const fetchMock = installFetchMock();
    const invokeMock = vi.fn(async () => undefined);
    window.__TAURI_INTERNALS__ = { invoke: invokeMock };
    renderShell();

    expect(await screen.findByText("已纳管工具")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "关闭窗口" }));

    const dialog = await screen.findByRole("alertdialog");
    expect(
      within(dialog).getByRole("heading", { name: "关闭 GameAutomationBox" }),
    ).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "仅关闭窗口" })).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("button", { name: "彻底退出 GAB" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/system/exit?stop_running_tools=true",
        expect.objectContaining({ method: "POST" }),
      );
    });
    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith("plugin:window|close", { label: "main" });
    });
    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
      expect(document.querySelector(".optical-dialog-layer")).toBeNull();
    });
  });
});
