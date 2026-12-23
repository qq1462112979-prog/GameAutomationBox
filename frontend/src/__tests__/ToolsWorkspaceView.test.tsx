import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AdapterSummaryItem,
  AppStatePayload,
  GameEntry,
  LocalDiscoveryCandidate,
  LocalDiscoverySummary,
  ManagedToolSavePayload,
  ProbePcLaunchResponse,
  RunningToolSnapshot,
  ToolConfig,
  ToolConfigSchemaData,
  ToolConfigSchemaResponse,
} from "../api/types.js";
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

const storeMock = vi.hoisted(() => ({
  state: undefined as unknown as AppStatePayload,
  stateLoaded: true,
  toast: vi.fn(),
  refreshState: vi.fn(async () => undefined),
}));

vi.mock("../api/client.js", () => ({
  ApiError: apiMock.ApiError,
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
}));

vi.mock("../store/realtimeStore.js", () => ({
  useGabStore: () => ({
    state: storeMock.state,
    stateLoaded: storeMock.stateLoaded,
    refreshState: storeMock.refreshState,
  }),
  useGabToast: () => storeMock.toast,
}));

const OPTICAL_DEFAULTS: OpticalConfig = {
  theme: "oled",
  prism: "on",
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
      settings: { close_to_tray_behavior: "ask" },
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
    ...overrides,
  };
}

