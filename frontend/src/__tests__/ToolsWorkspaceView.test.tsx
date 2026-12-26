import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AdapterSummaryItem,
  AppStatePayload,
  GameEntry,
  GlobalPresetSettings,
  LocalDiscoveryCandidate,
  LocalDiscoverySummary,
  ManagedToolSavePayload,
  ProbePcLaunchResponse,
  RunningToolSnapshot,
  ToolConfig,
  ToolConfigSchemaData,
  ToolConfigSchemaResponse,
} from "../api/types.js";
import { ConfirmProvider, ToastProvider } from "../components/overlay/index.js";
import { ToolsWorkspaceView } from "../components/tools/ToolsWorkspaceView.js";
import {
  cloneSiblingTool,
  createDefaultWatchdog,
  createDefaultWindowControl,
  createEmptyGame,
  createEmptyTool,
  formatWatchdogSummary,
  normalizeDirPath,
  normalizeProcessNames,
} from "../components/tools/toolsConstants.js";
import { OpticalProvider, type OpticalConfig } from "../optical/react/index.js";
import {
  applyAppStateConfig,
  applyRuntimeSnapshot,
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
    deleteManagedTool: vi.fn(),
    runTool: vi.fn(),
    stopToolTask: vi.fn(),
    stopToolWebService: vi.fn(),
    launchToolGui: vi.fn(),
    takeoverToolWeb: vi.fn(),
    inspectToolCli: vi.fn(),
    getToolConfigSchema: vi.fn(),
    saveToolPresetSequence: vi.fn(),
    saveToolBlackboxProfile: vi.fn(),
    deleteToolBlackboxProfile: vi.fn(),
    getToolConfigFile: vi.fn(),
    getToolConfigSnapshots: vi.fn(),
    restoreToolConfigSnapshot: vi.fn(),
    checkToolUpdate: vi.fn(),
    executeToolUpdate: vi.fn(),
    getToolUpdateProgress: vi.fn(),
    fetchManagedTools: vi.fn(),
    saveManagedTool: vi.fn(),
    checkManagedToolUpdate: vi.fn(),
    executeManagedToolUpdate: vi.fn(),
    scanLocalDiscovery: vi.fn(),
    importLocalDiscovery: vi.fn(),
    inspectDiscoveryCandidate: vi.fn(),
    openLocalToolsDir: vi.fn(),
    getAdapters: vi.fn(),
    getAdapterDetail: vi.fn(),
    inspectToolDir: vi.fn(),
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
    deleteManagedTool: apiMock.deleteManagedTool,
    runTool: apiMock.runTool,
    stopToolTask: apiMock.stopToolTask,
    stopToolWebService: apiMock.stopToolWebService,
    launchToolGui: apiMock.launchToolGui,
    takeoverToolWeb: apiMock.takeoverToolWeb,
    inspectToolCli: apiMock.inspectToolCli,
    getToolConfigSchema: apiMock.getToolConfigSchema,
    saveToolPresetSequence: apiMock.saveToolPresetSequence,
    saveToolBlackboxProfile: apiMock.saveToolBlackboxProfile,
    deleteToolBlackboxProfile: apiMock.deleteToolBlackboxProfile,
    getToolConfigFile: apiMock.getToolConfigFile,
    getToolConfigSnapshots: apiMock.getToolConfigSnapshots,
    restoreToolConfigSnapshot: apiMock.restoreToolConfigSnapshot,
    checkToolUpdate: apiMock.checkToolUpdate,
    executeToolUpdate: apiMock.executeToolUpdate,
    getToolUpdateProgress: apiMock.getToolUpdateProgress,
    fetchManagedTools: apiMock.fetchManagedTools,
    saveManagedTool: apiMock.saveManagedTool,
    checkManagedToolUpdate: apiMock.checkManagedToolUpdate,
    executeManagedToolUpdate: apiMock.executeManagedToolUpdate,
    scanLocalDiscovery: apiMock.scanLocalDiscovery,
    importLocalDiscovery: apiMock.importLocalDiscovery,
    inspectDiscoveryCandidate: apiMock.inspectDiscoveryCandidate,
    openLocalToolsDir: apiMock.openLocalToolsDir,
    openLocalToolsFolder: apiMock.openLocalToolsFolder,
    getAdapters: apiMock.getAdapters,
    getAdapterDetail: apiMock.getAdapterDetail,
    inspectToolDir: apiMock.inspectToolDir,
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

function makeTool(overrides: Partial<ToolConfig> = {}): ToolConfig {
  return {
    ...createEmptyTool(overrides.game_id ?? "g1", "测试游戏"),
    id: "t1",
    name: "日常脚本",
    ...overrides,
  };
}

interface StateOptions {
  games?: GameEntry[];
  tools?: ToolConfig[];
  runningTools?: Record<string, RunningToolSnapshot>;
  settings?: GlobalPresetSettings;
}

function makeState(options: StateOptions = {}): AppStatePayload {
  const games = options.games ?? [makeGame()];
  const tools = options.tools ?? [];
  return {
    config: {
      games,
      tools: tools as unknown as NonNullable<AppStatePayload["config"]["tools"]>,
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

function getToastRegion(): HTMLElement {
  return screen.getByRole("region", { name: "系统通知" });
}

function getActiveGameCard(): HTMLElement {
  const card = document.querySelector<HTMLElement>("[data-game-id]");
  if (!card) throw new Error("active game card not rendered");
  return card;
}

function getProcessRow(group: HTMLElement, name: string): HTMLElement {
  const matches = within(group).getAllByText(name);
  for (const node of matches) {
    const row = node.closest('[role="button"]');
    if (
      row instanceof HTMLElement &&
      !row.hasAttribute("aria-expanded") &&
      row.querySelector("button")
    ) {
      return row;
    }
  }
  throw new Error(`process row not found for ${name}`);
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
  apiMock.apiFetch.mockImplementation(async (path: unknown) => {
    const url = String(path);
    if (url.startsWith("/api/tools/managed")) {
      return { success: true, tools: [] };
    }
    return { success: true };
  });

  apiMock.getLocalDiscoverySummary.mockImplementation(
    async () => mockDiscoverySummary,
  );
  apiMock.fetchManagedTools.mockResolvedValue({ tools: [] });
  apiMock.saveManagedTool.mockResolvedValue({ synced_tool_ids: [], root_dir: "" });
  apiMock.deleteManagedTool.mockResolvedValue({
    success: true,
    deleted_tool_ids: ["t1", "t2"],
    deleted_count: 2,
    message: "已删除工具组",
  });
  apiMock.deleteTool.mockResolvedValue({
    success: true,
    message: "已删除流程",
  });
  apiMock.checkManagedToolUpdate.mockResolvedValue({ has_update: false });
  apiMock.executeManagedToolUpdate.mockResolvedValue({ started: true });
  apiMock.getToolConfigSnapshots.mockResolvedValue({
    success: true,
    snapshots: [],
  });
  apiMock.getToolConfigFile.mockResolvedValue({
    success: true,
    key: "",
    label: "",
    path: "",
    format: "text",
    raw_text: "",
  });
  apiMock.getAdapters.mockResolvedValue({
    success: true,
    adapters: [makeAdapter()],
  });
  apiMock.getAdapterDetail.mockResolvedValue({
    success: true,
    adapter: {
      adapter_id: "generic",
      name: "通用适配器",
      is_builtin: true,
      _raw_yaml: "",
    },
  });
  apiMock.getGameIconUrl.mockReturnValue("/api/games/icon");
  apiMock.getToolIconUrl.mockImplementation((toolId: unknown) =>
    `/api/tools/${encodeURIComponent(String(toolId))}/icon`,
  );
  apiMock.getWindowMonitors.mockResolvedValue({ monitors: [] });
  apiMock.openLocalToolsFolder.mockResolvedValue({ success: true });
  apiMock.saveGame.mockImplementation(async (game: unknown) => ({
    success: true,
    game,
  }));
  apiMock.saveTool.mockImplementation(async (tool: unknown) => ({
    success: true,
    tool,
  }));
  apiMock.launchGame.mockResolvedValue({
    success: true,
    message: "游戏已启动",
  });
  apiMock.launchToolGui.mockResolvedValue({
    success: true,
    message: "已启动脚本客户端",
  });
  apiMock.runTool.mockResolvedValue({
    success: true,
    message: "已启动脚本",
  });
  apiMock.stopToolTask.mockResolvedValue({
    success: true,
    message: "已停止流程",
  });
  apiMock.stopToolWebService.mockResolvedValue({
    success: true,
    message: "已停止 Web 服务",
  });
  apiMock.saveToolPresetSequence.mockResolvedValue({ success: true });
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
  it("cloneSiblingTool preserves root_dir, generates unique flow names/ids, and resets runtime state", () => {
    const source = makeTool({
      id: "tool_source",
      name: "日常脚本",
      root_dir: "tools/MyScript",
      cli_args: "--daily",
      last_run_time: "2026-12-23 08:00:00",
      last_status: "success",
      watchdog: {
        ...createDefaultWatchdog(),
        success_exit_codes: [0, 2],
        log_complete_keywords: ["完成"],
        log_blocked_keywords: ["卡住"],
      },
      task_overrides: [
        { id: "task-a", name: "task-a", label: "签到", enabled: true },
      ],
      cli_presets: [{ label: "快速", args: "--fast" }],
      supported_modes: ["cli"],
    });

    const first = cloneSiblingTool(source, ["日常脚本"]);
    expect(first.id).not.toBe(source.id);
    expect(first.id.length).toBeGreaterThan(0);
    expect(first.name).toBe("日常脚本 流程 2");
    expect(first.root_dir).toBe("tools/MyScript");
    expect(first.cli_args).toBe("--daily");
    expect(first.last_run_time).toBeNull();
    expect(first.last_status).toBe("idle");
    expect(first.task_overrides).toEqual(source.task_overrides);
    expect(first.task_overrides).not.toBe(source.task_overrides);
    expect(first.cli_presets).toEqual(source.cli_presets);
    expect(first.cli_presets).not.toBe(source.cli_presets);
    expect(first.supported_modes).toEqual(["cli"]);
    expect(first.watchdog).not.toBe(source.watchdog);
    expect(first.watchdog?.success_exit_codes).toEqual([0, 2]);
    expect(first.watchdog?.success_exit_codes).not.toBe(
      source.watchdog?.success_exit_codes,
    );

    const second = cloneSiblingTool(source, ["日常脚本", "日常脚本 流程 2"]);
    expect(second.name).toBe("日常脚本 流程 3");
    expect(second.id).not.toBe(first.id);
    expect(second.root_dir).toBe("tools/MyScript");
    expect(second.last_run_time).toBeNull();
    expect(second.last_status).toBe("idle");
  });

  it("normalizeProcessNames splits comma/newline/semicolon, trims, strips quotes, and deduplicates", () => {
    expect(
      normalizeProcessNames(
        ' Game.exe , game.EXE\nLauncher.exe；Sub; "Quoted.exe"\n',
      ),
    ).toEqual(["Game.exe", "Launcher.exe", "Sub", "Quoted.exe"]);
    expect(normalizeProcessNames([" Alpha ", "alpha", "", "Beta"])).toEqual([
      "Alpha",
      "Beta",
    ]);
    expect(normalizeProcessNames("")).toEqual([]);
  });

  it("formatWatchdogSummary formats disabled, enabled, and resident watchdog states", () => {
    expect(formatWatchdogSummary()).toBe("未启用看门狗");
    expect(
      formatWatchdogSummary({ enabled: false, max_duration_minutes: 90 }),
    ).toBe("未启用看门狗");
    expect(formatWatchdogSummary(createDefaultWatchdog())).toBe(
      "超时 45m / 静默 10m / 重试 1 次 / 终止并继续下一个任务",
    );
    expect(
      formatWatchdogSummary({
        enabled: true,
        resident_mode: true,
        max_duration_minutes: 120,
        log_idle_minutes: 5,
        max_retries: 3,
        on_stuck_policy: "abort_queue",
      }),
    ).toBe("超时 120m / 静默 5m / 重试 3 次 / 终止并中止整个队列");
  });

  it("normalizeDirPath normalizes Windows/POSIX slashes, trailing slashes, and drive roots", () => {
    expect(normalizeDirPath()).toBe("");
    expect(normalizeDirPath("   ")).toBe("");
    expect(normalizeDirPath(" C:/Tools//MyScript/ ")).toBe(
      "C:\\Tools\\MyScript",
    );
    expect(normalizeDirPath("C:\\Tools\\MyScript\\")).toBe(
      "C:\\Tools\\MyScript",
    );
    expect(normalizeDirPath("C:/")).toBe("C:\\");
    expect(normalizeDirPath("D:")).toBe("D:\\");
    expect(normalizeDirPath("\\\\Server\\Share\\Folder\\")).toBe(
      "\\\\Server\\Share\\Folder",
    );
    expect(normalizeDirPath("/opt/tools/script/")).toBe(
      "\\opt\\tools\\script",
    );
  });
});

describe("ToolsWorkspaceView · Game tier & slim game card", () => {
  it("renders game tabs with process counts, keeps the active game card slim, and persists the active tab to gab_active_game_id", async () => {
    seedStores({
      games: [
        makeGame({ id: "g1", name: "测试游戏" }),
        makeGame({ id: "g2", name: "休闲游戏" }),
      ],
      tools: [
        makeTool({ id: "t1", name: "每日任务", game_id: "g1" }),
        makeTool({ id: "t2", name: "素材收集", game_id: "g1" }),
        makeTool({ id: "t3", name: "休闲签到", game_id: "g2" }),
      ],
    });

    renderWithProviders(<ToolsWorkspaceView />);

    const tablist = screen.getByRole("tablist", { name: "游戏分组" });
    expect(tablist).toHaveAttribute("data-variant", "browser");
    expect(tablist.closest(".gab-browser-tabs-bar")).not.toBeNull();
    const tabOne = within(tablist).getByRole("tab", { name: /测试游戏/ });
    const tabTwo = within(tablist).getByRole("tab", { name: /休闲游戏/ });
    expect(tabOne).toHaveTextContent("2");
    expect(tabTwo).toHaveTextContent("1");

    await waitFor(() =>
      expect(tabOne).toHaveAttribute("aria-selected", "true"),
    );
    await waitFor(() =>
      expect(window.localStorage.getItem("gab_active_game_id")).toBe("g1"),
    );

    const gameCard = getActiveGameCard();
    expect(
      within(gameCard).getByRole("heading", { name: "测试游戏" }),
    ).toBeInTheDocument();
    expect(
      within(gameCard).getByRole("button", { name: "启动游戏" }),
    ).toBeInTheDocument();
    expect(
      within(gameCard).getByRole("button", { name: "编辑游戏" }),
    ).toBeInTheDocument();
    expect(within(gameCard).queryByText("起停规则")).not.toBeInTheDocument();
    expect(within(gameCard).queryByText("窗口控制")).not.toBeInTheDocument();
    expect(
      within(gameCard).queryByRole("button", { name: /窗口控制|默认窗口|启停策略/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "+ 新建脚本卡" }),
    ).not.toBeInTheDocument();

    expect(
      await screen.findByRole("article", { name: "工具 每日任务 · 测试游戏" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("article", { name: "工具 素材收集 · 测试游戏" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("article", { name: /休闲签到/ }),
    ).not.toBeInTheDocument();

    fireEvent.click(tabTwo);

    await waitFor(() =>
      expect(tabTwo).toHaveAttribute("aria-selected", "true"),
    );
    await waitFor(() =>
      expect(window.localStorage.getItem("gab_active_game_id")).toBe("g2"),
    );
    expect(tabOne).toHaveAttribute("aria-selected", "false");
    expect(
      await screen.findByRole("article", { name: "工具 休闲签到 · 休闲游戏" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("article", { name: /每日任务/ }),
    ).not.toBeInTheDocument();
  });

  it("shows the local discovery strip and batch imports scanned candidates via ToolDiscoveryModal", async () => {
    mockDiscoverySummary = makeDiscoverySummary({
      total_count: 2,
      unmanaged_count: 2,
      unmanaged_folders: ["MaaFgo", "Other"],
    });
    seedStores({
      games: [makeGame({ id: "g1", name: "测试游戏" })],
      tools: [],
    });
    apiMock.scanLocalDiscovery.mockResolvedValue({
      success: true,
      tools_dir: "tools",
      total_count: 1,
      managed_count: 0,
      unmanaged_count: 1,
      items: [makeCandidate()],
    });
    const importedTool = makeTool({
      id: "tool_imported",
      name: "FGO 日常",
      game_id: "g1",
      root_dir: "tools/MaaFgo",
    });
    apiMock.importLocalDiscovery.mockResolvedValue({
      success: true,
      imported: [importedTool],
      imported_count: 1,
      errors: [],
      summary: makeDiscoverySummary({
        total_count: 1,
        managed_count: 1,
        unmanaged_count: 0,
      }),
    });

    renderWithProviders(<ToolsWorkspaceView />);

    const strip = await screen.findByRole("status");
    expect(
      within(strip).getByText(/在 tools\/ 目录发现 2 个未纳管工具/),
    ).toBeInTheDocument();
    expect(within(strip).getByText("tools")).toBeInTheDocument();
    fireEvent.click(
      within(strip).getByRole("button", { name: "立即批量导入" }),
    );

    const dialog = await screen.findByRole("dialog", {
      name: "发现本地 tools/ 目录脚本",
    });
    await waitFor(() =>
      expect(apiMock.scanLocalDiscovery).toHaveBeenCalledTimes(1),
    );
    expect(await within(dialog).findByText("MaaFgo")).toBeInTheDocument();
    expect(within(dialog).getByDisplayValue("FGO 日常")).toBeInTheDocument();

    const importButton = within(dialog).getByRole("button", {
      name: "批量导入 (1)",
    });
    await waitFor(() => expect(importButton).not.toBeDisabled());
    fireEvent.click(importButton);

    await waitFor(() =>
      expect(apiMock.importLocalDiscovery).toHaveBeenCalledTimes(1),
    );
    expect(apiMock.importLocalDiscovery).toHaveBeenCalledWith([
      {
        folder_name: "MaaFgo",
        name: "FGO 日常",
        game_id: "g1",
        adapter_id: "generic",
      },
    ]);
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "发现本地 tools/ 目录脚本" }),
      ).not.toBeInTheDocument(),
    );
    await waitFor(() => {
      expect(getToastRegion()).toHaveTextContent("已成功导入 1 个本地脚本");
    });
  });

  it("launches the active game from the slim game header", async () => {
    seedStores({
      games: [makeGame({ id: "g1", name: "测试游戏" })],
      tools: [],
    });
    apiMock.launchGame.mockResolvedValue({
      success: true,
      message: "游戏已启动",
    });

    renderWithProviders(<ToolsWorkspaceView />);
    const gameCard = getActiveGameCard();
    const launchButton = await within(gameCard).findByRole("button", {
      name: "启动游戏",
    });
    fireEvent.click(launchButton);

    await waitFor(() =>
      expect(apiMock.launchGame).toHaveBeenCalledWith("g1"),
    );
    await waitFor(() => {
      expect(getToastRegion()).toHaveTextContent("已启动游戏");
      expect(getToastRegion()).toHaveTextContent("游戏已启动");
    });
  });

  it("opens inline expand-down game editor covering lower tools library, edits name and fallback process_policy via GabCollapsible, preserves window_control/custom config, and collapses cleanly", async () => {
    const windowControl = {
      ...createDefaultWindowControl(),
      apply_scope: "always" as const,
      window_mode: "borderless" as const,
      target_width: 1600,
      target_height: 900,
      win32_enforce: true,
    };
    const game = makeGame({
      id: "g-pc",
      name: "旧游戏名",
      platform: "pc",
      game_exec_path: "D:\\Games\\Game.exe",
      process_policy: "standard",
      policy_custom_config: { keep_emulator: true },
      window_control: windowControl,
    });
    seedStores({ games: [game], tools: [] });
    apiMock.saveGame.mockResolvedValue({
      success: true,
      game: { ...game, name: "新游戏名", process_policy: "pipeline" },
    });

    renderWithProviders(<ToolsWorkspaceView />);
    fireEvent.click(await screen.findByRole("button", { name: "编辑游戏" }));

    expect(
      screen.queryByRole("dialog", { name: "编辑游戏条目" }),
    ).not.toBeInTheDocument();
    const editor = await screen.findByRole("region", {
      name: "编辑游戏条目",
    });
    expect(
      document.querySelector('[data-tools-library="true"]'),
    ).toHaveAttribute("aria-hidden", "true");

    fireEvent.change(within(editor).getByLabelText(/游戏名称 \(name\)/), {
      target: { value: "新游戏名" },
    });

    expect(
      within(editor).getByRole("heading", { name: "默认启停策略" }),
    ).toBeInTheDocument();
    expect(
      within(editor).getByRole("heading", { name: "默认窗口控制" }),
    ).toBeInTheDocument();

    fireEvent.click(
      within(editor).getByRole("combobox", { name: "启停策略" }),
    );
    fireEvent.click(
      await screen.findByRole("option", { name: "流水线连刷" }),
    );
    expect(within(editor).getByLabelText(/游戏名称 \(name\)/)).toHaveValue(
      "新游戏名",
    );

    expect(
      within(editor).queryByRole("button", { name: "保存修改" }),
    ).not.toBeInTheDocument();
    await waitFor(
      () => expect(apiMock.saveGame).toHaveBeenCalled(),
      { timeout: 2000 },
    );
    await waitFor(() => {
      const calls = apiMock.saveGame.mock.calls;
      const latest = calls[calls.length - 1]?.[0] as GameEntry;
      expect(latest).toMatchObject({
        id: "g-pc",
        name: "新游戏名",
        platform: "pc",
        game_exec_path: "D:\\Games\\Game.exe",
        process_policy: "pipeline",
        policy_custom_config: expect.objectContaining({
          pre_start_emulator: true,
          post_on_success: "close_game_only",
          post_on_failure: "kill_all",
        }),
        window_control: windowControl,
      });
      expect(latest.window_control).toEqual(windowControl);
    });
    expect(
      screen.getByRole("region", { name: "编辑游戏条目" }),
    ).toBeInTheDocument();

    fireEvent.click(within(editor).getByRole("button", { name: "收起编辑" }));
    await waitFor(() => {
      expect(
        screen.queryByRole("region", { name: "编辑游戏条目" }),
      ).not.toBeInTheDocument();
    });
    expect(
      document.querySelector('[data-tools-library="true"]'),
    ).not.toHaveAttribute("aria-hidden", "true");
  });

  it("expands fallback window control in inline game editor, probes PC launch args, and saves updated window_control while preserving other fields", async () => {
    const pcPath = "D:\\Games\\MyGame\\Game.exe";
    const windowControl = {
      ...createDefaultWindowControl(),
      apply_scope: "automation_only" as const,
      win32_enforce: true,
    };
    const pcGame = makeGame({
      id: "g-pc",
      name: "旧PC名",
      platform: "pc",
      game_exec_path: pcPath,
      game_process_names: ["MyGame.exe"],
      process_policy: "standard",
      policy_custom_config: { keep_emulator: true },
      window_control: windowControl,
    });
    seedStores({ games: [pcGame], tools: [] });
    const probeResponse: ProbePcLaunchResponse = {
      success: true,
      fingerprint: {
        engine: "unity",
        engine_label: "Unity",
        target_exe: pcPath,
        working_dir: "D:\\Games\\MyGame",
        is_shortcut: false,
        shortcut_args: "",
        has_launcher_risk: false,
        warnings: [],
        evidence: ["exe"],
        suggestions: [],
      },
      live_processes: [],
    };
    apiMock.probePcLaunch.mockResolvedValue(probeResponse);

    renderWithProviders(<ToolsWorkspaceView />);
    fireEvent.click(await screen.findByRole("button", { name: "编辑游戏" }));

    const editor = await screen.findByRole("region", {
      name: "编辑游戏条目",
    });
    fireEvent.change(within(editor).getByLabelText(/游戏名称 \(name\)/), {
      target: { value: "新PC名" },
    });

    fireEvent.click(
      within(editor).getByRole("combobox", { name: "启停策略" }),
    );
    fireEvent.click(
      await screen.findByRole("option", { name: "流水线连刷" }),
    );

    fireEvent.click(
      await within(editor).findByRole("button", { name: "自查启动参数" }),
    );
    await waitFor(() =>
      expect(apiMock.probePcLaunch).toHaveBeenCalledWith({
        exec_path: pcPath,
        process_names: "MyGame.exe",
      }),
    );
    expect(
      await within(editor).findByText("引擎：Unity (unity)"),
    ).toBeInTheDocument();

    fireEvent.click(
      within(editor).getByRole("button", { name: "1920 × 1080 (FHD)" }),
    );

    // Editing an existing game auto-saves the unified draft with all changes.
    expect(
      within(editor).queryByRole("button", { name: "保存修改" }),
    ).not.toBeInTheDocument();
    await waitFor(
      () => {
        const calls = apiMock.saveGame.mock.calls;
        expect(calls.length).toBeGreaterThan(0);
        const latest = calls[calls.length - 1]?.[0] as GameEntry;
        expect(latest).toMatchObject({
          id: "g-pc",
          name: "新PC名",
          platform: "pc",
          game_exec_path: pcPath,
          game_process_names: ["MyGame.exe"],
          process_policy: "pipeline",
          policy_custom_config: expect.objectContaining({
            pre_start_emulator: true,
            post_on_success: "close_game_only",
          }),
        });
        expect(latest.window_control).toMatchObject({
          apply_scope: "automation_only",
          window_mode: "borderless",
          target_width: 1920,
          target_height: 1080,
          win32_enforce: true,
        });
      },
      { timeout: 2000 },
    );
  });
});

describe("ToolsWorkspaceView · Tool layer (ToolGroupCard + ToolSettingsModal + P0 Delete/Stop)", () => {
  it("groups sibling processes sharing the same root_dir, shows process rows when expanded, and enforces same-root sibling mutex on the run button", async () => {
    const runningTool = makeTool({
      id: "t-run",
      name: "主流程",
      game_id: "g1",
      root_dir: "C:/Tools/MyScript/",
    });
    const siblingTool = makeTool({
      id: "t-wait",
      name: "子流程",
      game_id: "g1",
      root_dir: "C:\\Tools\\MyScript",
    });
    seedStores({
      games: [makeGame({ id: "g1", name: "测试游戏" })],
      tools: [runningTool, siblingTool],
      runningTools: {
        "t-run": { tool_id: "t-run", tool_name: "主流程" },
      },
    });

    renderWithProviders(<ToolsWorkspaceView />);

    const group = await screen.findByRole("article", {
      name: "工具 MyScript · 测试游戏",
    });
    expect(screen.getAllByRole("article")).toHaveLength(1);
    expect(
      within(group).getByRole("heading", { name: "MyScript" }),
    ).toBeInTheDocument();
    expect(within(group).getByText("2 个流程")).toBeInTheDocument();
    expect(within(group).getByText("主流程")).toBeInTheDocument();
    expect(within(group).getByText("子流程")).toBeInTheDocument();

    const runningRow = getProcessRow(group, "主流程");
    expect(
      within(runningRow).getByRole("button", { name: "停止" }),
    ).toBeInTheDocument();
    expect(
      within(runningRow).queryByRole("button", { name: "运行" }),
    ).not.toBeInTheDocument();

    const siblingRow = getProcessRow(group, "子流程");
    const mutexBadge = within(siblingRow).getByText(
      "同目录互斥: 主流程 运行中",
    );
    expect(mutexBadge).toHaveClass("gab-badge-tone-warning");
    const siblingRunButton = within(siblingRow).getByRole("button", {
      name: "运行",
    });
    expect(siblingRunButton).toBeDisabled();
    expect(siblingRunButton).toHaveAttribute(
      "title",
      "同目录流程「主流程」运行中，暂不可并发",
    );
    fireEvent.click(siblingRunButton);
    expect(apiMock.runTool).not.toHaveBeenCalled();
  });

  it("deletes a Tool Group via useConfirm() -> deleteManagedTool and unmounts the dialog layer", async () => {
    const mainTool = makeTool({
      id: "t1",
      name: "主流程",
      game_id: "g1",
      root_dir: "tools/MyScript",
    });
    const siblingTool = makeTool({
      id: "t2",
      name: "子流程",
      game_id: "g1",
      root_dir: "tools/MyScript",
    });
    seedStores({
      games: [makeGame({ id: "g1", name: "测试游戏" })],
      tools: [mainTool, siblingTool],
    });

    renderWithProviders(<ToolsWorkspaceView />);
    const group = await screen.findByRole("article", {
      name: "工具 MyScript · 测试游戏",
    });

    fireEvent.click(
      within(group).getByRole("button", { name: "删除工具组 MyScript" }),
    );

    const dialog = await screen.findByRole("alertdialog", {
      name: "删除整个工具组？",
    });
    expect(
      within(dialog).getByText(/确定删除工具「MyScript」及其全部 2 个流程配置吗/),
    ).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "删除工具组" }));

    await waitFor(() => {
      expect(apiMock.deleteManagedTool).toHaveBeenCalledWith("t1");
    });
    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
      expect(document.querySelector(".optical-dialog-layer")).toBeNull();
    });
  });

  it("deletes a Process respecting settings.confirm_before_delete (true confirms, false deletes directly)", async () => {
    const procA = makeTool({
      id: "t1",
      name: "主流程",
      game_id: "g1",
      root_dir: "tools/MyScript",
    });
    const procB = makeTool({
      id: "t2",
      name: "子流程",
      game_id: "g1",
      root_dir: "tools/MyScript",
    });

    // 1. confirm_before_delete = true -> opens alertdialog before calling deleteTool
    seedStores({
      games: [makeGame({ id: "g1", name: "测试游戏" })],
      tools: [procA, procB],
      settings: { confirm_before_delete: true },
    });
    const { unmount } = renderWithProviders(<ToolsWorkspaceView />);
    let group = await screen.findByRole("article", {
      name: "工具 MyScript · 测试游戏",
    });
    fireEvent.click(within(group).getByRole("button", { name: "删除流程 子流程" }));
    const dialog = await screen.findByRole("alertdialog", { name: "删除流程？" });
    expect(apiMock.deleteTool).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "删除流程" }));
    await waitFor(() => {
      expect(apiMock.deleteTool).toHaveBeenCalledWith("t2");
    });
    await waitFor(() => {
      expect(document.querySelector(".optical-dialog-layer")).toBeNull();
    });
    unmount();

    // 2. confirm_before_delete = false -> skips ConfirmProvider and deletes immediately
    apiMock.deleteTool.mockClear();
    seedStores({
      games: [makeGame({ id: "g1", name: "测试游戏" })],
      tools: [procA, procB],
      settings: { confirm_before_delete: false },
    });
    renderWithProviders(<ToolsWorkspaceView />);
    group = await screen.findByRole("article", {
      name: "工具 MyScript · 测试游戏",
    });
    fireEvent.click(within(group).getByRole("button", { name: "删除流程 主流程" }));
    await waitFor(() => {
      expect(apiMock.deleteTool).toHaveBeenCalledWith("t1");
    });
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("stops a running WebUI service directly from ToolGroupCard via stopToolWebService", async () => {
    const webTool = makeTool({
      id: "t-web",
      name: "Web 流程",
      game_id: "g1",
      root_dir: "tools/WebBot",
      web_ui_url: "http://127.0.0.1:8080",
    });
    seedStores({
      games: [makeGame({ id: "g1", name: "测试游戏" })],
      tools: [webTool],
      runningTools: {
        "t-web": {
          tool_id: "t-web",
          tool_name: "Web 流程",
          run_kind: "service",
          web_port: 8080,
        },
      },
    });

    renderWithProviders(<ToolsWorkspaceView />);
    const group = await screen.findByRole("article", {
      name: "工具 Web 流程 · 测试游戏",
    });
    const stopSvcBtn = within(group).getByRole("button", { name: "停止服务" });
    expect(stopSvcBtn).toHaveAttribute("title", "停止 WebUI 服务进程");
    fireEvent.click(stopSvcBtn);

    await waitFor(() => {
      expect(apiMock.stopToolWebService).toHaveBeenCalledWith("t-web");
    });
    await waitFor(() => {
      expect(getToastRegion()).toHaveTextContent("已停止 Web 服务");
    });
  });

  it("opens ToolSettingsModal from 工具设置 and saves shared tool metadata via saveManagedTool", async () => {
    const mainTool = makeTool({
      id: "t1",
      name: "主流程",
      game_id: "g1",
      root_dir: "tools/MyScript",
      cli_exec_path: "tools/MyScript/run.exe",
      gui_exec_path: "",
      web_ui_url: "",
      require_admin: false,
    });
    const siblingTool = makeTool({
      id: "t2",
      name: "子流程",
      game_id: "g1",
      root_dir: "tools/MyScript",
    });
    seedStores({
      games: [makeGame({ id: "g1", name: "测试游戏" })],
      tools: [mainTool, siblingTool],
    });
    apiMock.saveManagedTool.mockResolvedValue({
      success: true,
      synced_tool_ids: ["t1", "t2"],
      root_dir: "tools/MyScript",
      tool_unit: null,
    });

    renderWithProviders(<ToolsWorkspaceView />);
    const group = await screen.findByRole("article", {
      name: "工具 MyScript · 测试游戏",
    });
    fireEvent.click(within(group).getByRole("button", { name: "工具设置" }));

    const dialog = await screen.findByRole("dialog", { name: "主流程" });
    expect(
      within(dialog).getByText("修改将自动保存并同步至同目录下的 2 个流程卡"),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByLabelText("脚本根目录 (root_dir)"),
    ).toHaveValue("tools/MyScript");

    fireEvent.change(
      within(dialog).getByLabelText("CLI 程序路径 (cli_exec_path)"),
      { target: { value: "tools/MyScript/new-run.exe" } },
    );
    fireEvent.change(within(dialog).getByLabelText("WebUI 地址 (web_ui_url)"), {
      target: { value: "http://127.0.0.1:8080" },
    });
    const adminSwitch = within(dialog).getByRole("switch", {
      name: /需要管理员权限/,
    });
    expect(adminSwitch).toHaveAttribute("aria-checked", "false");
    fireEvent.click(adminSwitch);
    expect(adminSwitch).toHaveAttribute("aria-checked", "true");
    fireEvent.change(within(dialog).getByLabelText("GitHub 仓库 (github_repo)"), {
      target: { value: "owner/repo" },
    });

    expect(
      within(dialog).queryByRole("button", { name: "保存工具设置" }),
    ).not.toBeInTheDocument();
    await waitFor(
      () => {
        const calls = apiMock.saveManagedTool.mock.calls;
        expect(calls.length).toBeGreaterThan(0);
        const payload = calls[calls.length - 1]?.[0] as ManagedToolSavePayload;
        expect(payload).toMatchObject({
          representative_tool_id: "t1",
          adapter_id: "generic",
          root_dir: "tools/MyScript",
          cli_exec_path: "tools/MyScript/new-run.exe",
          gui_exec_path: "",
          web_ui_url: "http://127.0.0.1:8080",
          require_admin: true,
        });
        expect(payload.update).toMatchObject({
          method: "github_release",
          github_repo: "owner/repo",
          branch: "main",
        });
      },
      { timeout: 2000 },
    );
    expect(
      screen.getByRole("dialog", { name: "主流程" }),
    ).toBeInTheDocument();
  });
});

