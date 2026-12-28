import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AdapterSummaryItem,
  AppStatePayload,
  GlobalPresetSettings,
  ProcessConfig,
  RemoteInfoResponse,
  SelfUpdateStatus,
  ToolEntry,
} from "../api/types.js";
import {
  createEmptyProcess,
  createEmptyToolEntry,
} from "../components/tools/toolsConstants.js";
import { ConfirmProvider, ToastProvider } from "../components/overlay/index.js";
import { AdapterCenterTab } from "../components/settings/AdapterCenterTab.js";
import { GeneralSettingsTab } from "../components/settings/GeneralSettingsTab.js";
import { RemotePortalTab } from "../components/settings/RemotePortalTab.js";
import { WebuiView } from "../components/webui/WebuiView.js";
import { OpticalProvider, type OpticalConfig } from "../optical/react/index.js";
import {
  applyAppStateConfig,
  applyRuntimeSnapshot,
  resetConfigStore,
  resetLogStore,
  resetProcessMonitorStore,
  resetRuntimeStore,
  resetUiStore,
  wsBridge,
} from "../store/index.js";

const apiMock = vi.hoisted(() => {
  class ApiError extends Error {
    readonly status: number;

    constructor(message: string, status = 0) {
      super(message);
      this.name = "ApiError";
      this.status = status;
    }
  }

  const fns = {
    apiGet: vi.fn(),
    apiFetch: vi.fn(),
    takeoverToolWeb: vi.fn(),
    stopToolWebService: vi.fn(),
    takeoverProcessWeb: vi.fn(),
    stopProcessWebService: vi.fn(),
    applySelfUpdate: vi.fn(),
    checkSelfUpdate: vi.fn(),
    exitApp: vi.fn(),
    exitGab: vi.fn(),
    fetchGameProcesses: vi.fn(),
    fetchSelfUpdateStatus: vi.fn(),
    openExternalUrl: vi.fn(),
    pickDialogPath: vi.fn(),
    saveGlobalSettings: vi.fn(),
    getTrayStatus: vi.fn(),
    notifyTray: vi.fn(),
    restartGabBackend: vi.fn(),
    getWindowMonitors: vi.fn(),
    getGameIconUrl: vi.fn(),
    getToolIconUrl: vi.fn(),
    openLocalToolsFolder: vi.fn(),
    allowRemoteFirewall: vi.fn(),
    createRemotePairingQr: vi.fn(),
    generateRemotePin: vi.fn(),
    getRemoteInfo: vi.fn(),
    logoutRemote: vi.fn(),
    restartRemoteServer: vi.fn(),
    saveRemoteConfig: vi.fn(),
    createAdapterDraft: vi.fn(),
    deleteAdapter: vi.fn(),
    getAdapterDetail: vi.fn(),
    getAdapters: vi.fn(),
    saveAdapterYaml: vi.fn(),
    testAdapter: vi.fn(),
  };

  return {
    ApiError,
    ...fns,
    resetAll: () => {
      for (const fn of Object.values(fns)) fn.mockReset();
    },
  };
});

const tauriMock = vi.hoisted(() => ({
  canUseNativeChildWebview: vi.fn(),
  mountChildWebview: vi.fn(),
  resizeChildWebview: vi.fn(),
  setChildWebviewVisible: vi.fn(),
  closeChildWebview: vi.fn(),
}));

vi.mock("../api/client.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/client.js")>();
  return {
    ...actual,
    ApiError: apiMock.ApiError,
    apiGet: apiMock.apiGet,
    apiFetch: apiMock.apiFetch,
    takeoverToolWeb: apiMock.takeoverToolWeb,
    stopToolWebService: apiMock.stopToolWebService,
    takeoverProcessWeb: apiMock.takeoverProcessWeb,
    stopProcessWebService: apiMock.stopProcessWebService,
    applySelfUpdate: apiMock.applySelfUpdate,
    checkSelfUpdate: apiMock.checkSelfUpdate,
    exitApp: apiMock.exitApp,
    exitGab: apiMock.exitGab,
    fetchGameProcesses: apiMock.fetchGameProcesses,
    fetchSelfUpdateStatus: apiMock.fetchSelfUpdateStatus,
    openExternalUrl: apiMock.openExternalUrl,
    pickDialogPath: apiMock.pickDialogPath,
    saveGlobalSettings: apiMock.saveGlobalSettings,
    getTrayStatus: apiMock.getTrayStatus,
    notifyTray: apiMock.notifyTray,
    restartGabBackend: apiMock.restartGabBackend,
    getWindowMonitors: apiMock.getWindowMonitors,
    getGameIconUrl: apiMock.getGameIconUrl,
    getToolIconUrl: apiMock.getToolIconUrl,
    openLocalToolsFolder: apiMock.openLocalToolsFolder,
    allowRemoteFirewall: apiMock.allowRemoteFirewall,
    createRemotePairingQr: apiMock.createRemotePairingQr,
    generateRemotePin: apiMock.generateRemotePin,
    getRemoteInfo: apiMock.getRemoteInfo,
    logoutRemote: apiMock.logoutRemote,
    restartRemoteServer: apiMock.restartRemoteServer,
    saveRemoteConfig: apiMock.saveRemoteConfig,
    createAdapterDraft: apiMock.createAdapterDraft,
    deleteAdapter: apiMock.deleteAdapter,
    getAdapterDetail: apiMock.getAdapterDetail,
    getAdapters: apiMock.getAdapters,
    saveAdapterYaml: apiMock.saveAdapterYaml,
    testAdapter: apiMock.testAdapter,
  };
});

vi.mock("../lib/tauri.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/tauri.js")>();
  return {
    ...actual,
    canUseNativeChildWebview: tauriMock.canUseNativeChildWebview,
    mountChildWebview: tauriMock.mountChildWebview,
    resizeChildWebview: tauriMock.resizeChildWebview,
    setChildWebviewVisible: tauriMock.setChildWebviewVisible,
    closeChildWebview: tauriMock.closeChildWebview,
  };
});

const OPTICAL_DEFAULTS: OpticalConfig = {
  theme: "oled",
  prism: "apo",
  ambient: "off",
  font: "geist",
};

const OPTICAL_ATTRS = [
  "data-theme",
  "data-prism",
  "data-ambient",
  "data-font",
  "data-optical-reduced",
  "data-overlay-open",
];

