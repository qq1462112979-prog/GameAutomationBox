import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AppStatePayload,
  ProcessConfig,
  ScheduleItem,
  SequenceStep,
  ToolEntry,
} from "../api/types.js";
import {
  createEmptyProcess,
  createEmptyToolEntry,
} from "../components/tools/toolsConstants.js";
import { DashboardView } from "../components/dashboard/DashboardView.js";
import { CockpitCard } from "../components/diagnostics/CockpitCard.js";
import { PipelineSection } from "../components/dashboard/PipelineSection.js";
import { SchedulesSection } from "../components/dashboard/SchedulesSection.js";
import {
  cloneScheduleItem,
  formatScheduleSummary,
} from "../components/dashboard/dashboardConstants.js";
import { ConfirmProvider, ToastProvider } from "../components/overlay/index.js";
import { OpticalProvider, type OpticalConfig } from "../optical/react/index.js";
import {
  applyAppStateConfig,
  applyRuntimeSnapshot,
  getUiSnapshot,
  resetConfigStore,
  resetLogStore,
  resetProcessMonitorStore,
  resetRuntimeStore,
  resetUiStore,
  setToolStates,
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

  return {
    ApiError,
    apiGet: vi.fn(),
    apiFetch: vi.fn(),
    saveQueue: vi.fn(),
    deleteQueue: vi.fn(),
    startQueue: vi.fn(),
    stopActiveQueue: vi.fn(),
    saveSchedule: vi.fn(),
    deleteSchedule: vi.fn(),
    stopActiveSchedule: vi.fn(),
    triggerSchedule: vi.fn(),
    getHistoryLog: vi.fn(),
    fetchHistoryLog: vi.fn(),
    openHistoryLogFile: vi.fn(),
    getGameIconUrl: vi.fn(),
    getToolIconUrl: vi.fn(),
  };
});

vi.mock("../api/client.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/client.js")>();
  return {
    ...actual,
    ApiError: apiMock.ApiError,
    apiGet: apiMock.apiGet,
    apiFetch: apiMock.apiFetch,
    saveQueue: apiMock.saveQueue,
    deleteQueue: apiMock.deleteQueue,
    startQueue: apiMock.startQueue,
    stopActiveQueue: apiMock.stopActiveQueue,
    saveSchedule: apiMock.saveSchedule,
    deleteSchedule: apiMock.deleteSchedule,
    stopActiveSchedule: apiMock.stopActiveSchedule,
    triggerSchedule: apiMock.triggerSchedule,
    getHistoryLog: apiMock.getHistoryLog,
    fetchHistoryLog: apiMock.fetchHistoryLog,
    openHistoryLogFile: apiMock.openHistoryLogFile,
    getGameIconUrl: apiMock.getGameIconUrl,
    getToolIconUrl: apiMock.getToolIconUrl,
  };
});

const OPTICAL_DEFAULTS: OpticalConfig = {
  theme: "oled",
  prism: "apo",
  ambient: "off",
  font: "geist",
};

const DEFAULT_TOOLS: any[] = [
  {
    id: "t1",
    name: "每日签到",
    game_id: "g1",
    adapter_id: "demo",
    execution_mode: "preset",
    cli_args: "--daily",
  },
  {
    id: "t2",
    name: "素材采集",
    game_id: "g1",
    adapter_id: "demo",
    execution_mode: "custom",
    cli_args: "--collect",
  },
];

function splitLegacyTools(raws: any[]): {
  tools: ToolEntry[];
  processes: ProcessConfig[];
} {
  const tools: ToolEntry[] = [];
  const processes: ProcessConfig[] = [];
  for (const raw of raws) {
    const toolId = `tool_${raw.id}`;
    const baseTool = createEmptyToolEntry(raw.game_id ?? "", raw.game_name ?? "");
    const tool: ToolEntry = {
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
    };
    const baseProc = createEmptyProcess(toolId, raw.name ?? "流程");
    const proc: ProcessConfig = {
      ...baseProc,
      ...raw,
      id: raw.id,
      tool_id: toolId,
      name: raw.name ?? baseProc.name,
      cli_args: raw.cli_args ?? "",
      gui_args: raw.gui_args ?? "",
      execution_mode_override: raw.execution_mode_override ?? "",
      config_override_enabled: Boolean(raw.config_override_enabled),
      config_override_mode: raw.config_override_mode ?? "sequence",
      task_overrides: raw.task_overrides ?? [],
      blackbox_profile_files: raw.blackbox_profile_files ?? [],
      watchdog: raw.watchdog ?? baseProc.watchdog,
    };
    tools.push(tool);
    processes.push(proc);
  }
  return { tools, processes };
}

function makeStep(
  overrides: Partial<SequenceStep> & Pick<SequenceStep, "step_id" | "tool_id">,
): SequenceStep {
  return {
    wait_after_seconds: 10,
    ...overrides,
  };
}

const STEP_PRESET = makeStep({
  step_id: "step-1",
  tool_id: "t1",
  wait_after_seconds: 10,
});

const STEP_CUSTOM = makeStep({
  step_id: "step-2",
  tool_id: "t2",
  wait_after_seconds: 25,
});

function makeQueue(steps: SequenceStep[] = []) {
  return {
    id: "q1",
    name: "默认队列",
    steps,
    post_action: "none" as const,
    action_condition: "on_success" as const,
  };
}

function makeSchedule(overrides: Partial<ScheduleItem> = {}): ScheduleItem {
  return {
    id: "s1",
    name: "每日计划",
    enabled: true,
    target_type: "queue",
    target_id: "q1",
    schedule_mode: "daily",
    daily_time: "04:30",
    interval_minutes: 240,
    interval_window_enabled: false,
    interval_window_start: "08:00",
    interval_window_end: "23:00",
    weekdays: [0, 1, 2, 3, 4, 5, 6],
    month_days: [1],
    monthly_last_day: false,
    once_datetime: "",
    post_action: "none",
    action_condition: "always",
    sync_to_windows: false,
    wake_to_run: true,
    ...overrides,
  };
}