function renderWithOptical(ui: ReactNode) {
  return render(
    <OpticalProvider
      defaults={OPTICAL_DEFAULTS}
      storageKey="gab-tools-workspace-test-optical"
    >
      {ui}
    </OpticalProvider>,
  );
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
  storeMock.state = makeState();
  storeMock.stateLoaded = true;
  storeMock.toast.mockReset();
  storeMock.refreshState.mockReset();
  storeMock.refreshState.mockResolvedValue(undefined);

  apiMock.getLocalDiscoverySummary.mockResolvedValue(makeDiscoverySummary());
  apiMock.fetchManagedTools.mockResolvedValue({ tools: [] });
  apiMock.saveManagedTool.mockResolvedValue({ synced_tool_ids: [], root_dir: "" });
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
    storeMock.state = makeState({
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

    renderWithOptical(<ToolsWorkspaceView />);

    const tablist = screen.getByRole("tablist", { name: "游戏分组" });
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
    // Slim game card: no inline launch-policy / window-control accordion on the main workspace.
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
    storeMock.state = makeState({
      games: [makeGame({ id: "g1", name: "测试游戏" })],
      tools: [],
    });
    apiMock.getLocalDiscoverySummary.mockResolvedValue(
      makeDiscoverySummary({
        total_count: 2,
        unmanaged_count: 2,
        unmanaged_folders: ["MaaFgo", "Other"],
      }),
    );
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

    renderWithOptical(<ToolsWorkspaceView />);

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
    expect(storeMock.toast).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "success",
        title: "已成功导入 1 个本地脚本",
      }),
    );
  });

  it("launches the active game from the slim game header", async () => {
    storeMock.state = makeState({
      games: [makeGame({ id: "g1", name: "测试游戏" })],
      tools: [],
    });
    apiMock.launchGame.mockResolvedValue({
      success: true,
      message: "游戏已启动",
    });

    renderWithOptical(<ToolsWorkspaceView />);
    const gameCard = getActiveGameCard();
    const launchButton = await within(gameCard).findByRole("button", {
      name: "启动游戏",
    });
    fireEvent.click(launchButton);

    await waitFor(() =>
      expect(apiMock.launchGame).toHaveBeenCalledWith("g1"),
    );
    await waitFor(() =>
      expect(storeMock.toast).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "success",
          title: "已启动游戏",
          description: "游戏已启动",
        }),
      ),
    );
  });

  it("opens GameModal, edits name and fallback process_policy inside collapsible sections, and preserves window_control/custom config", async () => {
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
    storeMock.state = makeState({ games: [game], tools: [] });
    apiMock.saveGame.mockResolvedValue({
      success: true,
      game: { ...game, name: "新游戏名", process_policy: "pipeline" },
    });

    renderWithOptical(<ToolsWorkspaceView />);
    fireEvent.click(await screen.findByRole("button", { name: "编辑游戏" }));

    const dialog = await screen.findByRole("dialog", {
      name: "编辑游戏条目",
    });
    fireEvent.change(within(dialog).getByLabelText("游戏名称 (name)"), {
      target: { value: "新游戏名" },
    });

    const policyToggle = within(dialog).getByRole("button", {
      name: "默认启停策略（兜底）",
    });
    expect(policyToggle).toHaveAttribute("aria-expanded", "false");
    expect(
      within(dialog).queryByRole("combobox", { name: "进程管控策略" }),
    ).not.toBeInTheDocument();
    fireEvent.click(policyToggle);
    await waitFor(() =>
      expect(policyToggle).toHaveAttribute("aria-expanded", "true"),
    );

    fireEvent.click(
      within(dialog).getByRole("combobox", { name: "进程管控策略" }),
    );
    fireEvent.click(
      await screen.findByRole("option", { name: "流水线串联" }),
    );
    expect(within(dialog).getByLabelText("游戏名称 (name)")).toHaveValue(
      "新游戏名",
    );

    fireEvent.click(
      within(dialog).getByRole("button", { name: "保存修改" }),
    );
    await waitFor(() =>
      expect(apiMock.saveGame).toHaveBeenCalledTimes(1),
    );

    const payload = apiMock.saveGame.mock.calls[0]?.[0] as GameEntry;
    expect(payload).toMatchObject({
      id: "g-pc",
      name: "新游戏名",
      platform: "pc",
      game_exec_path: "D:\\Games\\Game.exe",
      process_policy: "pipeline",
      policy_custom_config: { keep_emulator: true },
      window_control: windowControl,
    });
    expect(payload.window_control).toEqual(windowControl);
    await waitFor(() =>
      expect(storeMock.toast).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "success",
          title: "游戏已更新",
          description: "新游戏名",
        }),
      ),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "编辑游戏条目" }),
      ).not.toBeInTheDocument(),
    );
  });

  it("expands fallback window control in GameModal, probes PC launch args, and saves updated window_control while preserving other fields", async () => {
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
    storeMock.state = makeState({ games: [pcGame], tools: [] });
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

    renderWithOptical(<ToolsWorkspaceView />);
    fireEvent.click(await screen.findByRole("button", { name: "编辑游戏" }));

    const dialog = await screen.findByRole("dialog", {
      name: "编辑游戏条目",
    });
    fireEvent.change(within(dialog).getByLabelText("游戏名称 (name)"), {
      target: { value: "新PC名" },
    });

    fireEvent.click(
      within(dialog).getByRole("button", { name: "默认启停策略（兜底）" }),
    );
    await waitFor(() =>
      expect(
        within(dialog).getByRole("button", { name: "默认启停策略（兜底）" }),
      ).toHaveAttribute("aria-expanded", "true"),
    );
    fireEvent.click(
      within(dialog).getByRole("combobox", { name: "进程管控策略" }),
    );
    fireEvent.click(
      await screen.findByRole("option", { name: "流水线串联" }),
    );

    const windowToggle = within(dialog).getByRole("button", {
      name: "默认窗口控制（兜底）",
    });
    expect(windowToggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(windowToggle);
    await waitFor(() =>
      expect(windowToggle).toHaveAttribute("aria-expanded", "true"),
    );

    fireEvent.click(
      await within(dialog).findByRole("button", { name: "自查启动参数" }),
    );
    await waitFor(() =>
      expect(apiMock.probePcLaunch).toHaveBeenCalledWith({
        exec_path: pcPath,
        process_names: "MyGame.exe",
      }),
    );
    expect(
      await within(dialog).findByText("引擎：Unity (unity)"),
    ).toBeInTheDocument();

    fireEvent.click(
      within(dialog).getByRole("button", { name: "1920 × 1080 (FHD)" }),
    );
    expect(within(dialog).getByText("有未保存修改")).toBeInTheDocument();

    fireEvent.click(
      within(dialog).getByRole("button", { name: "保存默认窗口设置" }),
    );
    await waitFor(() =>
      expect(apiMock.saveGame).toHaveBeenCalledTimes(1),
    );
    const windowSavePayload = apiMock.saveGame.mock.calls[0]?.[0] as GameEntry;
    expect(windowSavePayload).toMatchObject({
      id: "g-pc",
      name: "旧PC名",
      platform: "pc",
      game_exec_path: pcPath,
      game_process_names: ["MyGame.exe"],
      process_policy: "standard",
      policy_custom_config: { keep_emulator: true },
    });
    expect(windowSavePayload.window_control).toMatchObject({
      apply_scope: "automation_only",
      window_mode: "borderless",
      target_width: 1920,
      target_height: 1080,
      win32_enforce: true,
    });
    await waitFor(() =>
      expect(storeMock.toast).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "success",
          title: "窗口配置已保存",
        }),
      ),
    );

    fireEvent.click(
      within(dialog).getByRole("button", { name: "保存修改" }),
    );
    await waitFor(() =>
      expect(apiMock.saveGame).toHaveBeenCalledTimes(2),
    );
    const formSavePayload = apiMock.saveGame.mock.calls[1]?.[0] as GameEntry;
    expect(formSavePayload).toMatchObject({
      id: "g-pc",
      name: "新PC名",
      platform: "pc",
      game_exec_path: pcPath,
      game_process_names: ["MyGame.exe"],
      process_policy: "pipeline",
      policy_custom_config: { keep_emulator: true },
    });
    expect(formSavePayload.window_control).toEqual(
      windowSavePayload.window_control,
    );
    await waitFor(() =>
      expect(storeMock.toast).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "success",
          title: "游戏已更新",
          description: "新PC名",
        }),
      ),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "编辑游戏条目" }),
      ).not.toBeInTheDocument(),
    );
  });
});