const GENERIC_YAML = "adapter_id: generic\nname: 通用适配器\n";
const BUILTIN_OVERRIDE_YAML = "adapter_id: maa\nname: MAA 内置覆写\n";
const CUSTOM_YAML = "adapter_id: my_script\nname: 我的脚本\n";

function clearOpticalAttrs(): void {
  for (const attr of OPTICAL_ATTRS) {
    document.documentElement.removeAttribute(attr);
  }
}

function resetAllStores(): void {
  wsBridge.stop();
  resetConfigStore();
  resetRuntimeStore();
  resetLogStore();
  resetProcessMonitorStore();
  resetUiStore();
}

function renderWithProviders(ui: ReactNode) {
  return render(
    <OpticalProvider defaults={OPTICAL_DEFAULTS} storageKey="gab-phase2c-test-optical">
      <ToastProvider>
        <ConfirmProvider>{ui}</ConfirmProvider>
      </ToastProvider>
    </OpticalProvider>,
  );
}

function getToastRegion(): HTMLElement {
  return screen.getByRole("region", { name: "系统通知" });
}

function makeTool(overrides: Record<string, unknown> = {}): any {
  return {
    id: "t1",
    name: "测试脚本",
    game_id: "g1",
    adapter_id: "demo",
    execution_mode: "cli",
    ...overrides,
  };
}

function splitLegacyTools(raws: any[]): {
  tools: ToolEntry[];
  processes: ProcessConfig[];
} {
  const tools: ToolEntry[] = [];
  const processes: ProcessConfig[] = [];
  for (const raw of raws) {
    const toolId = `tool_${raw.id}`;
    const baseTool = createEmptyToolEntry(raw.game_id ?? "", "");
    tools.push({
      ...baseTool,
      ...raw,
      id: toolId,
      name: raw.name ?? toolId,
      game_id: raw.game_id ?? "",
      adapter_id: raw.adapter_id ?? "generic",
      root_dir: raw.root_dir ?? "",
      cli_exec_path: raw.cli_exec_path ?? "",
      gui_exec_path: raw.gui_exec_path ?? "",
      web_ui_url: raw.web_ui_url ?? "",
      require_admin: Boolean(raw.require_admin),
      update: raw.update ?? baseTool.update,
      notes: raw.notes ?? "",
    });
    const baseProc = createEmptyProcess(toolId, raw.name ?? "流程");
    processes.push({
      ...baseProc,
      ...raw,
      id: raw.id,
      tool_id: toolId,
      name: raw.name ?? baseProc.name,
      cli_args: raw.cli_args ?? "",
      gui_args: raw.gui_args ?? "",
      execution_mode_override: raw.execution_mode_override ?? "",
      watchdog: raw.watchdog ?? baseProc.watchdog,
    });
  }
  return { tools, processes };
}

interface StateOptions {
  tools?: any[];
  processes?: ProcessConfig[];
  runningTools?: AppStatePayload["running_tools"];
  settings?: GlobalPresetSettings;
}

function makeState(options: StateOptions = {}): AppStatePayload {
  const split = splitLegacyTools(options.tools ?? []);
  return {
    config: {
      games: [{ id: "g1", name: "测试游戏", platform: "pc" }],
      tools: split.tools,
      processes: options.processes ?? split.processes,
      queues: [],
      schedules: [],
      remote: { enabled: false },
      settings: options.settings ?? { close_to_tray_behavior: "ask" },
    },
    adapters: {},
    running_tools: options.runningTools ?? {},
    queue_state: { running: false },
    schedule_states: {},
    shutdown_remaining_seconds: 0,
    history: [],
    anomalies: [],
    logs: [],
    tray_status: { supported: false, active: false },
  };
}

let seededPayload: AppStatePayload = makeState();
let mockAdaptersList: AdapterSummaryItem[] = [];

function seedStores(options: StateOptions = {}): AppStatePayload {
  seededPayload = makeState(options);
  applyAppStateConfig(seededPayload);
  applyRuntimeSnapshot(seededPayload);
  return seededPayload;
}

function makeRemoteInfo(overrides: Partial<RemoteInfoResponse> = {}): RemoteInfoResponse {
  return {
    success: true,
    is_local: true,
    is_admin: true,
    enabled: false,
    require_pin: true,
    has_pin: true,
    pin_code: "123456",
    custom_remote_url: "",
    token_ttl_hours: 168,
    runtime_listen_host: "127.0.0.1",
    runtime_port: 8765,
    needs_restart: false,
    firewall: { allowed: false, message: "尚未放行" },
    endpoints: [
      {
        id: "lan-1",
        label: "局域网 192.168.1.5",
        base_url: "http://192.168.1.5:8765",
        mobile_url: "http://192.168.1.5:8765/m",
        kind: "ip",
      },
    ],
    ...overrides,
  };
}

function makeAdapterSummary(
  overrides: Partial<AdapterSummaryItem> = {},
): AdapterSummaryItem {
  return {
    adapter_id: "generic",
    name: "通用适配器",
    version: "1.0.0",
    author: "GAB",
    description: "通用适配器",
    has_cli_flags: false,
    supports_help_probe: false,
    supports_schema_edit: true,
    has_config_files: false,
    has_task_sequence: true,
    execution_mode: "cli",
    takeover_mode: "none",
    web_enabled: false,
    web_launch_mode: "",
    web_single_instance: false,
    is_builtin: true,
    is_user_override: false,
    is_deletable: false,
    delete_action: "none",
    ...overrides,
  };
}