interface StateOptions {
  tools?: any[];
  processes?: ProcessConfig[];
  queues?: AppStatePayload["config"]["queues"];
  schedules?: ScheduleItem[];
  queue_state?: AppStatePayload["queue_state"];
  history?: AppStatePayload["history"];
}

function makeState(options: StateOptions = {}): AppStatePayload {
  const split = splitLegacyTools(options.tools ?? DEFAULT_TOOLS);
  return {
    config: {
      games: [{ id: "g1", name: "测试游戏", platform: "pc" }],
      tools: split.tools,
      processes: options.processes ?? split.processes,
      queues: options.queues ?? [makeQueue()],
      schedules: (options.schedules ?? []) as unknown as AppStatePayload["config"]["schedules"],
      remote: { enabled: false },
      settings: { close_to_tray_behavior: "ask", confirm_before_delete: true },
    },
    adapters: {},
    running_tools: {},
    queue_state: options.queue_state ?? { running: false },
    schedule_states: {},
    shutdown_remaining_seconds: 0,
    history: options.history ?? [],
    anomalies: [],
    logs: [],
    tray_status: { supported: false, active: false },
  };
}

let seededPayload: AppStatePayload = makeState();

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
  return seededPayload;
}

function renderWithProviders(ui: ReactNode) {
  return render(
    <OpticalProvider defaults={OPTICAL_DEFAULTS} storageKey="gab-dashboard-test-optical">
      <ToastProvider>
        <ConfirmProvider>{ui}</ConfirmProvider>
      </ToastProvider>
    </OpticalProvider>,
  );
}

function getToastRegion(): HTMLElement {
  return screen.getByRole("region", { name: "系统通知" });
}

function stepOrder(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll<HTMLElement>("[data-step-id]")).map(
    (node) => node.dataset.stepId ?? "",
  );
}

