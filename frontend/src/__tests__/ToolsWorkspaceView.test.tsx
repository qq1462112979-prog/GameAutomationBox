import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AdapterSummaryItem,
  AppStatePayload,
  GameEntry,
  GlobalPresetSettings,
  LocalDiscoveryCandidate,
  LocalDiscoverySummary,
  ProcessConfig,
  RunningToolSnapshot,
  ToolEntry,
} from "../api/types.js";
import { ConfirmProvider, ToastProvider } from "../components/overlay/index.js";
import { CliArgsCombobox } from "../components/tools/CliArgsCombobox.js";
import { GameModal } from "../components/tools/GameModal.js";
import { ToolWatchdogSection } from "../components/tools/ToolWatchdogSection.js";
import { ToolsWorkspaceView } from "../components/tools/ToolsWorkspaceView.js";
import {
  cloneSiblingProcess,
  createDefaultWatchdog,
  createDefaultWindowControl,
  createEmptyGame,
  createEmptyProcess,
  createEmptyToolEntry,
  formatVersionDisplay,
  formatWatchdogSummary,
  isNewerVersion,
  normalizeDirPath,
  normalizeProcessNames,
} from "../components/tools/toolsConstants.js";
import { OpticalProvider, type OpticalConfig } from "../optical/react/index.js";
import {
  applyAppStateConfig,
  applyRuntimeSnapshot,
  configStore,
  resetConfigStore,
  resetLogStore,
  resetProcessMonitorStore,
  resetRuntimeStore,
  resetUiStore,
  setAdapters,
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
    getLocalDiscoverySummary: vi.fn(),
    launchGame: vi.fn(),
    saveGame: vi.fn(),
    deleteGame: vi.fn(),
    probePcLaunch: vi.fn(),
    probeEmulatorWindow: vi.fn(),
    testPcWindow: vi.fn(),
    testEmulatorWindow: vi.fn(),
    getEmulatorPackages: vi.fn(),
    probeGameProcesses: vi.fn(),
    pickDialogPath: vi.fn(),
    saveTool: vi.fn(),
    deleteTool: vi.fn(),
    inspectTool: vi.fn(),
    saveProcess: vi.fn(),
    deleteProcess: vi.fn(),
    runProcess: vi.fn(),
    stopProcess: vi.fn(),
    stopProcessWebService: vi.fn(),
    launchToolGui: vi.fn(),
    launchProcessGui: vi.fn(),
    takeoverProcessWeb: vi.fn(),
    takeoverProcessWindow: vi.fn(),
    inspectToolCli: vi.fn(),
    getProcessConfigSchema: vi.fn(),
    saveProcessPresetSequence: vi.fn(),
    saveProcessBlackboxProfile: vi.fn(),
    deleteProcessBlackboxProfile: vi.fn(),
    getProcessConfigFile: vi.fn(),
    getProcessConfigSnapshots: vi.fn(),
    restoreProcessConfigSnapshot: vi.fn(),
    checkToolUpdate: vi.fn(),
    checkAllToolsUpdate: vi.fn(),
    executeToolUpdate: vi.fn(),
    getToolUpdateProgress: vi.fn(),
    scanLocalDiscovery: vi.fn(),
    importLocalDiscovery: vi.fn(),
    inspectDiscoveryCandidate: vi.fn(),
    openLocalToolsDir: vi.fn(),
    getAdapters: vi.fn(),
    getAdapterDetail: vi.fn(),
    getGameIconUrl: vi.fn(),
    getToolIconUrl: vi.fn(),
    getWindowMonitors: vi.fn(),
    openLocalToolsFolder: vi.fn(),
  };

  return {
    ApiError,
    ...fns,
    resetAll: () => {
      for (const fn of Object.values(fns)) fn.mockReset();
    },
  };
});