function makeSelfUpdateStatus(
  overrides: Partial<SelfUpdateStatus> = {},
): SelfUpdateStatus {
  return {
    current_version: "v0.7.3",
    is_portable: true,
    is_git_source: false,
    last_check: {
      success: true,
      has_update: false,
      latest_version: "v0.7.3",
    },
    task: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
  window.localStorage.removeItem("gab_open_webui_tool_ids");
  clearOpticalAttrs();
  document.getElementById("optical-viewport")?.remove();

  apiMock.resetAll();
  resetAllStores();
  seedStores();

  mockAdaptersList = [makeAdapterSummary()];

  apiMock.apiGet.mockImplementation(async (path: unknown) => {
    const url = String(path);
    if (url.startsWith("/api/adapters")) {
      return { success: true, adapters: mockAdaptersList };
    }
    if (url.startsWith("/api/state")) {
      return seededPayload;
    }
    if (url.startsWith("/api/system/self-update/status")) {
      return makeSelfUpdateStatus();
    }
    if (url.startsWith("/api/system/instance-info")) {
      return {
        pid: 4242,
        base_dir: "/srv/gab",
        is_admin: true,
        web_exists: true,
        running_tools_count: 0,
        queue_running: false,
      };
    }
    return { success: true };
  });
  apiMock.apiFetch.mockResolvedValue({ success: true });

  tauriMock.canUseNativeChildWebview.mockReset();
  tauriMock.canUseNativeChildWebview.mockReturnValue(false);
  tauriMock.mountChildWebview.mockReset();
  tauriMock.mountChildWebview.mockResolvedValue(true);
  tauriMock.resizeChildWebview.mockReset();
  tauriMock.resizeChildWebview.mockResolvedValue(true);
  tauriMock.setChildWebviewVisible.mockReset();
  tauriMock.setChildWebviewVisible.mockResolvedValue(true);
  tauriMock.closeChildWebview.mockReset();
  tauriMock.closeChildWebview.mockResolvedValue(true);

  apiMock.stopToolWebService.mockResolvedValue({
    success: true,
    message: "已停止 Web 服务",
  });
  apiMock.stopProcessWebService.mockResolvedValue({
    success: true,
    message: "已停止 Web 服务",
  });

  apiMock.fetchSelfUpdateStatus.mockResolvedValue(makeSelfUpdateStatus());
  apiMock.getTrayStatus.mockResolvedValue({
    success: true,
    tray: { supported: true, active: true },
    autostart: { available: true, registered: false },
  });
  apiMock.saveGlobalSettings.mockResolvedValue({ success: true });
  apiMock.getGameIconUrl.mockReturnValue("/api/games/icon");
  apiMock.getToolIconUrl.mockImplementation((toolId: unknown) =>
    `/api/tools/${encodeURIComponent(String(toolId))}/icon`,
  );
  apiMock.getWindowMonitors.mockResolvedValue({ monitors: [] });
  apiMock.notifyTray.mockResolvedValue({ success: true });
  apiMock.restartGabBackend.mockResolvedValue({ success: true });
  apiMock.openLocalToolsFolder.mockResolvedValue({ success: true });
  apiMock.exitApp.mockResolvedValue({ success: true, message: "exiting" });
  apiMock.exitGab.mockResolvedValue({ success: true, message: "exiting" });
  apiMock.fetchGameProcesses.mockResolvedValue({ tool_presence: {} });
  apiMock.applySelfUpdate.mockResolvedValue({ success: true, message: "updating" });
  apiMock.openExternalUrl.mockResolvedValue({ success: true });

  apiMock.getRemoteInfo.mockResolvedValue(makeRemoteInfo());
  apiMock.saveRemoteConfig.mockResolvedValue({
    success: true,
    enabled: true,
    require_pin: true,
    pin_code: "123456",
    custom_remote_url: "",
    token_ttl_hours: 168,
  });
  apiMock.generateRemotePin.mockResolvedValue({
    success: true,
    enabled: true,
    require_pin: true,
    pin_code: "654321",
  });
  apiMock.logoutRemote.mockResolvedValue({ success: true, message: "已退出" });
  apiMock.allowRemoteFirewall.mockResolvedValue({ success: true, message: "已放行" });
  apiMock.restartRemoteServer.mockResolvedValue({ success: true, message: "已重启" });

  apiMock.getAdapters.mockImplementation(async () => ({
    success: true,
    adapters: mockAdaptersList,
  }));
  apiMock.getAdapterDetail.mockImplementation(async (adapterId: unknown) => {
    const id = String(adapterId);
    if (id === "my_script") {
      return {
        success: true,
        adapter: {
          adapter_id: "my_script",
          name: "我的脚本",
          version: "1.0.0",
          is_builtin: false,
          is_user_override: false,
          is_deletable: true,
          delete_action: "delete",
          execution_mode: "cli",
          takeover_mode: "none",
          _file_path: "data/adapters/my_script.yml",
          _raw_yaml: CUSTOM_YAML,
        },
      };
    }
    if (id === "maa") {
      return {
        success: true,
        adapter: {
          adapter_id: "maa",
          name: "MAA 助手",
          version: "2.0.0",
          is_builtin: true,
          is_user_override: true,
          is_deletable: true,
          delete_action: "reset",
          execution_mode: "cli",
          takeover_mode: "none",
          _file_path: "data/adapters/maa.yml",
          _raw_yaml: BUILTIN_OVERRIDE_YAML,
        },
      };
    }
    return {
      success: true,
      adapter: {
        adapter_id: "generic",
        name: "通用适配器",
        version: "1.0.0",
        is_builtin: true,
        is_user_override: false,
        is_deletable: false,
        delete_action: "none",
        execution_mode: "cli",
        takeover_mode: "none",
        _file_path: "(builtin)",
        _raw_yaml: GENERIC_YAML,
      },
    };
  });
  apiMock.saveAdapterYaml.mockResolvedValue({
    success: true,
    message: "适配器 YAML 已保存",
  });
  apiMock.createAdapterDraft.mockResolvedValue({ success: true });
  apiMock.testAdapter.mockResolvedValue({ success: true });
  apiMock.deleteAdapter.mockResolvedValue({ success: true });
});

afterEach(() => {
  cleanup();
  resetAllStores();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  window.localStorage.clear();
  document.getElementById("optical-viewport")?.remove();
  clearOpticalAttrs();
});