describe("ToolsWorkspaceView · Tool layer (ToolGroupCard + ToolSettingsModal)", () => {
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
    storeMock.state = makeState({
      games: [makeGame({ id: "g1", name: "测试游戏" })],
      tools: [runningTool, siblingTool],
      runningTools: {
        "t-run": { tool_id: "t-run", tool_name: "主流程" },
      },
    });

    renderWithOptical(<ToolsWorkspaceView />);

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
    expect(mutexBadge).toHaveClass("gab-badge-amber");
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
    storeMock.state = makeState({
      games: [makeGame({ id: "g1", name: "测试游戏" })],
      tools: [mainTool, siblingTool],
    });
    apiMock.saveManagedTool.mockResolvedValue({
      success: true,
      synced_tool_ids: ["t1", "t2"],
      root_dir: "tools/MyScript",
      tool_unit: null,
    });

    renderWithOptical(<ToolsWorkspaceView />);
    const group = await screen.findByRole("article", {
      name: "工具 MyScript · 测试游戏",
    });
    fireEvent.click(within(group).getByRole("button", { name: "工具设置" }));

    const dialog = await screen.findByRole("dialog", { name: "主流程" });
    expect(
      within(dialog).getByText("保存后将自动同步至同目录下的 2 个流程卡"),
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

    fireEvent.click(
      within(dialog).getByRole("button", { name: "保存工具设置" }),
    );
    await waitFor(() =>
      expect(apiMock.saveManagedTool).toHaveBeenCalledTimes(1),
    );
    const payload = apiMock.saveManagedTool.mock.calls[0]?.[0] as ManagedToolSavePayload;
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
    await waitFor(() =>
      expect(storeMock.toast).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "success",
          title: "工具设置已保存",
          description: "已同步至 2 个流程卡",
        }),
      ),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "主流程" }),
      ).not.toBeInTheDocument(),
    );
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
    storeMock.state = makeState({
      games: [makeGame({ id: "g1", name: "测试游戏" })],
      tools: [tool],
    });

    renderWithOptical(<ToolsWorkspaceView />);
    const group = await screen.findByRole("article", {
      name: "工具 日常脚本 · 测试游戏",
    });
    fireEvent.click(getProcessRow(group, "日常脚本"));

    const detail = await screen.findByTestId("process-detail-view");
    expect(
      within(detail).getByRole("button", { name: /返回脚本库/ }),
    ).toBeInTheDocument();
    expect(
      within(detail).getByText("测试游戏 / 流程 / 日常脚本"),
    ).toBeInTheDocument();

    const cliInput = within(detail).getByLabelText("CLI 启动参数 (cli_args)");
    fireEvent.change(cliInput, { target: { value: "--new --fast" } });
    expect(within(detail).getByText("未保存")).toBeInTheDocument();

    fireEvent.click(within(detail).getByRole("button", { name: "保存配置" }));
    await waitFor(() =>
      expect(apiMock.saveTool).toHaveBeenCalledTimes(1),
    );
    const payload = apiMock.saveTool.mock.calls[0]?.[0] as ToolConfig;
    expect(payload).toMatchObject({
      id: "t1",
      name: "日常脚本",
      cli_args: "--new --fast",
      root_dir: "tools/MyScript",
    });
    await waitFor(() =>
      expect(storeMock.toast).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "success",
          title: "配置已保存",
        }),
      ),
    );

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
    storeMock.state = makeState({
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

    renderWithOptical(<ToolsWorkspaceView />);
    const group = await screen.findByRole("article", {
      name: "工具 日常脚本 · 测试游戏",
    });
    fireEvent.click(within(group).getByRole("button", { name: "配置" }));

    const detail = await screen.findByTestId("process-detail-view");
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

    const saveButton = within(detail).getByRole("button", {
      name: "保存任务序列",
    });
    await waitFor(() => expect(saveButton).not.toBeDisabled());
    fireEvent.click(saveButton);

    await waitFor(() =>
      expect(apiMock.saveToolPresetSequence).toHaveBeenCalledTimes(1),
    );
    expect(apiMock.saveToolPresetSequence).toHaveBeenCalledWith("t1", {
      config_override_enabled: false,
      instance_id: "default",
      sequence_key: "daily",
      tasks: [
        { id: "task_b", name: "task_b", label: "体力清理", enabled: true },
        { id: "task_a", name: "task_a", label: "每日签到", enabled: true },
        { id: "task_c", name: "task_c", label: "收菜", enabled: false },
      ],
    });
  });

  it("switches to 启停与窗口策略 and enables/saves process_policy_override", async () => {
    const tool = makeTool({
      id: "t1",
      name: "日常脚本",
      game_id: "g1",
      root_dir: "tools/MyScript",
    });
    storeMock.state = makeState({
      games: [
        makeGame({
          id: "g1",
          name: "测试游戏",
          process_policy: "standard",
        }),
      ],
      tools: [tool],
    });

    renderWithOptical(<ToolsWorkspaceView />);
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

    const modeGroup = within(detail).getByRole("radiogroup", {
      name: "流程启停策略模式",
    });
    const overrideRadio = within(modeGroup).getByRole("radio", {
      name: "本流程独立覆写",
    });
    expect(overrideRadio).toHaveAttribute("aria-checked", "false");
    fireEvent.click(overrideRadio);
    await waitFor(() =>
      expect(overrideRadio).toHaveAttribute("aria-checked", "true"),
    );

    const policySelect = await within(detail).findByRole("combobox", {
      name: "流程管控策略",
    });
    fireEvent.click(policySelect);
    fireEvent.click(
      await screen.findByRole("option", { name: "流水线串联" }),
    );
    expect(within(detail).getByText("覆写 · 流水线")).toBeInTheDocument();

    const saveButton = within(detail).getByRole("button", {
      name: "保存配置",
    });
    expect(saveButton).not.toBeDisabled();
    fireEvent.click(saveButton);

    await waitFor(() =>
      expect(apiMock.saveTool).toHaveBeenCalledTimes(1),
    );
    const payload = apiMock.saveTool.mock.calls[0]?.[0] as ToolConfig;
    expect(payload).toMatchObject({
      id: "t1",
      name: "日常脚本",
      root_dir: "tools/MyScript",
      process_policy_override: "pipeline",
    });
    await waitFor(() =>
      expect(storeMock.toast).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "success",
          title: "配置已保存",
        }),
      ),
    );
  });
});