vi.mock("../api/client.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/client.js")>();
  return {
    ...actual,
    ApiError: apiMock.ApiError,
    apiGet: apiMock.apiGet,
    apiFetch: apiMock.apiFetch,
    getLocalDiscoverySummary: apiMock.getLocalDiscoverySummary,
    launchGame: apiMock.launchGame,
    saveGame: apiMock.saveGame,
    deleteGame: apiMock.deleteGame,
    probePcLaunch: apiMock.probePcLaunch,
    probeEmulatorWindow: apiMock.probeEmulatorWindow,
    testPcWindow: apiMock.testPcWindow,
    testEmulatorWindow: apiMock.testEmulatorWindow,
    getEmulatorPackages: apiMock.getEmulatorPackages,
    probeGameProcesses: apiMock.probeGameProcesses,
    pickDialogPath: apiMock.pickDialogPath,
    saveTool: apiMock.saveTool,
    deleteTool: apiMock.deleteTool,
    inspectTool: apiMock.inspectTool,
    inspectToolDir: apiMock.inspectTool,
    saveProcess: apiMock.saveProcess,
    deleteProcess: apiMock.deleteProcess,
    runProcess: apiMock.runProcess,
    stopProcess: apiMock.stopProcess,
    stopProcessWebService: apiMock.stopProcessWebService,
    launchToolGui: apiMock.launchToolGui,
    launchProcessGui: apiMock.launchProcessGui,
    takeoverProcessWeb: apiMock.takeoverProcessWeb,
    takeoverProcessWindow: apiMock.takeoverProcessWindow,
    inspectToolCli: apiMock.inspectToolCli,
    getProcessConfigSchema: apiMock.getProcessConfigSchema,
    saveProcessPresetSequence: apiMock.saveProcessPresetSequence,
    saveProcessBlackboxProfile: apiMock.saveProcessBlackboxProfile,
    deleteProcessBlackboxProfile: apiMock.deleteProcessBlackboxProfile,
    getProcessConfigFile: apiMock.getProcessConfigFile,
    getProcessConfigSnapshots: apiMock.getProcessConfigSnapshots,
    restoreProcessConfigSnapshot: apiMock.restoreProcessConfigSnapshot,
    checkToolUpdate: apiMock.checkToolUpdate,
    checkAllToolsUpdate: apiMock.checkAllToolsUpdate,
    executeToolUpdate: apiMock.executeToolUpdate,
    getToolUpdateProgress: apiMock.getToolUpdateProgress,
    scanLocalDiscovery: apiMock.scanLocalDiscovery,
    importLocalDiscovery: apiMock.importLocalDiscovery,
    inspectDiscoveryCandidate: apiMock.inspectDiscoveryCandidate,
    openLocalToolsDir: apiMock.openLocalToolsDir,
    openLocalToolsFolder: apiMock.openLocalToolsFolder,
    getAdapters: apiMock.getAdapters,
    getAdapterDetail: apiMock.getAdapterDetail,
    getGameIconUrl: apiMock.getGameIconUrl,
    getToolIconUrl: apiMock.getToolIconUrl,
    getWindowMonitors: apiMock.getWindowMonitors,
  };
});

const OPTICAL_DEFAULTS: OpticalConfig = {
  theme: "oled",
  prism: "apo",
  ambient: "off",
  font: "geist",
};

function makeGame(overrides: Partial<GameEntry> = {}): GameEntry {
  return {
    ...createEmptyGame(overrides.platform ?? "emulator"),
    id: "g1",
    name: "测试游戏",
    ...overrides,
  };
}

function makeTool(overrides: Partial<ToolEntry> = {}): ToolEntry {
  return {
    ...createEmptyToolEntry(overrides.game_id ?? "g1", "测试游戏"),
    id: "t1",
    name: "日常工具",
    ...overrides,
  };
}

function makeProcess(overrides: Partial<ProcessConfig> = {}): ProcessConfig {
  return {
    ...createEmptyProcess(overrides.tool_id ?? "t1", overrides.name ?? "日常流程"),
    id: "p1",
    ...overrides,
  };
}

interface StateOptions {
  games?: GameEntry[];
  tools?: ToolEntry[];
  processes?: ProcessConfig[];
  runningTools?: Record<string, RunningToolSnapshot>;
  settings?: GlobalPresetSettings;
}