describe("WebuiView", () => {
  it("starts on the blank launcher tab with only WebUI-capable tool cards and no 显示全部脚本 button", () => {
    seedStores({
      tools: [
        makeTool({
          id: "t-web",
          name: "WebUI 脚本",
          web_ui_url: "http://127.0.0.1:8080",
        }),
        makeTool({ id: "t-plain", name: "普通脚本" }),
      ],
    });

    renderWithProviders(<WebuiView />);

    expect(screen.getByRole("tab", { name: "空白标签页" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByText("选择要接管的 WebUI 工具")).toBeInTheDocument();
    expect(screen.getByText("WebUI 脚本")).toBeInTheDocument();
    expect(screen.queryByText("普通脚本")).not.toBeInTheDocument();
    expect(screen.queryByText("显示全部脚本")).not.toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "打开页签" })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "拉起并接管" })).toHaveLength(1);
    expect(
      screen.queryByRole("button", { name: "接管 / 启动 WebUI" }),
    ).not.toBeInTheDocument();
  });

  it("deduplicates multiple processes under the same ToolEntry into a single WebUI card", () => {
    const tool: ToolEntry = {
      ...createEmptyToolEntry("g1"),
      id: "tool_maa",
      name: "MaaFgo",
      web_ui_url: "http://127.0.0.1:12701",
    };
    const p1: ProcessConfig = { ...createEmptyProcess(tool.id), id: "proc_1", name: "日常" };
    const p2: ProcessConfig = { ...createEmptyProcess(tool.id), id: "proc_2", name: "活动" };
    const p3: ProcessConfig = { ...createEmptyProcess(tool.id), id: "proc_3", name: "抽卡" };
    applyAppStateConfig({
      config: {
        games: [{ id: "g1", name: "FGO", platform: "emulator" }],
        tools: [tool],
        processes: [p1, p2, p3],
        queues: [],
        schedules: [],
        remote: { enabled: false },
        settings: { close_to_tray_behavior: "ask" },
      },
      adapters: {},
      running_tools: {},
      queue_state: { running: false },
      schedule_states: {},
      shutdown_remaining_seconds: 0,
      history: [],
      anomalies: [],
      logs: [],
      tray_status: { supported: false, active: false },
    });

    renderWithProviders(<WebuiView />);

    expect(screen.getByText("共 1 个")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "拉起并接管" })).toHaveLength(1);
    expect(screen.getByText("MaaFgo")).toBeInTheDocument();
    expect(screen.getByText("FGO")).toBeInTheDocument();
    expect(screen.getByText("http://127.0.0.1:12701")).toBeInTheDocument();
  });

  it("takes over a WebUI-capable tool and renders an iframe in browser mode", async () => {
    seedStores({
      tools: [
        makeTool({
          id: "t-web",
          name: "WebUI 脚本",
          web_ui_url: "http://127.0.0.1:8080",
        }),
        makeTool({ id: "t-plain", name: "普通脚本" }),
      ],
    });
    apiMock.takeoverToolWeb.mockResolvedValue({
      success: true,
      ready: true,
      url: "http://127.0.0.1:8080",
      port: 8080,
      embeddable: true,
      managed_by_gab: true,
      message: "WebUI 已接管",
    });

    renderWithProviders(<WebuiView />);

    fireEvent.click(screen.getByRole("button", { name: "打开页签" }));

    const webuiTablist = screen.getByRole("tablist", { name: "WebUI 标签页" });
    expect(webuiTablist).toHaveAttribute("data-variant", "browser");
    const toolTab = await screen.findByRole("tab", { name: /WebUI 脚本/ });
    expect(toolTab).toHaveAttribute("aria-selected", "true");
    const closeTabBtn = screen.getByRole("button", { name: "关闭 WebUI 脚本" });
    expect(closeTabBtn).toBeInTheDocument();
    expect(closeTabBtn.closest(".gab-browser-tab")).toBe(
      toolTab.closest(".gab-browser-tab"),
    );

    const takeoverButton = await screen.findByRole("button", {
      name: "接管 / 启动 WebUI",
    });
    expect(screen.getByRole("button", { name: "重新加载" })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "在系统浏览器中打开" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "停止 Web 服务" })).toBeInTheDocument();

    fireEvent.click(takeoverButton);

    await waitFor(() => {
      expect(apiMock.takeoverToolWeb).toHaveBeenCalledWith("tool_t-web", true);
    });

    const iframe = await screen.findByTitle("WebUI 脚本");
    expect(iframe.tagName).toBe("IFRAME");
    expect(iframe).toHaveAttribute("src", "http://127.0.0.1:8080");
    expect(screen.getByText("服务在线")).toBeInTheDocument();
    expect(screen.getByText("GAB 托管")).toBeInTheDocument();
    await waitFor(() => {
      expect(getToastRegion()).toHaveTextContent("WebUI 已就绪");
    });
  });

  it("stops the Web service for the active tool", async () => {
    const tool = makeTool({
      id: "t-web",
      name: "WebUI 脚本",
      web_ui_url: "http://127.0.0.1:8080",
    });
    seedStores({
      tools: [tool],
      runningTools: {
        "t-web": {
          tool_id: "t-web",
          tool_name: "WebUI 脚本",
          run_kind: "service",
          web_port: 8080,
        },
      },
    });

    renderWithProviders(<WebuiView />);
    fireEvent.click(screen.getByRole("button", { name: "打开页签" }));

    expect(await screen.findByText("服务在线")).toBeInTheDocument();
    const stopButton = await screen.findByRole("button", { name: "停止 Web 服务" });
    expect(stopButton).toBeEnabled();
    fireEvent.click(stopButton);

    await waitFor(() => {
      expect(apiMock.stopToolWebService).toHaveBeenCalledWith("tool_t-web");
    });
    await waitFor(() => {
      expect(getToastRegion()).toHaveTextContent("已停止 Web 服务");
    });
  });

  it("renders the embed-blocked notice with block_reason instead of an iframe", async () => {
    seedStores({
      tools: [
        makeTool({
          id: "t-web",
          name: "WebUI 脚本",
          web_ui_url: "http://127.0.0.1:8080",
        }),
      ],
    });
    apiMock.takeoverToolWeb.mockResolvedValue({
      success: true,
      ready: true,
      url: "http://127.0.0.1:8080",
      port: 8080,
      embeddable: false,
      block_reason: "X-Frame-Options: DENY",
      message: "服务禁止内嵌",
    });

    renderWithProviders(<WebuiView />);
    fireEvent.click(screen.getByRole("button", { name: "拉起并接管" }));

    expect(await screen.findByText("目标服务禁止内嵌")).toBeInTheDocument();
    expect(screen.getByText("X-Frame-Options: DENY")).toBeInTheDocument();
    expect(screen.getByText("内嵌受限")).toBeInTheDocument();
    expect(
      screen.getAllByRole("button", { name: "在系统浏览器中打开" }),
    ).toHaveLength(1);
    expect(
      screen.getByRole("button", { name: "关闭 WebUI 脚本" }),
    ).toBeInTheDocument();
    expect(document.querySelector("iframe")).toBeNull();
  });

  it("mounts a native Tauri child webview, hides it while the viewport is inert, and closes it on unmount", async () => {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(
      ({
        x: 10,
        y: 20,
        width: 800,
        height: 600,
        top: 20,
        left: 10,
        right: 810,
        bottom: 620,
        toJSON: () => ({}),
      }) as DOMRect,
    );
    const viewport = document.createElement("div");
    viewport.id = "optical-viewport";
    document.body.appendChild(viewport);

    tauriMock.canUseNativeChildWebview.mockReturnValue(true);
    seedStores({
      tools: [
        makeTool({
          id: "t-web",
          name: "WebUI 脚本",
          web_ui_url: "http://127.0.0.1:8080",
        }),
      ],
    });
    apiMock.takeoverToolWeb.mockResolvedValue({
      success: true,
      ready: true,
      url: "http://127.0.0.1:8080",
      port: 8080,
      embeddable: true,
    });

    const { unmount } = renderWithProviders(<WebuiView />);
    fireEvent.click(screen.getByRole("button", { name: "拉起并接管" }));

    await waitFor(() => {
      expect(tauriMock.mountChildWebview).toHaveBeenCalledWith(
        expect.objectContaining({
          x: 10,
          y: 20,
          width: 800,
          height: 600,
          url: "http://127.0.0.1:8080",
          forceReload: true,
        }),
      );
    });
    expect(
      await screen.findByText("原生 Tauri WebView 已挂载 (http://127.0.0.1:8080)"),
    ).toBeInTheDocument();
    expect(document.querySelector("iframe")).toBeNull();

    tauriMock.setChildWebviewVisible.mockClear();
    viewport.setAttribute("inert", "");
    await waitFor(() => {
      expect(tauriMock.setChildWebviewVisible).toHaveBeenCalledWith(false);
    });

    viewport.removeAttribute("inert");
    await waitFor(() => {
      const calls = tauriMock.setChildWebviewVisible.mock.calls;
      expect(calls[calls.length - 1]).toEqual([true]);
    });

    unmount();
    await waitFor(() => {
      expect(tauriMock.closeChildWebview).toHaveBeenCalled();
    });
  });
});