beforeEach(() => {
  window.localStorage.clear();
  resetAllStores();
  seedStores({ queues: [makeQueue()] });

  apiMock.apiGet.mockReset();
  apiMock.apiGet.mockImplementation(async (path: unknown) => {
    const url = String(path);
    if (url.startsWith("/api/state")) return seededPayload;
    if (url.startsWith("/api/adapters")) return { success: true, adapters: [] };
    return { success: true };
  });
  apiMock.apiFetch.mockReset();
  apiMock.apiFetch.mockResolvedValue({ success: true });

  apiMock.saveQueue.mockReset();
  apiMock.saveQueue.mockImplementation(async (queue: unknown) => ({
    success: true,
    queue,
  }));

  apiMock.startQueue.mockReset();
  apiMock.startQueue.mockResolvedValue({ success: true, message: "队列已启动" });

  apiMock.stopActiveQueue.mockReset();
  apiMock.stopActiveQueue.mockResolvedValue({ success: true, message: "已停止" });

  apiMock.saveSchedule.mockReset();
  apiMock.saveSchedule.mockImplementation(async (schedule: unknown) => ({
    success: true,
    schedule,
  }));

  apiMock.deleteSchedule.mockReset();
  apiMock.deleteSchedule.mockResolvedValue({ success: true, message: "已删除" });

  apiMock.stopActiveSchedule.mockReset();
  apiMock.triggerSchedule.mockReset();

  const logPayload = {
    success: true,
    run_id: "run-1",
    tool_name: "每日签到",
    status: "success",
    content: "每日签到日志内容",
  };
  apiMock.getHistoryLog.mockReset();
  apiMock.getHistoryLog.mockResolvedValue(logPayload);
  apiMock.fetchHistoryLog.mockReset();
  apiMock.fetchHistoryLog.mockResolvedValue(logPayload);
  apiMock.openHistoryLogFile.mockReset();
  apiMock.openHistoryLogFile.mockResolvedValue({ success: true });
  apiMock.getGameIconUrl.mockReset();
  apiMock.getGameIconUrl.mockReturnValue("/api/games/icon");
  apiMock.getToolIconUrl.mockReset();
  apiMock.getToolIconUrl.mockImplementation((toolId: unknown) =>
    `/api/tools/${encodeURIComponent(String(toolId))}/icon`,
  );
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

describe("PipelineSection · Process SSOT inline steps & auto-save", () => {
  it("renders inline process pickers and wait inputs without edit modal, toggles, or manual save", () => {
    seedStores({
      queues: [makeQueue([STEP_PRESET, STEP_CUSTOM])],
    });

    const { container } = renderWithProviders(<PipelineSection />);
    const rows = Array.from(container.querySelectorAll<HTMLElement>("[data-step-id]"));
    expect(rows.map((row) => row.dataset.stepId)).toEqual(["step-1", "step-2"]);

    const presetRow = rows[0]!;
    expect(presetRow).toHaveClass("gab-panel", "optical-prism", "prism-hover");
    expect(
      within(presetRow).getByRole("combobox", { name: "步骤 1 执行流程" }),
    ).toHaveTextContent(/每日签到/);
    expect(
      within(presetRow).getByLabelText("步骤 1 完成后等待秒数"),
    ).toHaveValue(10);

    const customRow = rows[1]!;
    expect(
      within(customRow).getByRole("combobox", { name: "步骤 2 执行流程" }),
    ).toHaveTextContent(/素材采集/);
    expect(
      within(customRow).getByLabelText("步骤 2 完成后等待秒数"),
    ).toHaveValue(25);

    expect(screen.queryByRole("button", { name: "保存编排" })).not.toBeInTheDocument();
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /编辑步骤/ })).not.toBeInTheDocument();
  });

  it("highlights the active running step strictly by step_id with the running beam and no solid accent fill", () => {
    const firstStep = makeStep({ step_id: "step-idle", tool_id: "t1" });
    const runningSecond = makeStep({ step_id: "step-active", tool_id: "t2" });
    seedStores({
      queues: [makeQueue([firstStep, runningSecond])],
      queue_state: {
        running: true,
        queue_id: "q1",
        queue_name: "默认队列",
        // Even though current_step_index is 0, highlight must map via step_id.
        current_step_index: 0,
        total_steps: 2,
        step_results: {
          "step-idle": "pending",
          "step-active": "running",
        },
      },
    });

    const { container } = renderWithProviders(<PipelineSection />);
    const idleRow = container.querySelector<HTMLElement>('[data-step-id="step-idle"]');
    const activeRow = container.querySelector<HTMLElement>('[data-step-id="step-active"]');
    expect(idleRow).not.toBeNull();
    expect(activeRow).not.toBeNull();

    expect(activeRow).toHaveClass("optical-prism", "prism-active", "gab-running-prism");
    expect(activeRow).not.toHaveClass("bg-accent-bg");
    expect(activeRow).toHaveAttribute("data-running", "true");
    expect(within(activeRow!).getByText("运行中")).toBeInTheDocument();

    expect(idleRow).not.toHaveClass("prism-active");
    expect(idleRow).not.toHaveClass("gab-running-prism");
    expect(idleRow).not.toHaveClass("bg-accent-bg");
  });

  it("adds a step immediately on the dashed placeholder row with the cleaned SequenceStep contract and saves", async () => {
    seedStores({ queues: [makeQueue()] });
    const { container } = renderWithProviders(<PipelineSection />);

    // Header keeps only run/stop actions; add-step lives on the dashed footer row.
    expect(
      screen.queryByRole("button", { name: "添加步骤" }),
    ).not.toBeInTheDocument();
    const placeholder = screen.getByRole("button", { name: "添加第一个步骤" });
    expect(placeholder).toHaveClass("border-dashed", "rounded-opt-lg");
    expect(container.querySelector("button.border-dashed")).toBe(placeholder);

    fireEvent.click(placeholder);

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(document.querySelector(".optical-dialog-layer")).toBeNull();

    await waitFor(() => {
      expect(apiMock.saveQueue).toHaveBeenCalledTimes(1);
    });

    const savedQueue = apiMock.saveQueue.mock.calls[0]?.[0] as {
      id: string;
      steps: SequenceStep[];
    };
    expect(savedQueue.id).toBe("q1");
    expect(savedQueue.steps).toHaveLength(1);
    const savedStep = savedQueue.steps[0]!;
    expect(Object.keys(savedStep).sort()).toEqual([
      "step_id",
      "tool_id",
      "wait_after_seconds",
    ]);
    expect(savedStep).toMatchObject({
      tool_id: "t1",
      wait_after_seconds: 0,
    });
    expect(savedStep.step_id.length).toBeGreaterThan(0);
    await waitFor(() => {
      expect(screen.getByRole("combobox", { name: "步骤 1 执行流程" })).toHaveTextContent(
        /每日签到/,
      );
    });
  });

  it("debounces wait-seconds edits (450ms) and shows quiet sync status while auto-saving", async () => {
    seedStores({
      queues: [makeQueue([STEP_PRESET])],
    });
    renderWithProviders(<PipelineSection />);

    const waitInput = screen.getByLabelText("步骤 1 完成后等待秒数");
    fireEvent.change(waitInput, { target: { value: "30" } });

    expect(apiMock.saveQueue).not.toHaveBeenCalled();
    expect(waitInput).toHaveValue(30);

    await waitFor(
      () => {
        expect(apiMock.saveQueue).toHaveBeenCalledTimes(1);
      },
      { timeout: 1600 },
    );
    const savedQueue = apiMock.saveQueue.mock.calls[0]?.[0] as {
      steps: SequenceStep[];
    };
    expect(savedQueue.steps[0]).toMatchObject({
      step_id: "step-1",
      tool_id: "t1",
      wait_after_seconds: 30,
    });
  });

  it("flushes post-action and trigger-condition select changes immediately", async () => {
    seedStores({
      queues: [makeQueue([STEP_PRESET])],
    });
    renderWithProviders(<PipelineSection />);

    const postActionBar = screen
      .getByText("完成后动作")
      .closest("div")?.parentElement;
    expect(postActionBar).not.toBeNull();
    expect(postActionBar?.className).not.toContain("border-t");

    fireEvent.click(screen.getByRole("combobox", { name: "队列完成后动作" }));
    const option = await screen.findByRole("option", { name: /系统关机/ });
    fireEvent.click(option);

    await waitFor(() => {
      expect(apiMock.saveQueue).toHaveBeenCalledTimes(1);
    });
    const savedQueue = apiMock.saveQueue.mock.calls[0]?.[0] as {
      post_action: string;
    };
    expect(savedQueue.post_action).toBe("system_shutdown");
  });

  it("reorders via keyboard handle optimistically and saves the new step order", async () => {
    seedStores({
      queues: [makeQueue([STEP_PRESET, STEP_CUSTOM])],
    });
    const { container } = renderWithProviders(<PipelineSection />);

    const handles = container.querySelectorAll<HTMLButtonElement>(
      '[data-drag-handle="true"]',
    );
    expect(handles).toHaveLength(2);

    fireEvent.keyDown(handles[0]!, { key: "ArrowDown" });

    expect(stepOrder(container)).toEqual(["step-2", "step-1"]);
    await waitFor(() => {
      expect(apiMock.saveQueue).toHaveBeenCalledTimes(1);
    });

    const savedQueue = apiMock.saveQueue.mock.calls[0]?.[0] as {
      steps: SequenceStep[];
    };
    expect(savedQueue.steps.map((step) => step.step_id)).toEqual(["step-2", "step-1"]);

    await waitFor(() => {
      expect(getToastRegion()).not.toHaveTextContent("保存编排失败");
    });
  });

  it("rolls back the optimistic order and toasts when reorder saveQueue rejects", async () => {
    apiMock.saveQueue.mockRejectedValueOnce(new Error("网络异常"));
    seedStores({
      queues: [makeQueue([STEP_PRESET, STEP_CUSTOM])],
    });
    const { container } = renderWithProviders(<PipelineSection />);

    const handles = container.querySelectorAll<HTMLButtonElement>(
      '[data-drag-handle="true"]',
    );
    fireEvent.keyDown(handles[1]!, { key: "Home" });

    expect(stepOrder(container)).toEqual(["step-2", "step-1"]);

    await waitFor(() => {
      expect(stepOrder(container)).toEqual(["step-1", "step-2"]);
    });
    await waitFor(() => {
      expect(getToastRegion()).toHaveTextContent("保存编排失败");
      expect(getToastRegion()).toHaveTextContent("网络异常");
    });
  });

  it("starts the active queue when clicking 立即执行", async () => {
    seedStores({
      queues: [makeQueue([STEP_PRESET])],
      queue_state: { running: false },
    });
    renderWithProviders(<PipelineSection />);

    fireEvent.click(screen.getByRole("button", { name: "立即执行" }));

    await waitFor(() => {
      expect(apiMock.startQueue).toHaveBeenCalledWith("q1");
    });
    await waitFor(() => {
      expect(getToastRegion()).toHaveTextContent("已启动自动化流水线");
    });
  });

  it("renders 停止队列 while running and stops the active queue on click", async () => {
    seedStores({
      queues: [makeQueue([STEP_PRESET, STEP_CUSTOM])],
      queue_state: {
        running: true,
        queue_id: "q1",
        queue_name: "默认队列",
        current_step_index: 0,
        total_steps: 2,
        current_tool_name: "每日签到",
      },
    });
    renderWithProviders(<PipelineSection />);

    expect(screen.queryByRole("button", { name: "立即执行" })).not.toBeInTheDocument();
    expect(screen.getByText("队列运行中")).toBeInTheDocument();
    expect(screen.getByText("1/2")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "停止队列" }));

    await waitFor(() => {
      expect(apiMock.stopActiveQueue).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(getToastRegion()).toHaveTextContent("已请求停止队列");
    });
  });

  it("renders 预设 label + dropdown + '+' ghost button to create/switch presets and preserves narrow OpticalInput width", async () => {
    apiMock.saveQueue.mockImplementation(async (queue) => ({
      success: true,
      queue,
    }));
    seedStores({
      queues: [
        { ...makeQueue([STEP_PRESET]), id: "q1", name: "日常流水线" },
        { ...makeQueue([STEP_CUSTOM]), id: "q2", name: "周末清体力" },
      ],
    });
    const { container } = renderWithProviders(<PipelineSection />);

    // Plain canvas collapsible omits outer prism hover glow and uses left chevron button focus
    const outerSection = container.querySelector("section.optical-collapsible-card");
    expect(outerSection).toHaveAttribute("data-surface", "plain");
    expect(outerSection).not.toHaveClass("optical-prism");
    expect(outerSection).not.toHaveClass("prism-hover");
    expect(
      outerSection?.querySelector(".optical-collapsible-chevron-btn"),
    ).not.toBeNull();

    // Preset bar: plain 预设 text + dropdown + '+' ghost button
    expect(screen.getByText("预设")).toBeInTheDocument();
    const presetTrigger = screen.getByRole("combobox", { name: "选择流水线预设" });
    expect(presetTrigger).toHaveTextContent("日常流水线");

    // Wait input wrapper respects w-16 without conflicting w-full
    const waitInput = screen.getByLabelText("步骤 1 完成后等待秒数");
    expect(waitInput.parentElement).toHaveClass("w-16");
    expect(waitInput.parentElement).not.toHaveClass("w-full");

    // Clicking '+' ghost button creates and switches to a new preset
    fireEvent.click(screen.getByRole("button", { name: "新增流水线预设" }));
    await waitFor(() => {
      expect(apiMock.saveQueue).toHaveBeenCalledWith(
        expect.objectContaining({ name: "流水线预设 3", steps: [] }),
      );
    });
    await waitFor(() => {
      expect(presetTrigger).toHaveTextContent("流水线预设 3");
    });
  });
});