function makeState(options: StateOptions = {}): AppStatePayload {
  const games = options.games ?? [makeGame()];
  return {
    config: {
      games,
      tools: options.tools ?? [],
      processes: options.processes ?? [],
      queues: [],
      schedules: [],
      remote: { enabled: false },
      settings: {
        close_to_tray_behavior: "ask",
        confirm_before_delete: true,
        ...options.settings,
      },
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

function makeDiscoverySummary(
  overrides: Partial<LocalDiscoverySummary> = {},
): LocalDiscoverySummary {
  return {
    success: true,
    tools_dir: "tools",
    total_count: 0,
    managed_count: 0,
    unmanaged_count: 0,
    unmanaged_folders: [],
    ...overrides,
  };
}

function makeCandidate(
  overrides: Partial<LocalDiscoveryCandidate> = {},
): LocalDiscoveryCandidate {
  return {
    folder_name: "MaaFgo",
    portable_root_dir: "tools/MaaFgo",
    resolved_root_dir: "F:\\GAB\\tools\\MaaFgo",
    already_managed: false,
    managed_tools: [],
    suggested_name: "FGO 日常",
    suggested_game_id: "g1",
    adapter_id: "generic",
    adapter_name: "通用适配器",
    execution_mode: "cli",
    cli_exec_path: "run.exe",
    cli_args: "",
    gui_exec_path: "",
    gui_args: "",
    external_log_path: "",
    web_ui_url: "",
    require_admin: false,
    current_version: "1.0.0",
    github_repo: "",
    update_method: "github_release",
    detected_features: [],
    has_detected_entry: true,
    ...overrides,
  };
}

function makeAdapter(
  overrides: Partial<AdapterSummaryItem> = {},
): AdapterSummaryItem {
  return {
    adapter_id: "generic",
    name: "通用适配器",
    version: "1.0.0",
    author: "GAB",
    description: "通用测试适配器",
    has_cli_flags: false,
    supports_help_probe: false,
    supports_schema_edit: true,
    has_config_files: false,
    has_task_sequence: true,
    execution_mode: "cli",
    takeover_mode: "",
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

let seededPayload: AppStatePayload = makeState();
let mockDiscoverySummary: LocalDiscoverySummary = makeDiscoverySummary();

function resetAllStores(): void {
  wsBridge.stop();
  resetConfigStore();
  resetRuntimeStore();
  resetLogStore();
  resetProcessMonitorStore();
  resetUiStore();
}

function seedStores(options: StateOptions = {}): AppStatePayload {
  seededPayload = makeState(options);
  applyAppStateConfig(seededPayload);
  applyRuntimeSnapshot(seededPayload);
  setAdapters([makeAdapter()]);
  return seededPayload;
}

function renderWithProviders(ui: ReactNode) {
  return render(
    <OpticalProvider
      defaults={OPTICAL_DEFAULTS}
      storageKey="gab-tools-workspace-test-optical"
    >
      <ToastProvider>
        <ConfirmProvider>{ui}</ConfirmProvider>
      </ToastProvider>
    </OpticalProvider>,
  );
}

beforeEach(() => {
  window.localStorage.clear();
  apiMock.resetAll();
  resetAllStores();
  mockDiscoverySummary = makeDiscoverySummary();
  seedStores();

  apiMock.apiGet.mockImplementation(async (path: unknown) => {
    const url = String(path);
    if (url.startsWith("/api/tools/local-discovery/summary")) {
      return mockDiscoverySummary;
    }
    if (url.startsWith("/api/adapters")) {
      return { success: true, adapters: [makeAdapter()] };
    }
    if (url.startsWith("/api/state")) {
      return seededPayload;
    }
    return { success: true };
  });
  apiMock.apiFetch.mockResolvedValue({ success: true });
  apiMock.getLocalDiscoverySummary.mockImplementation(async () => mockDiscoverySummary);
  apiMock.getLocalDiscoverySummary.mockResolvedValue(mockDiscoverySummary);
  apiMock.scanLocalDiscovery.mockResolvedValue({
    success: true,
    tools_dir: "tools",
    total_count: 0,
    managed_count: 0,
    unmanaged_count: 0,
    items: [],
  });
  apiMock.getAdapters.mockResolvedValue({ success: true, adapters: [makeAdapter()] });
  apiMock.getGameIconUrl.mockReturnValue("/api/games/icon");
  apiMock.getToolIconUrl.mockImplementation((toolId: unknown) =>
    `/api/tools/${encodeURIComponent(String(toolId))}/icon`,
  );
  apiMock.getWindowMonitors.mockResolvedValue({ monitors: [] });
  apiMock.openLocalToolsFolder.mockResolvedValue({ success: true });
  apiMock.saveGame.mockImplementation(async (game: unknown) => ({ success: true, game }));
  apiMock.saveTool.mockImplementation(async (tool: Partial<ToolEntry>) => {
    const saved: ToolEntry = {
      ...makeTool(),
      ...(tool as ToolEntry),
      id: tool.id || "t_new",
    };
    seededPayload = {
      ...seededPayload,
      config: {
        ...seededPayload.config,
        tools: [
          ...(seededPayload.config.tools ?? []).filter((item) => item.id !== saved.id),
          saved,
        ],
      },
    };
    return { success: true, tool: saved };
  });
  apiMock.deleteTool.mockImplementation(async (toolId: string) => {
    seededPayload = {
      ...seededPayload,
      config: {
        ...seededPayload.config,
        tools: (seededPayload.config.tools ?? []).filter((item) => item.id !== toolId),
        processes: (seededPayload.config.processes ?? []).filter(
          (item) => item.tool_id !== toolId,
        ),
      },
    };
    return { success: true, deleted_tool_ids: [toolId], deleted_process_ids: [] };
  });
  apiMock.saveProcess.mockImplementation(
    async (process: Partial<ProcessConfig> & Pick<ProcessConfig, "tool_id" | "name">) => {
      const saved: ProcessConfig = {
        ...makeProcess({ tool_id: process.tool_id, name: process.name }),
        ...(process as ProcessConfig),
        id: process.id || "p_new",
      };
      seededPayload = {
        ...seededPayload,
        config: {
          ...seededPayload.config,
          processes: [
            ...(seededPayload.config.processes ?? []).filter((item) => item.id !== saved.id),
            saved,
          ],
        },
      };
      return { success: true, process: saved };
    },
  );
  apiMock.deleteProcess.mockImplementation(async (processId: string) => {
    seededPayload = {
      ...seededPayload,
      config: {
        ...seededPayload.config,
        processes: (seededPayload.config.processes ?? []).filter(
          (item) => item.id !== processId,
        ),
      },
    };
    return { success: true, deleted_process_ids: [processId] };
  });
  apiMock.launchGame.mockResolvedValue({ success: true, message: "游戏已启动" });
  apiMock.launchToolGui.mockResolvedValue({ success: true, message: "已启动客户端" });
  apiMock.launchProcessGui.mockResolvedValue({ success: true, message: "已启动客户端" });
  apiMock.runProcess.mockResolvedValue({ success: true, message: "已启动流程" });
  apiMock.stopProcess.mockResolvedValue({ success: true, message: "已停止流程" });
  apiMock.stopProcessWebService.mockResolvedValue({
    success: true,
    message: "已停止 Web 服务",
  });
  apiMock.getProcessConfigSnapshots.mockResolvedValue({ success: true, snapshots: [] });
  apiMock.getProcessConfigFile.mockResolvedValue({
    success: true,
    key: "",
    label: "",
    path: "",
    format: "text",
    raw_text: "",
  });
  apiMock.getProcessConfigSchema.mockResolvedValue({
    success: true,
    data: {
      adapter_id: "generic",
      adapter_name: "通用适配器",
      schema_supported: true,
      has_task_sequence: false,
      blackbox_status: [],
      config_files: [],
    },
  });
  apiMock.saveProcessPresetSequence.mockResolvedValue({ success: true });
  apiMock.checkAllToolsUpdate.mockResolvedValue({
    success: true,
    checked_count: 0,
    updated_tools: [],
    errors: [],
  });
});

afterEach(() => {
  cleanup();
  resetAllStores();
  vi.clearAllMocks();
  window.localStorage.clear();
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

describe("toolsConstants", () => {
  it("cloneSiblingProcess preserves process fields, generates unique names/ids, and resets runtime state", () => {
    const source = makeProcess({
      id: "proc_source",
      name: "日常流程",
      cli_args: "--daily",
      last_run_time: "2026-12-23 08:00:00",
      last_status: "success",
      task_overrides: [{ id: "task1", enabled: true }],
    });
    const clonedA = cloneSiblingProcess(source, ["日常流程"]);
    const clonedB = cloneSiblingProcess(source, ["日常流程", clonedA.name]);
    expect(clonedA.id).not.toBe(source.id);
    expect(clonedA.name).toBe("日常流程 流程 2");
    expect(clonedB.name).toBe("日常流程 流程 3");
    expect(clonedA.tool_id).toBe(source.tool_id);
    expect(clonedA.cli_args).toBe("--daily");
    expect(clonedA.last_status).toBe("idle");
    expect(clonedA.last_run_time).toBeNull();
    expect(clonedA.task_overrides).not.toBe(source.task_overrides);
  });

  it("normalizeProcessNames / formatWatchdogSummary / normalizeDirPath behave consistently", () => {
    expect(normalizeProcessNames("a.exe, b.exe；a.exe\n'c.exe'")).toEqual([
      "a.exe",
      "b.exe",
      "c.exe",
    ]);
    expect(formatWatchdogSummary({ enabled: false })).toBe("未启用看门狗");
    expect(normalizeDirPath("D:/Tools//MyTool/")).toBe("D:\\Tools\\MyTool");
    expect(createDefaultWindowControl().window_mode).toBe("keep");
    expect(createDefaultWatchdog().max_retries).toBe(1);
  });
});

describe("ToolsWorkspaceView · tool/process decoupling", () => {
  it("empty-state 添加工具 opens ToolSettingsModal in create mode and creates a ToolEntry with 0 processes", async () => {
    seedStores({ tools: [], processes: [] });
    renderWithProviders(<ToolsWorkspaceView />);

    const addButtons = screen.getAllByRole("button", { name: "添加工具" });
    fireEvent.click(addButtons[addButtons.length - 1]!);
    expect(await screen.findByRole("heading", { name: "新建工具" })).toBeInTheDocument();
    const dialog = screen.getByRole("dialog");
    expect(dialog.className).toContain("optical-dialog-fixed");
    expect(dialog.style.height).toContain("790px");
    expect(screen.getByLabelText("工具名称 (name)")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("工具名称 (name)"), {
      target: { value: "新建测试工具" },
    });
    fireEvent.click(screen.getByRole("button", { name: "创建工具" }));

    await waitFor(() => expect(apiMock.saveTool).toHaveBeenCalledTimes(1));
    const payload = apiMock.saveTool.mock.calls[0]?.[0] as Partial<ToolEntry>;
    expect(payload.name).toBe("新建测试工具");
    expect(payload.game_id).toBe("g1");
    expect(apiMock.saveProcess).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.getAllByText("新建测试工具").length).toBeGreaterThan(0),
    );
    expect(document.querySelector("[data-tool-id]")).not.toBeNull();
  });

  it("top-bar + button also opens the create-tool modal instead of creating a process", async () => {
    seedStores({ tools: [makeTool({ id: "t1", name: "旧工具" })], processes: [] });
    renderWithProviders(<ToolsWorkspaceView />);
    const toolbar = document.querySelector<HTMLElement>("[data-tools-library]")!;
    const plus = within(toolbar).getByRole("button", { name: "添加工具" });
    fireEvent.click(plus);
    expect(await screen.findByRole("heading", { name: "新建工具" })).toBeInTheDocument();
    expect(apiMock.saveProcess).not.toHaveBeenCalled();
  });

  it("0-process ToolGroupCard shows empty guide and 添加流程 creates the first ProcessConfig then enters detail", async () => {
    seedStores({ tools: [makeTool({ id: "t1", name: "空工具" })], processes: [] });
    renderWithProviders(<ToolsWorkspaceView />);

    expect(screen.getByText("暂无流程预设，添加流程开始编排")).toBeInTheDocument();
    const addProcessButtons = screen.getAllByRole("button", { name: "添加流程" });
    fireEvent.click(addProcessButtons[addProcessButtons.length - 1]!);

    await waitFor(() => expect(apiMock.saveProcess).toHaveBeenCalledTimes(1));
    const payload = apiMock.saveProcess.mock.calls[0]?.[0] as Partial<ProcessConfig>;
    expect(payload.tool_id).toBe("t1");
    expect(payload.name).toContain("空工具");
    expect(apiMock.saveTool).not.toHaveBeenCalled();
    expect(await screen.findByTestId("process-detail-view")).toBeInTheDocument();
  });

  it("deleting the last process keeps the tool card with 0 processes", async () => {
    const tool = makeTool({ id: "t1", name: "保留工具" });
    const proc = makeProcess({ id: "p1", tool_id: "t1", name: "唯一流程" });
    seedStores({ tools: [tool], processes: [proc] });
    renderWithProviders(<ToolsWorkspaceView />);

    const card = document.querySelector<HTMLElement>("[data-tool-id='t1']")!;
    fireEvent.click(within(card).getByRole("button", { name: "删除流程 唯一流程" }));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "删除流程" }));

    await waitFor(() => expect(apiMock.deleteProcess).toHaveBeenCalledWith("p1"));
    await waitFor(() =>
      expect(screen.getByText("暂无流程预设，添加流程开始编排")).toBeInTheDocument(),
    );
    expect(screen.getByText("保留工具")).toBeInTheDocument();
    expect(apiMock.deleteTool).not.toHaveBeenCalled();
  });

  it("ToolSettingsModal edit shows real tool name, 工具名称 input, removes sibling sync banner, and saves via saveTool", async () => {
    const tool = makeTool({ id: "t1", name: "MaaFgo工具本体" });
    const proc = makeProcess({ id: "p1", tool_id: "t1", name: "MaaFgo日常" });
    seedStores({ tools: [tool], processes: [proc] });
    renderWithProviders(<ToolsWorkspaceView />);

    const card = document.querySelector<HTMLElement>("[data-tool-id='t1']")!;
    fireEvent.click(within(card).getByRole("button", { name: "工具设置" }));
    await screen.findByLabelText("工具名称 (name)");
    expect(
      screen.getAllByRole("heading", { name: "MaaFgo工具本体" }).length,
    ).toBeGreaterThan(0);
    expect(screen.getByLabelText("工具名称 (name)")).toHaveValue("MaaFgo工具本体");
    expect(screen.queryByText(/修改将自动保存并同步至/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "删除工具" })).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("工具名称 (name)"), {
      target: { value: "改名工具本体" },
    });
    await waitFor(
      () => {
        const calls = apiMock.saveTool.mock.calls;
        expect(calls.length).toBeGreaterThan(0);
        expect((calls[calls.length - 1]?.[0] as Partial<ToolEntry>).name).toBe(
          "改名工具本体",
        );
      },
      { timeout: 2500 },
    );
    expect(apiMock.saveProcess).not.toHaveBeenCalled();
  });

  it("ProcessDetailView renaming updates only process.name via saveProcess and shows tool name in subtitle", async () => {
    const tool = makeTool({ id: "t1", name: "工具本体名称" });
    const proc = makeProcess({ id: "p1", tool_id: "t1", name: "日常流程" });
    seedStores({ tools: [tool], processes: [proc] });
    renderWithProviders(<ToolsWorkspaceView />);

    fireEvent.click(screen.getByText("日常流程"));
    expect(await screen.findByTestId("process-detail-view")).toBeInTheDocument();
    expect(screen.getByText("工具本体名称")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "重命名流程" }));
    const input = screen.getByLabelText("流程名称");
    fireEvent.change(input, { target: { value: "新流程名称" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => expect(apiMock.saveProcess).toHaveBeenCalled());
    const calls = apiMock.saveProcess.mock.calls;
    const payload = calls[calls.length - 1]?.[0] as Partial<ProcessConfig>;
    expect(payload.id).toBe("p1");
    expect(payload.name).toBe("新流程名称");
    expect(payload.tool_id).toBe("t1");
    expect(apiMock.saveTool).not.toHaveBeenCalled();
    expect(await screen.findByRole("heading", { name: "新流程名称" })).toBeInTheDocument();
    expect(screen.getByText("工具本体名称")).toBeInTheDocument();
  });

  it("stops a running WebUI service via process endpoint and deletes a tool via deleteTool", async () => {
    const tool = makeTool({ id: "t1", name: "Web工具" });
    const proc = makeProcess({ id: "p-web", tool_id: "t1", name: "Web流程" });
    seedStores({
      tools: [tool],
      processes: [proc],
      runningTools: {
        "p-web": {
          tool_id: "p-web",
          tool_name: "Web流程",
          run_kind: "service",
          web_port: 8899,
        },
      },
    });
    renderWithProviders(<ToolsWorkspaceView />);

    const card = document.querySelector<HTMLElement>("[data-tool-id='t1']")!;
    fireEvent.click(within(card).getByRole("button", { name: "停止服务" }));
    await waitFor(() =>
      expect(apiMock.stopProcessWebService).toHaveBeenCalledWith("p-web"),
    );

    fireEvent.click(within(card).getByRole("button", { name: "删除工具 Web工具" }));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "删除工具" }));
    await waitFor(() => expect(apiMock.deleteTool).toHaveBeenCalledWith("t1"));
  });

  it("runs process via runProcess and guards same-root sibling mutex", async () => {
    const toolA = makeTool({ id: "t1", name: "工具A", root_dir: "tools/shared" });
    const toolB = makeTool({ id: "t2", name: "工具B", root_dir: "tools/shared" });
    const procA = makeProcess({ id: "p1", tool_id: "t1", name: "流程A" });
    const procB = makeProcess({ id: "p2", tool_id: "t2", name: "流程B" });
    seedStores({
      tools: [toolA, toolB],
      processes: [procA, procB],
      runningTools: {
        p1: { tool_id: "p1", tool_name: "流程A", run_kind: "task", pid: 1 },
      },
    });
    renderWithProviders(<ToolsWorkspaceView />);
    const cardB = document.querySelector<HTMLElement>("[data-tool-id='t2']")!;
    expect(
      within(cardB).getByText("同目录互斥: 流程A 运行中"),
    ).toBeInTheDocument();
    const runButton = within(cardB).getByRole("button", { name: "运行" });
    expect(runButton).toBeDisabled();
    expect(apiMock.runProcess).not.toHaveBeenCalled();
  });
});