describe("GeneralSettingsTab", () => {
  it("updates document optical attributes across all 4 upstream Optical Lens 4D controls", async () => {
    renderWithProviders(<GeneralSettingsTab />);

    await waitFor(() => {
      expect(document.documentElement.getAttribute("data-theme")).toBe("oled");
    });
    expect(document.documentElement.getAttribute("data-prism")).toBe("apo");

    const themeGroup = screen.getByRole("radiogroup", { name: "表面阶梯主题" });
    expect(within(themeGroup).getAllByRole("radio")).toHaveLength(4);
    const themePresets = [
      { label: "Deep Cyan", theme: "deep-cyan" },
      { label: "Eclipse Red", theme: "eclipse-red" },
      { label: "Optical White", theme: "white" },
      { label: "OLED 纯黑", theme: "oled" },
    ] as const;
    for (const preset of themePresets) {
      fireEvent.click(within(themeGroup).getByRole("radio", { name: preset.label }));
      await waitFor(() => {
        expect(document.documentElement.getAttribute("data-theme")).toBe(preset.theme);
      });
      expect(
        within(themeGroup).getByRole("radio", { name: preset.label }),
      ).toHaveAttribute("aria-checked", "true");
    }

    const prismGroup = screen.getByRole("tablist", { name: "棱镜色散模式" });
    fireEvent.click(within(prismGroup).getByRole("tab", { name: "全光谱棱镜" }));
    await waitFor(() => {
      expect(document.documentElement.getAttribute("data-prism")).toBe("on");
    });

    const ambientGroup = screen.getByRole("tablist", { name: "环境光晕渲染" });
    fireEvent.click(within(ambientGroup).getByRole("tab", { name: "常驻流光" }));
    await waitFor(() => {
      expect(document.documentElement.getAttribute("data-ambient")).toBe("on");
    });

    const fontGroup = screen.getByRole("tablist", { name: "字体体系" });
    fireEvent.click(within(fontGroup).getByRole("tab", { name: "Inter" }));
    await waitFor(() => {
      expect(document.documentElement.getAttribute("data-font")).toBe("inter");
    });

    const motionGroup = screen.getByRole("tablist", { name: "动效与减弱视觉" });
    expect(
      within(motionGroup).getByRole("tab", { name: "标准" }),
    ).toHaveAttribute("aria-selected", "true");
    fireEvent.click(within(motionGroup).getByRole("tab", { name: "减弱" }));
    await waitFor(() => {
      expect(document.documentElement.getAttribute("data-optical-reduced")).toBe("true");
    });
    expect(
      within(motionGroup).getByRole("tab", { name: "减弱" }),
    ).toHaveAttribute("aria-selected", "true");
  });

  it("saves toggled general settings and surfaces the autostart_sync warning", async () => {
    seedStores({
      settings: {
        close_to_tray_behavior: "ask",
        start_minimized_to_tray: false,
        auto_start_on_boot: false,
      },
    });
    apiMock.saveGlobalSettings.mockImplementation(async (settings: unknown) => {
      const payload = settings as GlobalPresetSettings;
      return {
        success: true,
        settings: payload,
        autostart_sync: { success: false, error: "schtasks 拒绝访问" },
      };
    });

    renderWithProviders(<GeneralSettingsTab />);

    const startMinimized = screen.getByRole("switch", {
      name: "启动时自动隐藏至托盘",
    });
    expect(startMinimized).toHaveAttribute("aria-checked", "false");
    fireEvent.click(startMinimized);
    expect(startMinimized).toHaveAttribute("aria-checked", "true");

    const autoStart = screen.getByRole("switch", {
      name: "开机自启动 GAB",
    });
    expect(autoStart).toHaveAttribute("aria-checked", "false");
    fireEvent.click(autoStart);
    expect(autoStart).toHaveAttribute("aria-checked", "true");

    expect(
      screen.queryByRole("button", { name: "保存通用设置" }),
    ).not.toBeInTheDocument();

    await waitFor(
      () => {
        const calls = apiMock.saveGlobalSettings.mock.calls;
        expect(calls.length).toBeGreaterThan(0);
        const saved = calls[calls.length - 1]?.[0] as GlobalPresetSettings;
        expect(saved).toMatchObject({
          start_minimized_to_tray: true,
          auto_start_on_boot: true,
          close_to_tray_behavior: "ask",
        });
      },
      { timeout: 2000 },
    );

    expect(
      await screen.findByText("开机自启动同步失败：schtasks 拒绝访问"),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(getToastRegion()).toHaveTextContent("设置已保存，但开机自启动同步失败");
      expect(getToastRegion()).toHaveTextContent("schtasks 拒绝访问");
    });
    expect(apiMock.getTrayStatus).toHaveBeenCalled();
  });

  it("checks for self-updates and confirms via ConfirmProvider before exiting the app", async () => {
    seedStores({
      settings: { close_to_tray_behavior: "ask" },
    });
    apiMock.checkSelfUpdate.mockResolvedValue({
      success: true,
      current_version: "v0.7.3",
      latest_version: "v0.8.0",
      has_update: true,
      install_mode: "portable",
      can_self_update: true,
      release_url: "https://github.com/demo/GAB/releases/tag/v0.8.0",
      release_notes: "修复若干问题",
    });

    renderWithProviders(<GeneralSettingsTab />);

    fireEvent.click(screen.getByRole("button", { name: "检查更新" }));

    await waitFor(() => {
      expect(apiMock.checkSelfUpdate).toHaveBeenCalledWith(true);
    });
    expect(await screen.findByText("v0.8.0")).toBeInTheDocument();
    expect(screen.getByText("修复若干问题")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "立即更新" })).toBeEnabled();
    await waitFor(() => {
      expect(getToastRegion()).toHaveTextContent("发现新版本");
    });

    fireEvent.click(screen.getByRole("button", { name: "彻底退出 GAB" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(
      within(dialog).getByRole("heading", { name: "彻底退出 GAB？" }),
    ).toBeInTheDocument();
    expect(apiMock.exitApp).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole("button", { name: "彻底退出" }));

    await waitFor(() => {
      expect(apiMock.exitApp).toHaveBeenCalledTimes(1);
      expect(apiMock.exitApp).toHaveBeenCalledWith(true);
    });
    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
      expect(document.querySelector(".optical-dialog-layer")).toBeNull();
    });
    await waitFor(() => {
      expect(getToastRegion()).toHaveTextContent("正在彻底退出 GAB");
    });
  });
});