describe("DashboardView · history table & HistoryLogDrawer", () => {
  it("uses .optical-table rows without inline 查看日志 buttons and opens HistoryLogDrawer on row click", async () => {
    seedStores({
      history: [
        {
          run_id: "run-1",
          tool_id: "t1",
          tool_name: "每日签到",
          start_time: "2026-12-23 08:00:00",
          end_time: "2026-12-23 08:01:00",
          status: "success",
          duration_seconds: 60,
          exit_code: 0,
        },
      ],
    });

    const { container } = renderWithProviders(<DashboardView />);

    expect(container.querySelector("table.optical-table")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "查看日志" })).not.toBeInTheDocument();
    expect(screen.queryByText("查看日志")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /上移步骤/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /下移步骤/ })).not.toBeInTheDocument();

    const row = screen.getByRole("button", { name: "查看 每日签到 运行日志" });
    fireEvent.click(row);

    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog).toHaveClass("optical-drawer");
    expect(await within(dialog).findByText("每日签到日志内容")).toBeInTheDocument();
    expect(apiMock.getHistoryLog).toHaveBeenCalledWith(
      "run-1",
      expect.objectContaining({ tailBytes: 262_144 }),
    );
  });
});

describe("DashboardView · KPI navigation & GabCollapsible sections", () => {
  it("renders all four KPI tiles as clickable GabCard focus-edge tiles without hover background lift", () => {
    seedStores({ queues: [makeQueue([STEP_PRESET])] });
    const onNavigateTab = vi.fn();
    renderWithProviders(<DashboardView onNavigateTab={onNavigateTab} />);

    for (const label of ["已纳管工具", "运行中任务", "启用中的计划", "累计拦截异常"]) {
      const tile = screen.getByRole("button", { name: label });
      expect(tile).toHaveClass("gab-card", "optical-prism", "prism-hover");
      expect(tile.className).not.toMatch(/(?:^|\s)hover:bg-|optical-card/);
    }

    fireEvent.click(screen.getByRole("button", { name: "已纳管工具" }));
    expect(onNavigateTab).toHaveBeenCalledWith("tools");

    fireEvent.click(screen.getByRole("button", { name: "累计拦截异常" }));
    expect(getUiSnapshot().focusRailTarget).toBe("diagnostics");

    fireEvent.click(screen.getByRole("button", { name: "运行中任务" }));
    expect(getUiSnapshot().focusRailTarget).toBe("cockpit");
  });

  it("auto-expands pipeline/schedules sections from KPI clicks without blue pulse outline", () => {
    seedStores({
      queues: [makeQueue([STEP_PRESET])],
      queue_state: {
        running: true,
        queue_id: "q1",
        queue_name: "默认队列",
        current_step_index: 0,
        total_steps: 1,
      },
    });
    renderWithProviders(<DashboardView />);

    const pipelineSection = screen.getByLabelText("自动化流水线");
    const pipelineHeader = within(pipelineSection)
      .getByText("自动化流水线")
      .closest('[role="button"]') as HTMLElement;
    expect(pipelineHeader).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(pipelineHeader);
    expect(pipelineHeader).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(screen.getByRole("button", { name: "运行中任务" }));
    expect(pipelineHeader).toHaveAttribute("aria-expanded", "true");
    expect(pipelineSection).not.toHaveAttribute("data-pulse");
    expect(getUiSnapshot().focusRailTarget).toBe("cockpit");

    const schedulesSection = screen.getByLabelText("多周期定时计划");
    const schedulesHeader = within(schedulesSection)
      .getByText("多周期定时计划")
      .closest('[role="button"]') as HTMLElement;
    fireEvent.click(schedulesHeader);
    expect(schedulesHeader).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(screen.getByRole("button", { name: "启用中的计划" }));
    expect(schedulesHeader).toHaveAttribute("aria-expanded", "true");
    expect(schedulesSection).not.toHaveAttribute("data-pulse");
  });

  it("renders run history inside GabCollapsible and toggles collapsed state", () => {
    seedStores({ queues: [makeQueue([])] });
    renderWithProviders(<DashboardView />);

    const historySection = screen.getByLabelText("运行历史记录");
    expect(historySection).toHaveAttribute("data-surface", "plain");
    expect(historySection.className).not.toContain("optical-prism");
    expect(historySection.className).not.toContain("prism-hover");
    expect(
      historySection.querySelector(".optical-collapsible-chevron-btn"),
    ).not.toBeNull();
    const header = within(historySection)
      .getByText("运行历史记录")
      .closest('[role="button"]') as HTMLElement;
    expect(header).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(header);
    expect(header).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(header);
    expect(header).toHaveAttribute("aria-expanded", "true");
  });
});