describe("ToolsWorkspaceView · Process layer drill-down (ProcessDetailView)", () => {
  it("drills down from a process row, edits launch args, saves via saveTool, and returns to the script library", async () => {
    const tool = makeTool({
      id: "t1",
      name: "日常脚本",
      game_id: "g1",
      root_dir: "tools/MyScript",
      cli_args: "--old",
    });
    seedStores({
      games: [makeGame({ id: "g1", name: "测试游戏" })],
      tools: [tool],
    });

    renderWithProviders(<ToolsWorkspaceView />);
    const group = await screen.findByRole("article", {
      name: "工具 日常脚本 · 测试游戏",
    });
    fireEvent.click(getProcessRow(group, "日常脚本"));

    const detail = await screen.findByTestId("process-detail-view");
    expect(
      within(detail).getByRole("button", { name: /返回脚本库/ }),
    ).toBeInTheDocument();
    expect(
      within(detail).getByRole("heading", { name: "日常脚本" }),
    ).toBeInTheDocument();
    expect(
      within(detail).queryByText("测试游戏 / 流程 / 日常脚本"),
    ).not.toBeInTheDocument();
    expect(
      within(detail).queryByText("所属工具本体（只读）"),
    ).not.toBeInTheDocument();

    const cliInput = within(detail).getByLabelText("CLI 启动参数");
    fireEvent.change(cliInput, { target: { value: "--new --fast" } });
    expect(
      within(detail).queryByRole("button", { name: "保存配置" }),
    ).not.toBeInTheDocument();
    // 01 // 基础属性 removed; header provides inline rename button
    expect(within(detail).queryByText(/基础属性/)).not.toBeInTheDocument();
    expect(
      within(detail).getByRole("button", { name: "重命名流程" }),
    ).toBeInTheDocument();

    await waitFor(
      () => expect(apiMock.saveTool).toHaveBeenCalled(),
      { timeout: 2000 },
    );
    await waitFor(() => {
      const calls = apiMock.saveTool.mock.calls;
      const payload = calls[calls.length - 1]?.[0] as ToolConfig;
      expect(payload).toMatchObject({
        id: "t1",
        name: "日常脚本",
        cli_args: "--new --fast",
        root_dir: "tools/MyScript",
      });
    });

    fireEvent.click(
      within(detail).getByRole("button", { name: /返回脚本库/ }),
    );
    expect(
      await screen.findByRole("article", {
        name: "工具 日常脚本 · 测试游戏",
      }),
    ).toBeInTheDocument();
  });

  it("drills down via 配置, switches to 内部任务配置, reorders tasks with SortableList ArrowDown, and saves via saveToolPresetSequence", async () => {
    const tool = makeTool({
      id: "t1",
      name: "日常脚本",
      game_id: "g1",
      root_dir: "tools/MyScript",
      config_override_enabled: false,
    });
    seedStores({
      games: [makeGame({ id: "g1", name: "测试游戏" })],
      tools: [tool],
    });
    const schemaData: ToolConfigSchemaData = {
      adapter_id: "generic",
      adapter_name: "通用适配器",
      schema_supported: true,
      has_task_sequence: true,
      config_files: [],
      task_sequence: {
        supported: true,
        found: true,
        sequence_key: "daily",
        instance_id: "default",
        tasks: [
          {
            id: "task_a",
            name: "task_a",
            label: "每日签到",
            enabled: true,
            order: 0,
          },
          {
            id: "task_b",
            name: "task_b",
            label: "体力清理",
            enabled: true,
            order: 1,
          },
          {
            id: "task_c",
            name: "task_c",
            label: "收菜",
            enabled: false,
            order: 2,
          },
        ],
      },
    };
    const schemaResponse: ToolConfigSchemaResponse = {
      success: true,
      data: schemaData,
    };
    apiMock.getToolConfigSchema.mockResolvedValue(schemaResponse);
    apiMock.saveToolPresetSequence.mockResolvedValue({
      success: true,
      tool,
    });

    renderWithProviders(<ToolsWorkspaceView />);
    const group = await screen.findByRole("article", {
      name: "工具 日常脚本 · 测试游戏",
    });
    fireEvent.click(within(group).getByRole("button", { name: "配置" }));

    const detail = await screen.findByTestId("process-detail-view");
    expect(
      within(detail).getByRole("tablist", { name: "流程配置分区" }),
    ).toHaveAttribute("data-variant", "segmented");
    fireEvent.click(
      within(detail).getByRole("tab", { name: "内部任务配置" }),
    );
    await waitFor(() =>
      expect(
        within(detail).getByRole("tab", { name: "内部任务配置" }),
      ).toHaveAttribute("aria-selected", "true"),
    );
    await waitFor(() =>
      expect(apiMock.getToolConfigSchema).toHaveBeenCalled(),
    );
    expect(apiMock.getToolConfigSchema.mock.calls[0]).toEqual([
      "t1",
      { instance_id: "", sequence_key: "" },
    ]);
    // Switch override mode from 跟随磁盘 to 任务序列 (replaces redundant enable switch + nested sub-tabs)
    const modeTabs = within(detail).getByRole("tablist", {
      name: "配置覆写模式",
    });
    fireEvent.click(within(modeTabs).getByRole("tab", { name: "任务序列" }));
    expect(await within(detail).findByText("每日签到")).toBeInTheDocument();

    const list = await within(detail).findByRole("list", {
      name: "任务执行顺序",
    });
    await waitFor(() =>
      expect(within(list).getAllByRole("listitem")).toHaveLength(3),
    );
    const rowKeys = () =>
      within(list)
        .getAllByRole("listitem")
        .map((node) => node.getAttribute("data-sortable-key"));
    expect(rowKeys()).toEqual(["task_a", "task_b", "task_c"]);

    const handles = list.querySelectorAll<HTMLElement>(
      '[data-drag-handle="true"]',
    );
    expect(handles).toHaveLength(3);
    fireEvent.keyDown(handles[0]!, { key: "ArrowDown" });
    await waitFor(() =>
      expect(rowKeys()).toEqual(["task_b", "task_a", "task_c"]),
    );

    expect(
      within(detail).queryByRole("button", { name: "保存任务序列" }),
    ).not.toBeInTheDocument();
    await waitFor(
      () => expect(apiMock.saveToolPresetSequence).toHaveBeenCalled(),
      { timeout: 2000 },
    );
    const seqCalls = apiMock.saveToolPresetSequence.mock.calls;
    expect(seqCalls[seqCalls.length - 1]).toEqual([
      "t1",
      {
        config_override_enabled: true,
        instance_id: "default",
        sequence_key: "daily",
        tasks: [
          { id: "task_b", name: "task_b", label: "体力清理", enabled: true },
          { id: "task_a", name: "task_a", label: "每日签到", enabled: true },
          { id: "task_c", name: "task_c", label: "收菜", enabled: false },
        ],
      },
    ]);
  });

  it("switches to 启停与窗口策略 and enables/saves process_policy_override", async () => {
    const tool = makeTool({
      id: "t1",
      name: "日常脚本",
      game_id: "g1",
      root_dir: "tools/MyScript",
    });
    seedStores({
      games: [
        makeGame({
          id: "g1",
          name: "测试游戏",
          process_policy: "standard",
        }),
      ],
      tools: [tool],
    });

    renderWithProviders(<ToolsWorkspaceView />);
    const group = await screen.findByRole("article", {
      name: "工具 日常脚本 · 测试游戏",
    });
    fireEvent.click(within(group).getByRole("button", { name: "配置" }));

    const detail = await screen.findByTestId("process-detail-view");
    fireEvent.click(
      within(detail).getByRole("tab", { name: "启停与窗口策略" }),
    );
    await waitFor(() =>
      expect(
        within(detail).getByRole("tab", { name: "启停与窗口策略" }),
      ).toHaveAttribute("aria-selected", "true"),
    );

    const modeGroup = within(detail).getByRole("tablist", {
      name: "流程启停策略模式",
    });
    const overrideTab = within(modeGroup).getByRole("tab", {
      name: "本流程独立覆写",
    });
    expect(overrideTab).toHaveAttribute("aria-selected", "false");
    fireEvent.click(overrideTab);
    await waitFor(() =>
      expect(overrideTab).toHaveAttribute("aria-selected", "true"),
    );

    const policySelect = await within(detail).findByRole("combobox", {
      name: "流程管控策略",
    });
    fireEvent.click(policySelect);
    fireEvent.click(
      await screen.findByRole("option", { name: "流水线连刷" }),
    );
    expect(policySelect).toHaveTextContent("流水线连刷");

    expect(
      within(detail).queryByRole("button", { name: "保存配置" }),
    ).not.toBeInTheDocument();
    await waitFor(
      () => {
        const calls = apiMock.saveTool.mock.calls;
        expect(calls.length).toBeGreaterThan(0);
        const payload = calls[calls.length - 1]?.[0] as ToolConfig;
        expect(payload).toMatchObject({
          id: "t1",
          name: "日常脚本",
          root_dir: "tools/MyScript",
          process_policy_override: "pipeline",
        });
      },
      { timeout: 2000 },
    );
  });

  it("converges ProcessDetailView params, adapter CLI metadata, watchdog flattening, and trimmed policy descriptions", async () => {
    const adapterWithCli = {
      adapter_id: "zzzauto",
      name: "绝区零一条龙",
      version: "1.0.0",
      author: "GAB",
      description: "ZZZ adapter",
      has_cli_flags: true,
      supports_help_probe: true,
      supports_schema_edit: false,
      has_config_files: false,
      has_task_sequence: false,
      execution_mode: "cli",
      takeover_mode: "none",
      web_enabled: false,
      web_launch_mode: "gui",
      web_single_instance: true,
      is_builtin: true,
      cli_presets: [
        { name: "一条龙 + 关游戏", args: "-o -c", desc: "运行后关闭游戏" },
      ],
      cli_options: [
        {
          kind: "option",
          flag: "-o",
          short: "-o",
          long: "--onedragon",
          takes_value: false,
          display: "-o, --onedragon",
          label: "运行一条龙",
          desc: "启动一条龙流水线",
          recommended: true,
          default: true,
          source: "adapter",
        },
        {
          kind: "option",
          flag: "--hibernate",
          short: "",
          long: "--hibernate",
          takes_value: false,
          display: "--hibernate, --hibernate",
          label: "完成后休眠",
          desc: "运行完成后休眠",
          recommended: false,
          default: false,
          source: "adapter",
        },
      ],
    };

    seedStores({
      games: [
        makeGame({
          id: "g1",
          name: "绝区零",
          platform: "pc",
          game_exec_path: "D:\\ZZZ\\ZZZ.exe",
        }),
      ],
      tools: [
        makeTool({
          id: "t_zzz",
          name: "ZZZAuto",
          game_id: "g1",
          game_name: "绝区零",
          adapter_id: "zzzauto",
          root_dir: "tools/ZZZAuto",
          cli_exec_path: "OneDragon-Launcher.exe",
          cli_args: "-o",
          enabled: true,
          notes: "保留备注不丢失",
          watchdog: {
            enabled: true,
            max_duration_minutes: 40,
            log_idle_minutes: 18,
          },
        }),
      ],
    });
    setAdapters([adapterWithCli]);
    renderWithProviders(<ToolsWorkspaceView />);

    const group = await screen.findByRole("article", {
      name: "工具 ZZZAuto · 绝区零",
    });
    fireEvent.click(within(group).getByRole("button", { name: "配置" }));

    const detail = await screen.findByTestId("process-detail-view");

    // 1. Removed redundant 启用状态 / 所属游戏 / 备注 fields from 01 // 基础属性
    expect(within(detail).queryByText("启用状态 (enabled)")).not.toBeInTheDocument();
    expect(within(detail).queryByText("所属游戏 (game_id)")).not.toBeInTheDocument();
    expect(within(detail).queryByText("备注 (notes)")).not.toBeInTheDocument();

    // 2. Unified heights: OpticalSelect(md) and OpticalInput both render h-8 (32px)
    const modeCombo = within(detail).getByRole("combobox", {
      name: "执行模式覆盖",
    });
    expect(modeCombo).toHaveClass("h-8");

    // 3. 探测参数 button sits inline in the CLI 启动参数 field row
    const cliInput = within(detail).getByLabelText("CLI 启动参数");
    const probeBtn = within(detail).getByRole("button", {
      name: /探测参数/,
    });
    expect(cliInput.closest(".space-y-1\\.5")).toContainElement(probeBtn);

    // 4. Adapter CLI options render with shimmer-free .gab-chip (no optical-prism) and clean labels
    const onedragonChip = within(detail).getByRole("button", {
      name: /-o.*运行一条龙/,
    });
    expect(onedragonChip).toHaveAttribute("aria-pressed", "true");
    expect(onedragonChip).toHaveClass("gab-chip");
    expect(onedragonChip).not.toHaveClass("optical-prism");
    expect(onedragonChip).not.toHaveClass("prism-hover");
    expect(onedragonChip.className).not.toContain("bg-accent-bg");

    const hibernateChip = within(detail).getByRole("button", {
      name: /--hibernate.*完成后休眠/,
    });
    expect(hibernateChip.textContent).not.toContain("--hibernate, --hibernate");

    // Toggling an option preserves hidden enabled / game_id / notes fields on save
    fireEvent.click(hibernateChip);
    await waitFor(
      () => {
        const calls = apiMock.saveTool.mock.calls;
        expect(calls.length).toBeGreaterThan(0);
        const payload = calls[calls.length - 1]?.[0] as ToolConfig;
        expect(payload).toMatchObject({
          id: "t_zzz",
          game_id: "g1",
          enabled: true,
          notes: "保留备注不丢失",
          cli_args: "-o --hibernate",
        });
      },
      { timeout: 2000 },
    );

    // 5. Watchdog tab is flattened onto canvas without nested gab-subpanel cards
    fireEvent.click(
      within(detail).getByRole("tab", { name: "监控与自愈 (Watchdog)" }),
    );
    await waitFor(() =>
      expect(within(detail).getByText("监控采集")).toBeInTheDocument(),
    );
    expect(detail.querySelector(".gab-subpanel")).toBeNull();
    expect(within(detail).getByText("超时与判定规则")).toBeInTheDocument();
    expect(within(detail).getByText("异常响应动作")).toBeInTheDocument();

    // 6. 启停与窗口策略 verbose descriptions are removed
    fireEvent.click(
      within(detail).getByRole("tab", { name: "启停与窗口策略" }),
    );
    await waitFor(() =>
      expect(within(detail).getByText("启停策略")).toBeInTheDocument(),
    );
    expect(
      within(detail).queryByText(/控制本流程运行前后游戏与模拟器的启停行为/),
    ).not.toBeInTheDocument();
    expect(
      within(detail).queryByText(/为本流程单独覆写游戏窗口定位与启动参数/),
    ).not.toBeInTheDocument();
  });
});