describe("RemotePortalTab", () => {
  it("loads remote info, toggles and saves config, and generates a PIN", async () => {
    apiMock.getRemoteInfo.mockResolvedValue(makeRemoteInfo());
    apiMock.saveRemoteConfig.mockResolvedValue({
      success: true,
      enabled: true,
      require_pin: true,
      pin_code: "654321",
      custom_remote_url: "https://gab.example.com",
      token_ttl_hours: 24,
      needs_restart: true,
    });
    apiMock.generateRemotePin.mockResolvedValue({
      success: true,
      enabled: true,
      require_pin: true,
      pin_code: "987654",
    });

    renderWithProviders(<RemotePortalTab />);

    expect(await screen.findByText("127.0.0.1:8765")).toBeInTheDocument();
    expect(apiMock.getRemoteInfo).toHaveBeenCalledTimes(1);

    const enabledSwitch = screen.getByRole("switch", {
      name: "启用局域网 / 远程控制台监听",
    });
    expect(enabledSwitch).toHaveAttribute("aria-checked", "false");
    fireEvent.click(enabledSwitch);
    expect(enabledSwitch).toHaveAttribute("aria-checked", "true");

    fireEvent.change(screen.getByLabelText("访问 PIN 码"), {
      target: { value: "654321" },
    });
    fireEvent.change(screen.getByLabelText("令牌有效期"), {
      target: { value: "24" },
    });
    fireEvent.change(screen.getByLabelText("自定义远程地址"), {
      target: { value: "https://gab.example.com" },
    });

    expect(
      screen.queryByRole("button", { name: "保存远程配置" }),
    ).not.toBeInTheDocument();

    await waitFor(
      () => {
        const calls = apiMock.saveRemoteConfig.mock.calls;
        expect(calls.length).toBeGreaterThan(0);
        expect(calls[calls.length - 1]?.[0]).toEqual({
          enabled: true,
          require_pin: true,
          pin_code: "654321",
          custom_remote_url: "https://gab.example.com",
          token_ttl_hours: 24,
        });
      },
      { timeout: 2000 },
    );
    expect(
      await screen.findByText("监听配置已变更，当前后端仍在旧地址监听"),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "随机生成" }));

    await waitFor(() => {
      expect(apiMock.generateRemotePin).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(screen.getByLabelText("访问 PIN 码")).toHaveValue("987654");
    });
    await waitFor(() => {
      expect(getToastRegion()).toHaveTextContent("已生成新的 6 位 PIN 码");
    });
  });

  it("allows char-by-char PIN typing without rollback and omits stale unsaved badge", async () => {
    apiMock.getRemoteInfo.mockResolvedValue(
      makeRemoteInfo({ pin_code: "123456" }),
    );
    apiMock.saveRemoteConfig.mockResolvedValue(
      makeRemoteInfo({ pin_code: "889900" }),
    );

    renderWithProviders(<RemotePortalTab />);

    const pinInput = await screen.findByLabelText("访问 PIN 码");
    await waitFor(() => expect(pinInput).toHaveValue("123456"));

    // Typing a short partial PIN keeps user input intact instead of rolling back.
    fireEvent.change(pinInput, { target: { value: "88" } });
    expect(pinInput).toHaveValue("88");
    expect(screen.queryByText("有未保存修改")).not.toBeInTheDocument();
    expect(
      screen.getByText(/访问 PIN 码需 4–16 位字符/),
    ).toBeInTheDocument();
    expect(apiMock.saveRemoteConfig).not.toHaveBeenCalled();

    // Completing to a valid PIN auto-saves cleanly.
    fireEvent.change(pinInput, { target: { value: "889900" } });
    expect(pinInput).toHaveValue("889900");
    await waitFor(
      () => {
        expect(apiMock.saveRemoteConfig).toHaveBeenCalledWith(
          expect.objectContaining({ pin_code: "889900" }),
        );
      },
      { timeout: 1500 },
    );
  });

  it("generates a pairing QR image with an encoded SVG data URL", async () => {
    apiMock.getRemoteInfo.mockResolvedValue(makeRemoteInfo());
    const qrSvg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="220" height="220"><rect width="220" height="220"/></svg>';
    apiMock.createRemotePairingQr.mockResolvedValue({
      success: true,
      url: "http://192.168.1.5:8765/m?pairing=abc",
      svg: qrSvg,
      ttl_seconds: 300,
    });

    renderWithProviders(<RemotePortalTab />);

    const qrButton = screen.getByRole("button", { name: "生成配对二维码" });
    await waitFor(() => {
      expect(screen.getByText("127.0.0.1:8765")).toBeInTheDocument();
      expect(qrButton).toBeEnabled();
    });

    fireEvent.click(qrButton);

    await waitFor(() => {
      expect(apiMock.createRemotePairingQr).toHaveBeenCalledWith({
        base_url: "http://192.168.1.5:8765",
        with_pairing_code: false,
      });
    });

    const qrImage = await screen.findByAltText("移动端配对二维码");
    expect(qrImage.tagName).toBe("IMG");
    const src = qrImage.getAttribute("src") ?? "";
    expect(src.startsWith("data:image/svg+xml")).toBe(true);
    expect(src).not.toContain("<svg");
    expect(qrImage.parentElement?.querySelector("svg")).toBeNull();
    expect(
      screen.getByText("http://192.168.1.5:8765/m?pairing=abc"),
    ).toBeInTheDocument();
  });

  it("renders read-only remote notice and logs out remote sessions", async () => {
    apiMock.getRemoteInfo.mockResolvedValue(
      makeRemoteInfo({ is_local: false, is_admin: false }),
    );

    renderWithProviders(<RemotePortalTab />);

    expect(
      await screen.findByText(
        "安全红线：远程会话仅可查看连接状态或退出登录，修改远程配置须在本机执行",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText("远程已鉴权会话")).toBeInTheDocument();
    expect(screen.getByText("仅本机可编辑")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "保存远程配置" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("switch", { name: "启用局域网 / 远程控制台监听" }),
    ).toBeDisabled();
    expect(screen.getByLabelText("访问 PIN 码")).toBeDisabled();
    expect(
      screen.queryByRole("button", { name: "放行 Windows 防火墙" }),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "退出远程登录" }));

    await waitFor(() => {
      expect(apiMock.logoutRemote).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(getToastRegion()).toHaveTextContent("已退出远程登录");
    });
  });
});