describe("UI cleanup checks", () => {
  it("ToolWatchdogSection folds advanced judge rules by default and shows customized badge", () => {
    function WatchdogHarness() {
      const [cfg, setCfg] = useState(createDefaultWatchdog);
      return (
        <ToolWatchdogSection
          value={cfg}
          externalLogPath=""
          onChange={setCfg}
        />
      );
    }
    const { container } = renderWithProviders(<WatchdogHarness />);
    expect(container.querySelector(".divide-y")).toBeNull();
    expect(container.querySelector(".gab-setting-slab")).toBeNull();
    expect(container.querySelector(".border-t")).toBeNull();

    const toggleBtn = screen.getByRole("button", { name: /展开进阶规则/ });
    expect(toggleBtn).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(toggleBtn);
    expect(
      screen.getByRole("button", { name: /收起进阶规则/ }),
    ).toHaveAttribute("aria-expanded", "true");

    const minRuntimeInput = screen.getByLabelText("最小有效运行时间");
    fireEvent.change(minRuntimeInput, { target: { value: "20" } });
    fireEvent.blur(minRuntimeInput);
    fireEvent.click(screen.getByRole("button", { name: /收起进阶规则/ }));
    expect(
      screen.getByRole("button", { name: /展开进阶规则 · 1 项已改/ }),
    ).toBeInTheDocument();
  });

  it("ToolSettingsModal auto-save never disables inputs or sets modal aria-busy during sync", async () => {
    const tool = makeTool({ id: "t1", name: "MaaFgo", game_id: "g1" });
    const proc = makeProcess({ id: "p1", tool_id: "t1", name: "日常" });
    seedStores({ games: [makeGame()], tools: [tool], processes: [proc] });

    let resolveSave!: (val: { success: boolean; tool: ToolEntry }) => void;
    apiMock.saveTool.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveSave = resolve;
        }),
    );

    renderWithProviders(<ToolsWorkspaceView />);
    const card = document.querySelector<HTMLElement>("[data-tool-id='t1']")!;
    fireEvent.click(within(card).getByRole("button", { name: "工具设置" }));
    const dialog = await screen.findByRole("dialog", { name: /MaaFgo/ });
    const nameInput = within(dialog).getByLabelText("工具名称 (name)");

    fireEvent.change(nameInput, { target: { value: "MaaFgo Pro" } });
    await waitFor(() => expect(apiMock.saveTool).toHaveBeenCalledTimes(1), {
      timeout: 1500,
    });

    // While save request is in flight: dialog must NOT lock/dim and input stays interactive.
    expect(dialog).not.toHaveAttribute("aria-busy", "true");
    expect(nameInput).not.toBeDisabled();

    resolveSave({ success: true, tool: { ...tool, name: "MaaFgo Pro" } });
    await waitFor(() => {
      expect(within(dialog).getByText("已同步")).toBeInTheDocument();
    });
  });

  it("ProcessDetailView watchdog header exposes 恢复默认 button that restores generic defaults", async () => {
    const tool = makeTool({ id: "t1", name: "MaaFgo", game_id: "g1" });
    const proc = makeProcess({
      id: "p1",
      tool_id: "t1",
      name: "种树",
      watchdog: {
        ...createDefaultWatchdog(),
        enabled: true,
        max_duration_minutes: 99,
        max_retries: 4,
      },
    });
    seedStores({ games: [makeGame()], tools: [tool], processes: [proc] });

    renderWithProviders(<ToolsWorkspaceView />);
    fireEvent.click(screen.getByText("种树"));
    const detail = await screen.findByTestId("process-detail-view");
    const restoreBtn = within(detail).getByRole("button", { name: "恢复默认" });
    expect(restoreBtn).not.toBeDisabled();

    fireEvent.click(restoreBtn);
    await waitFor(() => expect(apiMock.saveProcess).toHaveBeenCalled());
    const savedPayload = apiMock.saveProcess.mock.calls.at(-1)?.[0] as ProcessConfig;
    expect(savedPayload.watchdog?.enabled).toBe(true);
    expect(savedPayload.watchdog?.max_duration_minutes).toBe(
      createDefaultWatchdog().max_duration_minutes,
    );
    expect(savedPayload.watchdog?.max_retries).toBe(
      createDefaultWatchdog().max_retries,
    );
  });

  it("GameModal splits policy & window into top-level sections with left waterfall nav, dedicated scroll body, and avoids icon revision bump on name edit", async () => {
    const game = makeGame({ id: "g1", name: "FGO" });
    seedStores({ games: [game], tools: [], processes: [] });
    apiMock.saveGame.mockImplementation(async (payload: GameEntry) => ({
      success: true,
      game: payload,
    }));

    const beforeIconRev = configStore.getSnapshot().gameIconRevision;
    renderWithProviders(
      <GameModal open presentation="inline" initialGame={game} onClose={() => {}} />,
    );

    expect(screen.getAllByText("基本信息与平台入口").length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByText("运行平台与入口")).not.toBeInTheDocument();
    expect(screen.getAllByText("默认启停策略").length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText("默认窗口控制").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByRole("navigation", { name: "游戏配置分区" })).toBeInTheDocument();
    expect(screen.getByTestId("game-editor-scroll-body")).toBeInTheDocument();

    const nameInput = screen.getByLabelText("游戏名称 (name)");
    fireEvent.change(nameInput, { target: { value: "FGO 国服" } });

    await waitFor(() => expect(apiMock.saveGame).toHaveBeenCalledTimes(1), {
      timeout: 1500,
    });
    expect(configStore.getSnapshot().gameIconRevision).toBe(beforeIconRev);
    expect(screen.getByLabelText("游戏名称 (name)")).toHaveValue("FGO 国服");
  });

  it("clicking full game header row toggles inline editor, clicking process header returns, and ToolSettingsModal removes 备注 field", async () => {
    const game = makeGame({ id: "g1", name: "FGO" });
    const tool = makeTool({ id: "t1", name: "MaaFgo", game_id: "g1" });
    const proc = makeProcess({ id: "p1", tool_id: "t1", name: "日常" });
    seedStores({ games: [game], tools: [tool], processes: [proc] });

    renderWithProviders(<ToolsWorkspaceView />);

    // Clicking the game header row opens and closes the inline editor
    const gameHeader = document.querySelector<HTMLElement>("[data-game-id='g1']")!;
    fireEvent.click(within(gameHeader).getByText("FGO"));
    expect(
      await screen.findByRole("region", { name: "编辑游戏条目" }),
    ).toBeInTheDocument();
    fireEvent.click(within(gameHeader).getByText("FGO"));
    await waitFor(() => {
      expect(
        screen.queryByRole("region", { name: "编辑游戏条目" }),
      ).not.toBeInTheDocument();
    });

    // Opening ToolSettingsModal confirms 备注 field is removed and update buttons live in header
    const card = document.querySelector<HTMLElement>("[data-tool-id='t1']")!;
    fireEvent.click(within(card).getByRole("button", { name: "工具设置" }));
    const dialog = await screen.findByRole("dialog", { name: /MaaFgo/ });
    expect(within(dialog).queryByLabelText("备注")).not.toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "检测更新" })).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "立即更新" })).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "关闭对话框" }));

    // Opening ProcessDetailView shows split 04 启停策略 + 05 窗口控制 and clicking header returns
    fireEvent.click(screen.getByText("日常"));
    const detail = await screen.findByTestId("process-detail-view");
    const nav = within(detail).getByRole("navigation", { name: "流程配置分区" });
    expect(within(nav).getAllByText("启停策略").length).toBeGreaterThanOrEqual(1);
    expect(within(nav).getAllByText("窗口控制").length).toBeGreaterThanOrEqual(1);

    fireEvent.click(within(detail).getByRole("heading", { name: "日常" }));
    await waitFor(() => {
      expect(screen.queryByTestId("process-detail-view")).not.toBeInTheDocument();
    });
  });

  it("CliArgsCombobox stays editable, keeps popover open on rapid flag clicks, and closes on preset select", () => {
    const onChangeSpy = vi.fn();
    const onToggleSpy = vi.fn();
    const onPresetSpy = vi.fn();

    function ControlledHarness() {
      const [val, setVal] = useState("-o");
      return (
        <CliArgsCombobox
          value={val}
          presets={[
            { label: "一条龙 + 关游戏", args: "-o -c" },
            { label: "仅运行一条龙", args: "-o" },
          ]}
          options={[
            { flag: "-o", label: "运行一条龙" },
            { flag: "-c", label: "完成后关闭游戏" },
            { flag: "-s", label: "完成后关机" },
          ]}
          isDiagnosticOption={() => false}
          resolveAliases={(opt) => (opt.flag ? [opt.flag] : [])}
          hasOption={(raw, aliases) =>
            aliases.some((a) => raw.split(/\s+/).includes(a))
          }
          resolveDisplay={(opt) => opt.flag ?? ""}
          formatTooltip={(_opt, display) => display}
          computePresetPreview={(_raw, presetArgs) => ({
            next: presetArgs,
            preserved: [],
          })}
          onChange={(next) => {
            onChangeSpy(next);
            setVal(next);
          }}
          onToggleOption={(opt) => {
            onToggleSpy(opt.flag);
            const flag = opt.flag ?? "";
            setVal((prev) =>
              prev.split(/\s+/).includes(flag)
                ? prev
                    .split(/\s+/)
                    .filter((t) => t && t !== flag)
                    .join(" ")
                : `${prev} ${flag}`.trim(),
            );
          }}
          onSelectPreset={(preset) => {
            onPresetSpy(preset.args);
            setVal(preset.args ?? "");
          }}
        />
      );
    }

    renderWithProviders(<ControlledHarness />);
    const input = screen.getByRole("combobox");
    fireEvent.change(input, { target: { value: "-o -i 1" } });
    expect(onChangeSpy).toHaveBeenCalledWith("-o -i 1");

    // Open canonical OpticalSelect editable dropdown via chevron button
    fireEvent.click(screen.getByRole("button", { name: "展开菜单" }));
    const listbox = screen.getByRole("listbox", { name: "命令行参数" });
    expect(listbox.dataset.open).toBe("true");
    const switchHeading = screen.getByText("快捷参数开关");
    const presetHeading = screen.getByText("快捷预设");
    // 快捷参数开关 must appear above 快捷预设
    expect(
      switchHeading.compareDocumentPosition(presetHeading) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    // Multi-click flag toggles keep dropdown open and update input live
    fireEvent.click(screen.getByRole("button", { name: /-c\s*完成后关闭游戏/ }));
    expect(listbox.dataset.open).toBe("true");
    expect(input).toHaveValue("-o -i 1 -c");
    fireEvent.click(screen.getByRole("button", { name: /-s\s*完成后关机/ }));
    expect(onToggleSpy).toHaveBeenCalledTimes(2);
    expect(listbox.dataset.open).toBe("true");
    expect(input).toHaveValue("-o -i 1 -c -s");

    // Selecting a single-column preset option applies and closes canonical OpticalSelect dropdown
    const presetOption = screen.getByRole("option", { name: /-o -c.*一条龙 \+ 关游戏/ });
    fireEvent.click(presetOption);
    expect(onPresetSpy).toHaveBeenCalledWith("-o -c");
    expect(input).toHaveValue("-o -c");
    expect(listbox.dataset.open).toBe("false");
  });

  it("isNewerVersion and formatVersionDisplay handle git-describe versions accurately", () => {
    expect(isNewerVersion("v2.6.2-25-g0c8be82a", "v2.6.2")).toBe(false);
    expect(isNewerVersion("v2.6.2-25-g0c8be82a", "v2.6.1")).toBe(false);
    expect(isNewerVersion("v2.6.2-25-g0c8be82a", "v2.6.3")).toBe(true);
    expect(isNewerVersion("v2.6.2", "v2.7.0")).toBe(true);
    expect(isNewerVersion("git@0c8be82a", "git@0c8be82a9999")).toBe(false);
    expect(isNewerVersion("git@0c8be82a", "git@12345678")).toBe(true);
    expect(formatVersionDisplay("v2.6.2-25-g0c8be82a")).toBe("v2.6.2 (+25)");
    expect(formatVersionDisplay("2.6.2")).toBe("v2.6.2");
  });

  it("ToolDiscoveryModal can scan and imports local discovery", async () => {
    seedStores({ tools: [], processes: [] });
    mockDiscoverySummary = makeDiscoverySummary({ unmanaged_count: 0 });
    apiMock.scanLocalDiscovery.mockResolvedValue({
      success: true,
      tools_dir: "tools",
      total_count: 1,
      managed_count: 0,
      unmanaged_count: 1,
      items: [makeCandidate()],
    });
    apiMock.importLocalDiscovery.mockResolvedValue({
      success: true,
      imported: [makeTool({ id: "t_imp", name: "FGO 日常", root_dir: "tools/MaaFgo" })],
      imported_count: 1,
      errors: [],
      summary: makeDiscoverySummary(),
    });
    renderWithProviders(<ToolsWorkspaceView />);
    fireEvent.click(screen.getByRole("button", { name: "扫描 tools/" }));
    expect(await screen.findByText("MaaFgo")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /批量导入/ }));
    await waitFor(() =>
      expect(apiMock.importLocalDiscovery).toHaveBeenCalledTimes(1),
    );
  });

  it("ToolGroupCard enables GUI and WebUI shortcuts with 0 processes when tool paths are configured", async () => {
    const onOpenWebui = vi.fn();
    seedStores({
      tools: [
        makeTool({
          id: "t_gui_zero",
          name: "BBChannel",
          cli_exec_path: "",
          gui_exec_path: "BBchannel.exe",
          web_ui_url: "http://127.0.0.1:12701",
        }),
        makeTool({
          id: "t_no_exec",
          name: "EmptyTool",
          cli_exec_path: "",
          gui_exec_path: "",
          web_ui_url: "",
        }),
      ],
      processes: [],
    });

    renderWithProviders(<ToolsWorkspaceView onOpenWebui={onOpenWebui} />);

    const guiButtons = screen.getAllByRole("button", { name: "原版 GUI" });
    expect(guiButtons).toHaveLength(2);
    expect(guiButtons[0]).not.toBeDisabled();
    expect(guiButtons[1]).toBeDisabled();

    fireEvent.click(guiButtons[0]);
    await waitFor(() =>
      expect(apiMock.launchToolGui).toHaveBeenCalledWith("t_gui_zero"),
    );

    const webuiButtons = screen.getAllByRole("button", { name: "打开 WebUI" });
    expect(webuiButtons).toHaveLength(1);
    fireEvent.click(webuiButtons[0]);
    expect(onOpenWebui).toHaveBeenCalledWith("t_gui_zero");
  });
});