describe("SchedulesSection + ScheduleEditorModal", () => {
  it("renders existing schedules with formatted summaries, targets, and Windows sync badges and opens ScheduleEditorModal on edit", async () => {
    const daily = makeSchedule({
      id: "s1",
      name: "每日计划",
      enabled: true,
      target_type: "queue",
      target_id: "q1",
      schedule_mode: "daily",
      daily_time: "04:30",
      sync_to_windows: true,
    });
    const weekly = makeSchedule({
      id: "s2",
      name: "每周巡检",
      enabled: false,
      target_type: "tool",
      target_id: "t1",
      schedule_mode: "weekly",
      weekdays: [0, 2],
      daily_time: "07:15",
      sync_to_windows: false,
    });
    seedStores({ schedules: [daily, weekly] });

    renderWithProviders(<SchedulesSection />);

    expect(screen.getByText("每日计划")).toBeInTheDocument();
    expect(screen.getByText("每天 04:30")).toBeInTheDocument();
    expect(screen.getByText("默认队列")).toBeInTheDocument();
    expect(screen.getAllByText("Win 托管")).toHaveLength(2);
    expect(screen.queryByText("Windows 同步")).not.toBeInTheDocument();

    expect(screen.getByText("每周巡检")).toBeInTheDocument();
    expect(screen.getByText("每周 一、三 07:15")).toBeInTheDocument();
    expect(screen.getByText("[测试游戏] 每日签到")).toBeInTheDocument();
    expect(
      screen.getByRole("switch", { name: "启用定时计划 每周巡检" }),
    ).toHaveAttribute("aria-checked", "false");
    expect(
      screen.getByRole("switch", { name: "停用定时计划 每日计划" }),
    ).toHaveAttribute("aria-checked", "true");

    const editButtons = screen.getAllByRole("button", { name: "编辑定时计划 每日计划" });
    fireEvent.click(editButtons[0]!);
    const dialog = await screen.findByRole("dialog", { name: /编辑定时计划/ });
    expect(within(dialog).getByLabelText(/计划名称/)).toHaveValue("每日计划");
  });

  it("toggles enabled state via saveSchedule and surfaces Windows sync warning toasts", async () => {
    const schedule = makeSchedule({
      id: "s1",
      name: "每日计划",
      enabled: true,
      sync_to_windows: true,
    });
    seedStores({ schedules: [schedule] });
    apiMock.saveSchedule.mockResolvedValueOnce({
      success: true,
      schedule: { ...schedule, enabled: false },
      windows_sync: { success: false, error: "schtasks 拒绝访问" },
    });

    renderWithProviders(<SchedulesSection />);
    fireEvent.click(screen.getByRole("switch", { name: "停用定时计划 每日计划" }));

    await waitFor(() => {
      expect(apiMock.saveSchedule).toHaveBeenCalledWith(
        expect.objectContaining({
          id: "s1",
          enabled: false,
          sync_to_windows: true,
        }),
      );
    });
    await waitFor(() => {
      expect(getToastRegion()).toHaveTextContent("计划已停用，但 Windows 任务移除失败");
      expect(getToastRegion()).toHaveTextContent("schtasks 拒绝访问");
    });
  });

  it("edits existing schedules with real-time auto-save (debounced text, immediate toggle flush) and no save/cancel footer buttons", async () => {
    const schedule = makeSchedule({
      id: "s1",
      name: "每日计划",
      enabled: true,
      sync_to_windows: false,
    });
    seedStores({ schedules: [schedule] });
    renderWithProviders(<SchedulesSection />);

    fireEvent.click(screen.getAllByRole("button", { name: "编辑定时计划 每日计划" })[0]!);
    const dialog = await screen.findByRole("dialog", { name: /编辑定时计划/ });
    expect(within(dialog).queryByRole("button", { name: "保存计划" })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: "取消" })).not.toBeInTheDocument();
    expect(within(dialog).getByTestId("schedule-autosave-status")).toHaveTextContent("已实时保存");

    const nameInput = within(dialog).getByLabelText(/计划名称/);
    fireEvent.change(nameInput, { target: { value: "每日计划改" } });
    expect(apiMock.saveSchedule).not.toHaveBeenCalled();

    await waitFor(
      () => {
        expect(apiMock.saveSchedule).toHaveBeenCalledTimes(1);
      },
      { timeout: 1600 },
    );
    expect(apiMock.saveSchedule.mock.calls[0]?.[0]).toMatchObject({
      id: "s1",
      name: "每日计划改",
    });

    fireEvent.click(within(dialog).getByRole("switch", { name: "启用定时计划" }));
    await waitFor(() => {
      expect(apiMock.saveSchedule).toHaveBeenCalledTimes(2);
    });
    expect(apiMock.saveSchedule.mock.calls[1]?.[0]).toMatchObject({
      id: "s1",
      name: "每日计划改",
      enabled: false,
    });
  });

  it("rolls back an existing schedule draft and toasts when auto-save fails", async () => {
    const schedule = makeSchedule({
      id: "s1",
      name: "每日计划",
      enabled: true,
    });
    seedStores({ schedules: [schedule] });
    renderWithProviders(<SchedulesSection />);

    fireEvent.click(screen.getAllByRole("button", { name: "编辑定时计划 每日计划" })[0]!);
    const dialog = await screen.findByRole("dialog", { name: /编辑定时计划/ });

    apiMock.saveSchedule.mockRejectedValueOnce(new Error("网络异常"));
    const nameInput = within(dialog).getByLabelText(/计划名称/);
    fireEvent.change(nameInput, { target: { value: "异常修改" } });

    await waitFor(
      () => {
        expect(apiMock.saveSchedule).toHaveBeenCalledTimes(1);
      },
      { timeout: 1600 },
    );
    await waitFor(() => {
      expect(getToastRegion()).toHaveTextContent("保存定时计划失败");
      expect(getToastRegion()).toHaveTextContent("网络异常");
    });
    await waitFor(() => {
      expect(within(dialog).getByLabelText(/计划名称/)).toHaveValue("每日计划");
    });
  });

  it("guards existing-schedule auto-save with non-destructive validation and enforces fixed modal height", async () => {
    const schedule = makeSchedule({
      id: "s1",
      name: "间隔计划",
      schedule_mode: "interval",
      interval_minutes: 45,
    });
    seedStores({ schedules: [schedule] });
    renderWithProviders(<SchedulesSection />);

    fireEvent.click(screen.getAllByRole("button", { name: "编辑定时计划 间隔计划" })[0]!);
    const dialog = await screen.findByRole("dialog", { name: /编辑定时计划/ });
    expect(dialog.className).toContain("optical-dialog-fixed");

    const intervalInput = within(dialog).getByLabelText("间隔执行周期");
    fireEvent.change(intervalInput, { target: { value: "0" } });

    await waitFor(() => {
      expect(within(dialog).getByRole("alert")).toHaveTextContent(
        "间隔分钟数必须为不小于 1 的整数",
      );
    });
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(apiMock.saveSchedule).not.toHaveBeenCalled();
    expect(within(dialog).getByLabelText("间隔执行周期")).toHaveValue(0);
  });

  it("creates a weekly schedule via ScheduleEditorModal with normalized weekdays and time", async () => {
    seedStores({ schedules: [] });
    renderWithProviders(<SchedulesSection />);

    fireEvent.click(screen.getByRole("button", { name: "新建定时计划" }));

    const dialog = await screen.findByRole("dialog", { name: "新建定时计划" });

    fireEvent.change(within(dialog).getByLabelText(/计划名称/), {
      target: { value: "每周巡检" },
    });
    fireEvent.click(within(dialog).getByRole("tab", { name: "每周" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "周六" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "周日" }));
    const triggerTime = within(dialog).getByLabelText("触发时间");
    fireEvent.change(triggerTime, {
      target: { value: "06:15" },
    });
    fireEvent.blur(triggerTime);

    // New schedules never auto-save before the explicit create action.
    expect(apiMock.saveSchedule).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "创建计划" }));

    await waitFor(() => {
      expect(apiMock.saveSchedule).toHaveBeenCalledTimes(1);
    });
    const saved = apiMock.saveSchedule.mock.calls[0]?.[0] as ScheduleItem;
    expect(saved).toMatchObject({
      name: "每周巡检",
      schedule_mode: "weekly",
      weekdays: [0, 1, 2, 3, 4],
      daily_time: "06:15",
      target_type: "queue",
      target_id: "q1",
      enabled: true,
      sync_to_windows: false,
    });

    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "新建定时计划" })).not.toBeInTheDocument();
      expect(document.querySelector(".optical-dialog-layer")).toBeNull();
    });
  });

  it("creates an interval schedule via ScheduleEditorModal with normalized interval_minutes and time window", async () => {
    seedStores({ schedules: [] });
    renderWithProviders(<SchedulesSection />);

    fireEvent.click(screen.getByRole("button", { name: "新建定时计划" }));

    const dialog = await screen.findByRole("dialog", { name: "新建定时计划" });

    fireEvent.click(within(dialog).getByRole("tab", { name: "间隔循环" }));
    fireEvent.change(within(dialog).getByLabelText("间隔执行周期"), {
      target: { value: "3" },
    });
    fireEvent.click(within(dialog).getByRole("switch", { name: "限定触发时段" }));
    const startInput = within(dialog).getByLabelText("时段开始");
    fireEvent.change(startInput, {
      target: { value: "09:00" },
    });
    fireEvent.blur(startInput);
    const endInput = within(dialog).getByLabelText("时段结束");
    fireEvent.change(endInput, {
      target: { value: "21:30" },
    });
    fireEvent.blur(endInput);

    fireEvent.click(within(dialog).getByRole("button", { name: "创建计划" }));

    await waitFor(() => {
      expect(apiMock.saveSchedule).toHaveBeenCalledTimes(1);
    });
    const saved = apiMock.saveSchedule.mock.calls[0]?.[0] as ScheduleItem;
    expect(saved).toMatchObject({
      schedule_mode: "interval",
      interval_minutes: 180,
      interval_window_enabled: true,
      interval_window_start: "09:00",
      interval_window_end: "21:30",
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
  });

  it("clones a schedule with unique 副本 name, enabled: false (safety fix), and disabled Windows sync", async () => {
    const source = makeSchedule({
      id: "s1",
      name: "每日计划",
      enabled: true,
      sync_to_windows: true,
    });
    const existingCopy = makeSchedule({
      id: "s2",
      name: "每日计划 副本",
      enabled: false,
      sync_to_windows: false,
    });

    // Direct unit check on cloneScheduleItem helper as well.
    const unitClone = cloneScheduleItem(source, ["每日计划", "每日计划 副本"]);
    expect(unitClone.enabled).toBe(false);
    expect(unitClone.sync_to_windows).toBe(false);
    expect(unitClone.name).toBe("每日计划 副本 2");

    seedStores({ schedules: [source, existingCopy] });
    renderWithProviders(<SchedulesSection />);

    fireEvent.click(screen.getByRole("button", { name: "克隆定时计划 每日计划" }));

    await waitFor(() => {
      expect(apiMock.saveSchedule).toHaveBeenCalledTimes(1);
    });
    const clone = apiMock.saveSchedule.mock.calls[0]?.[0] as ScheduleItem;
    expect(clone).toMatchObject({
      name: "每日计划 副本 2",
      enabled: false,
      sync_to_windows: false,
      target_type: "queue",
      target_id: "q1",
      schedule_mode: "daily",
    });
    expect(clone.id).not.toBe("s1");
    expect(clone.id).not.toBe("s2");
  });

  it("opens ConfirmProvider on delete, calls deleteSchedule on confirm, and unmounts layer when closed", async () => {
    const schedule = makeSchedule({ id: "s1", name: "每日计划" });
    seedStores({ schedules: [schedule] });
    renderWithProviders(<SchedulesSection />);

    fireEvent.click(screen.getByRole("button", { name: "删除定时计划 每日计划" }));

    const dialog = await screen.findByRole("alertdialog", {
      name: "删除定时计划「每日计划」？",
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "删除计划" }));

    await waitFor(() => {
      expect(apiMock.deleteSchedule).toHaveBeenCalledWith("s1");
    });
    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
      expect(document.querySelector(".optical-dialog-layer")).toBeNull();
    });
  });
});