describe("AdapterCenterTab", () => {
  it("loads adapters, selects one for detail, edits YAML, and saves", async () => {
    mockAdaptersList = [
      makeAdapterSummary(),
      makeAdapterSummary({
        adapter_id: "my_script",
        name: "我的脚本",
        is_builtin: false,
        is_user_override: false,
        is_deletable: true,
        delete_action: "delete",
        description: "自定义脚本适配器",
      }),
    ];

    renderWithProviders(<AdapterCenterTab />);

    await waitFor(() => {
      expect(apiMock.getAdapterDetail).toHaveBeenCalledWith("generic");
    });
    await waitFor(() => {
      expect(screen.getByLabelText("适配器 YAML 源码")).toHaveValue(GENERIC_YAML);
    });

    fireEvent.click(screen.getByRole("option", { name: /我的脚本/ }));

    await waitFor(() => {
      expect(apiMock.getAdapterDetail).toHaveBeenCalledWith("my_script");
    });
    await waitFor(() => {
      expect(screen.getByLabelText("适配器 YAML 源码")).toHaveValue(CUSTOM_YAML);
    });

    const editedYaml = `${CUSTOM_YAML}version: 1.0.1\n`;
    fireEvent.change(screen.getByLabelText("适配器 YAML 源码"), {
      target: { value: editedYaml },
    });
    expect(screen.getByText("未保存修改")).toBeInTheDocument();

    const saveButton = screen.getByRole("button", {
      name: "保存适配器 YAML",
    });
    await waitFor(() => expect(saveButton).toBeEnabled());
    fireEvent.click(saveButton);

    await waitFor(() => {
      expect(apiMock.saveAdapterYaml).toHaveBeenCalledWith("my_script", editedYaml);
    });
    await waitFor(() => {
      expect(getToastRegion()).toHaveTextContent("适配器 YAML 已保存");
      expect(getToastRegion()).toHaveTextContent("adapter_id: my_script");
    });
  });

  it("enforces is_builtin / is_user_override / is_deletable / delete_action buttons across none, reset, and delete", async () => {
    mockAdaptersList = [
      makeAdapterSummary({
        adapter_id: "generic",
        name: "通用适配器",
        is_builtin: true,
        is_user_override: false,
        is_deletable: false,
        delete_action: "none",
      }),
      makeAdapterSummary({
        adapter_id: "maa",
        name: "MAA 助手",
        is_builtin: true,
        is_user_override: true,
        is_deletable: true,
        delete_action: "reset",
      }),
      makeAdapterSummary({
        adapter_id: "my_script",
        name: "我的脚本",
        is_builtin: false,
        is_user_override: false,
        is_deletable: true,
        delete_action: "delete",
      }),
    ];

    renderWithProviders(<AdapterCenterTab />);

    // 1. Built-in non-overridden adapter (delete_action: "none") -> neither 恢复默认 nor 删除
    await waitFor(() => {
      expect(screen.getByLabelText("适配器 YAML 源码")).toHaveValue(GENERIC_YAML);
    });
    expect(screen.queryByRole("button", { name: "恢复默认" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "删除" })).not.toBeInTheDocument();

    // 2. Built-in overridden adapter (delete_action: "reset") -> shows 恢复默认, NOT 删除
    fireEvent.click(screen.getByRole("option", { name: /MAA 助手/ }));
    await waitFor(() => {
      expect(screen.getByLabelText("适配器 YAML 源码")).toHaveValue(BUILTIN_OVERRIDE_YAML);
    });
    const resetBtn = screen.getByRole("button", { name: "恢复默认" });
    expect(resetBtn).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "删除" })).not.toBeInTheDocument();

    apiMock.deleteAdapter.mockResolvedValueOnce({
      success: true,
      action: "reset",
      message: "已恢复内置默认适配器",
    });
    fireEvent.click(resetBtn);
    const resetDialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(resetDialog).getByRole("button", { name: "恢复默认" }));
    await waitFor(() => {
      expect(apiMock.deleteAdapter).toHaveBeenCalledWith("maa");
    });
    await waitFor(() => {
      expect(document.querySelector(".optical-dialog-layer")).toBeNull();
    });

    // 3. Custom adapter (delete_action: "delete") -> shows 删除, NOT 恢复默认
    fireEvent.click(screen.getByRole("option", { name: /我的脚本/ }));
    await waitFor(() => {
      expect(screen.getByLabelText("适配器 YAML 源码")).toHaveValue(CUSTOM_YAML);
    });
    const deleteBtn = screen.getByRole("button", { name: "删除" });
    expect(deleteBtn).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "恢复默认" })).not.toBeInTheDocument();

    apiMock.deleteAdapter.mockResolvedValueOnce({
      success: true,
      action: "delete",
      message: "已删除自定义适配器",
    });
    fireEvent.click(deleteBtn);
    const deleteDialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(deleteDialog).getByRole("button", { name: "删除" }));
    await waitFor(() => {
      expect(apiMock.deleteAdapter).toHaveBeenCalledWith("my_script");
    });
    await waitFor(() => {
      expect(document.querySelector(".optical-dialog-layer")).toBeNull();
    });
  });

  it("generates a new adapter draft and displays the probe summary", async () => {
    const draftYaml = "adapter_id: my_script\nname: 我的脚本\n";
    apiMock.createAdapterDraft.mockResolvedValue({
      success: true,
      adapter_id: "my_script",
      raw_yaml: draftYaml,
      adapter: {
        adapter_id: "my_script",
        name: "我的脚本",
        execution_mode: "cli",
        takeover_mode: "none",
        is_builtin: false,
        _raw_yaml: draftYaml,
      },
      probe_summary: {
        probed: true,
        execution_mode: "cli",
        flags_count: 3,
        github_repo: "https://github.com/demo/my_script",
        current_version: "v1.2.3",
        manual_todo: ["确认 CLI 参数", "核对进程特征"],
        root_dir: "F:\\Tools\\my_script",
      },
    });

    renderWithProviders(<AdapterCenterTab />);
    await waitFor(() => {
      expect(apiMock.getAdapterDetail).toHaveBeenCalledWith("generic");
    });

    fireEvent.click(screen.getByRole("button", { name: /生成新草稿/ }));
    expect(
      await screen.findByRole("heading", { name: "生成新适配器草稿" }),
    ).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/adapter_id/), {
      target: { value: "my_script" },
    });
    fireEvent.change(screen.getByLabelText("本地工具目录（可选）"), {
      target: { value: "F:\\Tools\\my_script" },
    });

    fireEvent.click(
      screen.getByRole("button", { name: "扫描目录并生成 YAML 草稿" }),
    );

    await waitFor(() => {
      expect(apiMock.createAdapterDraft).toHaveBeenCalledWith(
        expect.objectContaining({
          adapter_id: "my_script",
          root_dir: "F:\\Tools\\my_script",
        }),
      );
    });

    expect(await screen.findByText("目录探测摘要")).toBeInTheDocument();
    expect(
      screen.getByText("https://github.com/demo/my_script"),
    ).toBeInTheDocument();
    expect(screen.getByText("v1.2.3")).toBeInTheDocument();
    expect(screen.getByText("确认 CLI 参数")).toBeInTheDocument();
    expect(screen.getByText("核对进程特征")).toBeInTheDocument();
    expect(
      screen.getByText("扫描目录: F:\\Tools\\my_script"),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(getToastRegion()).toHaveTextContent("已生成 YAML 草稿");
    });

    // Enter the YAML editor from the draft preview
    fireEvent.click(screen.getByRole("button", { name: "进入 YAML 编辑器" }));
    expect(await screen.findByText("草稿未保存")).toBeInTheDocument();
    expect(screen.getByLabelText("适配器 YAML 源码")).toHaveValue(draftYaml);
    expect(screen.getByLabelText("用于匹配测试的本地目录")).toHaveValue(
      "F:\\Tools\\my_script",
    );
  });

  it("runs the directory match test and displays matched signatures and diagnostics", async () => {
    apiMock.testAdapter.mockResolvedValue({
      success: true,
      matched: true,
      root_dir: "F:\\Tools\\game",
      matched_signatures: ["sig_main_exe", "sig_config_file"],
      total_signatures: ["sig_main_exe", "sig_config_file", "sig_extra"],
      found_cli_executables: ["bin/run.exe"],
      found_gui_executables: ["Game.exe"],
      diagnostics: ["已检测到帮助参数", "版本探测超时"],
    });

    renderWithProviders(<AdapterCenterTab />);
    await waitFor(() => {
      expect(apiMock.getAdapterDetail).toHaveBeenCalledWith("generic");
    });
    await waitFor(() => {
      expect(screen.getByLabelText("适配器 YAML 源码")).toHaveValue(GENERIC_YAML);
    });

    fireEvent.change(screen.getByLabelText("用于匹配测试的本地目录"), {
      target: { value: "F:\\Tools\\game" },
    });
    fireEvent.click(screen.getByRole("button", { name: "用当前 YAML 测试匹配" }));

    await waitFor(() => {
      expect(apiMock.testAdapter).toHaveBeenCalledWith("generic", {
        root_dir: "F:\\Tools\\game",
        raw_yaml: GENERIC_YAML,
      });
    });

    expect(await screen.findByText("匹配成功")).toBeInTheDocument();
    expect(screen.getByText(/2\s*\/\s*3/)).toBeInTheDocument();
    expect(screen.getByText("sig_main_exe")).toBeInTheDocument();
    expect(screen.getByText("sig_config_file")).toBeInTheDocument();
    expect(screen.getByText("bin/run.exe")).toBeInTheDocument();
    expect(screen.getByText("Game.exe")).toBeInTheDocument();
    expect(screen.getByText("诊断信息")).toBeInTheDocument();
    expect(screen.getByText("已检测到帮助参数")).toBeInTheDocument();
    expect(screen.getByText("版本探测超时")).toBeInTheDocument();
  });
});