describe("formatScheduleSummary", () => {
  it("formats daily schedules with time fallback", () => {
    expect(formatScheduleSummary(makeSchedule({ schedule_mode: "daily", daily_time: "" }))).toBe(
      "每天 04:30",
    );
    expect(
      formatScheduleSummary(makeSchedule({ schedule_mode: "daily", daily_time: "06:05" })),
    ).toBe("每天 06:05");
  });

  it("formats weekly subsets, deduplicates/sorts weekdays, all 7 days, and empty selection", () => {
    expect(
      formatScheduleSummary(
        makeSchedule({
          schedule_mode: "weekly",
          weekdays: [],
          daily_time: "",
        }),
      ),
    ).toBe("每周 未选择 04:30");
    expect(
      formatScheduleSummary(
        makeSchedule({
          schedule_mode: "weekly",
          weekdays: [4, 0, 2, 2, 9, -1],
          daily_time: "07:15",
        }),
      ),
    ).toBe("每周 一、三、五 07:15");
    expect(
      formatScheduleSummary(
        makeSchedule({
          schedule_mode: "weekly",
          weekdays: [0, 1, 2, 3, 4, 5, 6],
          daily_time: "05:00",
        }),
      ),
    ).toBe("每周 每日 05:00");
  });

  it("formats interval schedules in minutes or hours with optional time window", () => {
    expect(
      formatScheduleSummary(
        makeSchedule({ schedule_mode: "interval", interval_minutes: 45 }),
      ),
    ).toBe("每 45 分钟");
    expect(
      formatScheduleSummary(
        makeSchedule({ schedule_mode: "interval", interval_minutes: 90 }),
      ),
    ).toBe("每 90 分钟");
    expect(
      formatScheduleSummary(
        makeSchedule({ schedule_mode: "interval", interval_minutes: 120 }),
      ),
    ).toBe("每 2 小时");
    expect(
      formatScheduleSummary(
        makeSchedule({ schedule_mode: "interval", interval_minutes: 0 }),
      ),
    ).toBe("每 4 小时");
    expect(
      formatScheduleSummary(
        makeSchedule({
          schedule_mode: "interval",
          interval_minutes: 120,
          interval_window_enabled: true,
          interval_window_start: "",
          interval_window_end: "",
        }),
      ),
    ).toBe("每 2 小时 (08:00–23:00)");
    expect(
      formatScheduleSummary(
        makeSchedule({
          schedule_mode: "interval",
          interval_minutes: 120,
          interval_window_enabled: true,
          interval_window_start: "09:00",
          interval_window_end: "21:30",
        }),
      ),
    ).toBe("每 2 小时 (09:00–21:30)");
  });

  it("formats monthly schedules with normalized days, last day, and fallback", () => {
    expect(
      formatScheduleSummary(
        makeSchedule({
          schedule_mode: "monthly",
          month_days: [15, 1, 1, 0, 32],
          monthly_last_day: true,
          daily_time: "04:30",
        }),
      ),
    ).toBe("每月 1日、15日、月末 04:30");
    expect(
      formatScheduleSummary(
        makeSchedule({
          schedule_mode: "monthly",
          month_days: [],
          monthly_last_day: true,
          daily_time: "23:45",
        }),
      ),
    ).toBe("每月 月末 23:45");
    expect(
      formatScheduleSummary(
        makeSchedule({
          schedule_mode: "monthly",
          month_days: [],
          monthly_last_day: false,
          daily_time: "",
        }),
      ),
    ).toBe("每月 1日 04:30");
  });

  it("formats once schedules with current-year short dates, other-year full dates, and unset fallback", () => {
    const currentYear = new Date().getFullYear();
    const otherYear = currentYear + 2;
    expect(
      formatScheduleSummary(
        makeSchedule({
          schedule_mode: "once",
          once_datetime: `${currentYear}-12-31 23:59`,
        }),
      ),
    ).toBe("单次 12-31 23:59");
    expect(
      formatScheduleSummary(
        makeSchedule({
          schedule_mode: "once",
          once_datetime: `${otherYear}-01-05 08:00`,
        }),
      ),
    ).toBe(`单次 ${otherYear}-01-05 08:00`);
    expect(
      formatScheduleSummary(
        makeSchedule({
          schedule_mode: "once",
          once_datetime: "",
        }),
      ),
    ).toBe("单次 未设置时间");
  });
});

describe("CockpitCard live timer & DashboardView running status", () => {
  it("ticks elapsed and idle timers locally when backend ticks pause and triggers stale runtime refresh", async () => {
    vi.useFakeTimers();
    try {
      seedStores();
      setToolStates({
        t1: {
          tool_id: "t1",
          tool_name: "MaaFgo 种树",
          run_kind: "task",
          pid: 9824,
          elapsed_seconds: 10,
          idle_seconds: 4,
          max_duration_seconds: 900,
          log_idle_limit_seconds: 480,
          game_alive: false,
          game_status_label: "离线",
        },
      });
      apiMock.apiGet.mockImplementation(async (path: unknown) => {
        const url = String(path);
        if (url.startsWith("/api/events/poll")) {
          return {
            running_tools: {
              t1: {
                tool_id: "t1",
                tool_name: "MaaFgo 种树",
                run_kind: "task",
                pid: 9824,
                elapsed_seconds: 21,
                idle_seconds: 1,
                max_duration_seconds: 900,
                log_idle_limit_seconds: 480,
              },
            },
          };
        }
        return seededPayload;
      });

      renderWithProviders(<CockpitCard />);
      expect(screen.getByText("10s / 15m 00s")).toBeInTheDocument();
      expect(screen.getByText("4s / 8m 00s")).toBeInTheDocument();

      await act(async () => {
        vi.advanceTimersByTime(5000);
      });
      expect(screen.getByText("15s / 15m 00s")).toBeInTheDocument();
      expect(screen.getByText("9s / 8m 00s")).toBeInTheDocument();

      await act(async () => {
        vi.advanceTimersByTime(4000);
      });
      expect(
        apiMock.apiGet.mock.calls.some(([path]) =>
          String(path).startsWith("/api/events/poll"),
        ),
      ).toBe(true);

      await act(async () => {
        setToolStates({
          t1: {
            tool_id: "t1",
            tool_name: "MaaFgo 种树",
            run_kind: "task",
            pid: 9824,
            elapsed_seconds: 25,
            idle_seconds: 2,
            max_duration_seconds: 900,
            log_idle_limit_seconds: 480,
          },
        });
      });
      expect(screen.getByText("25s / 15m 00s")).toBeInTheDocument();
      expect(screen.getByText("2s / 8m 00s")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows active status and task name on DashboardView when a scheduled or standalone task runs outside queue", () => {
    seedStores({ queue_state: { running: false } });
    setToolStates({
      t1: {
        tool_id: "t1",
        tool_name: "MaaFgo 种树",
        run_kind: "task",
        pid: 9824,
        elapsed_seconds: 30,
      },
    });

    renderWithProviders(<DashboardView />);
    expect(screen.queryByText("空闲待命")).not.toBeInTheDocument();
    expect(screen.getByText("正在执行")).toBeInTheDocument();
    const runningTile = screen.getByRole("button", { name: "运行中任务" });
    expect(within(runningTile).getByText("1")).toBeInTheDocument();
    expect(within(runningTile).getByText("MaaFgo 种树")).toBeInTheDocument();
    expect(within(runningTile).queryByText("当前无任务运行")).not.toBeInTheDocument();
  });
});
