import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppStatePayload, ScheduleItem, SequenceStep } from "../api/types.js";
import { DashboardView } from "../components/dashboard/DashboardView.js";
import { PipelineSection } from "../components/dashboard/PipelineSection.js";
import { SchedulesSection } from "../components/dashboard/SchedulesSection.js";
import { formatScheduleSummary } from "../components/dashboard/dashboardConstants.js";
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

  return {
    ApiError,
    saveQueue: vi.fn(),
    startQueue: vi.fn(),
    stopActiveQueue: vi.fn(),
    saveSchedule: vi.fn(),
    deleteSchedule: vi.fn(),
    stopActiveSchedule: vi.fn(),
    triggerSchedule: vi.fn(),
    fetchHistoryLog: vi.fn(),
    openHistoryLogFile: vi.fn(),
    getGameIconUrl: vi.fn(),
    getToolIconUrl: vi.fn(),
  };
});

const storeMock = vi.hoisted(() => ({
  state: undefined as unknown as AppStatePayload,
  toast: vi.fn(),
  refreshState: vi.fn(async () => undefined),
}));

vi.mock("../api/client.js", () => ({
  ApiError: apiMock.ApiError,
  saveQueue: apiMock.saveQueue,
  startQueue: apiMock.startQueue,
  stopActiveQueue: apiMock.stopActiveQueue,
  saveSchedule: apiMock.saveSchedule,
  deleteSchedule: apiMock.deleteSchedule,
  stopActiveSchedule: apiMock.stopActiveSchedule,
  triggerSchedule: apiMock.triggerSchedule,
  fetchHistoryLog: apiMock.fetchHistoryLog,
  openHistoryLogFile: apiMock.openHistoryLogFile,
  getGameIconUrl: apiMock.getGameIconUrl,
  getToolIconUrl: apiMock.getToolIconUrl,
}));

vi.mock("../store/realtimeStore.js", () => ({
  useGabStore: () => ({
    state: storeMock.state,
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

const DEFAULT_TOOLS: NonNullable<AppStatePayload["config"]["tools"]> = [
  {
    id: "t1",
    name: "每日签到",
    game_id: "g1",
    adapter_id: "demo",
    execution_mode: "preset",
    args: "--daily",
  },
  {
    id: "t2",
    name: "素材采集",
    game_id: "g1",
    adapter_id: "demo",
    execution_mode: "custom",
    args: "--collect",
  },
];

function makeStep(
  overrides: Partial<SequenceStep> & Pick<SequenceStep, "step_id" | "tool_id">,
): SequenceStep {
  return {
    enabled: true,
    param_mode: "preset",
    override_args: "",
    use_gui_mode: false,
    wait_after_seconds: 10,
    ...overrides,
  };
}

const STEP_PRESET = makeStep({
  step_id: "step-1",
  tool_id: "t1",
  param_mode: "preset",
  override_args: "--ignored-because-preset",
  wait_after_seconds: 10,
});

const STEP_CUSTOM = makeStep({
  step_id: "step-2",
  tool_id: "t2",
  param_mode: "custom",
  override_args: "",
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
  tools?: AppStatePayload["config"]["tools"];
  queues?: AppStatePayload["config"]["queues"];
  schedules?: ScheduleItem[];
  queue_state?: AppStatePayload["queue_state"];
  history?: AppStatePayload["history"];
}

function makeState(options: StateOptions = {}): AppStatePayload {
  return {
    config: {
      games: [{ id: "g1", name: "测试游戏", platform: "pc" }],
      tools: options.tools ?? DEFAULT_TOOLS,
      queues: options.queues ?? [makeQueue()],
      schedules: (options.schedules ?? []) as unknown as AppStatePayload["config"]["schedules"],
      remote: { enabled: false },
      settings: { close_to_tray_behavior: "ask" },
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

function renderWithOptical(ui: ReactNode) {
  return render(
    <OpticalProvider defaults={OPTICAL_DEFAULTS} storageKey="gab-dashboard-test-optical">
      {ui}
    </OpticalProvider>,
  );
}

function stepOrder(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll<HTMLElement>("[data-step-id]")).map(
    (node) => node.dataset.stepId ?? "",
  );
}

beforeEach(() => {
  window.localStorage.clear();
  storeMock.state = makeState({ queues: [makeQueue()] });
  storeMock.toast.mockReset();

  storeMock.refreshState.mockReset();
  storeMock.refreshState.mockResolvedValue(undefined);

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

  apiMock.fetchHistoryLog.mockReset();
  apiMock.fetchHistoryLog.mockResolvedValue({
    success: true,
    run_id: "run-1",
    tool_name: "每日签到",
    status: "success",
    content: "每日签到日志内容",
  });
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

describe("PipelineSection + PipelineStepModal", () => {
  it("renders existing queue steps with tool names, mode badges, explicit empty args, and wait seconds", () => {
    storeMock.state = makeState({
      queues: [makeQueue([STEP_PRESET, STEP_CUSTOM])],
    });

    const { container } = renderWithOptical(<PipelineSection />);
    const rows = Array.from(container.querySelectorAll<HTMLElement>("[data-step-id]"));
    expect(rows.map((row) => row.dataset.stepId)).toEqual(["step-1", "step-2"]);

    const presetRow = rows[0]!;
    expect(within(presetRow).getByText("每日签到")).toBeInTheDocument();
    expect(within(presetRow).getByText("测试游戏")).toBeInTheDocument();
    expect(within(presetRow).getByText("卡片预设")).toBeInTheDocument();
    expect(within(presetRow).queryByText("独立覆写")).not.toBeInTheDocument();
    expect(within(presetRow).queryByText("--ignored-because-preset")).not.toBeInTheDocument();
    expect(within(presetRow).getByText("+10s")).toBeInTheDocument();

    const customRow = rows[1]!;
    expect(within(customRow).getByText("素材采集")).toBeInTheDocument();
    expect(within(customRow).getByText("独立覆写")).toBeInTheDocument();
    expect(within(customRow).getByText("<显式空参>")).toBeInTheDocument();
    expect(within(customRow).getByText("+25s")).toBeInTheDocument();

    expect(screen.queryByRole("button", { name: /上移步骤/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /下移步骤/ })).not.toBeInTheDocument();
  });

  it("adds a custom-mode step with explicit empty override_args and saves that exact step", async () => {
    storeMock.state = makeState({ queues: [makeQueue()] });
    renderWithOptical(<PipelineSection />);

    fireEvent.click(screen.getByRole("button", { name: "添加步骤" }));
    const dialog = await screen.findByRole("dialog", { name: "添加流水线步骤" });

    fireEvent.click(within(dialog).getByRole("radio", { name: "步骤独立覆写" }));
    expect(within(dialog).getByLabelText("自定义启动参数")).toHaveValue("");

    fireEvent.click(within(dialog).getByRole("button", { name: "确认添加" }));
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "添加流水线步骤" }),
      ).not.toBeInTheDocument();
    });

    expect(screen.getByText("独立覆写")).toBeInTheDocument();
    expect(screen.getByText("<显式空参>")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "保存编排" }));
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
    expect(savedStep).toMatchObject({
      tool_id: "t1",
      enabled: true,
      param_mode: "custom",
      override_args: "",
      use_gui_mode: false,
      wait_after_seconds: 10,
    });
    expect(savedStep.step_id.length).toBeGreaterThan(0);
    expect(savedStep.step_id).not.toBe("");
  });

  it("reorders via keyboard handle optimistically and saves the new step order", async () => {
    storeMock.state = makeState({
      queues: [makeQueue([STEP_PRESET, STEP_CUSTOM])],
    });
    const { container } = renderWithOptical(<PipelineSection />);

    const handles = container.querySelectorAll<HTMLButtonElement>(
      '[data-drag-handle="true"]',
    );
    expect(handles).toHaveLength(2);

    fireEvent.keyDown(handles[0]!, { key: "ArrowDown" });

    expect(stepOrder(container)).toEqual(["step-2", "step-1"]);
    expect(apiMock.saveQueue).toHaveBeenCalledTimes(1);

    const savedQueue = apiMock.saveQueue.mock.calls[0]?.[0] as {
      steps: SequenceStep[];
    };
    expect(savedQueue.steps.map((step) => step.step_id)).toEqual(["step-2", "step-1"]);

    await waitFor(() => {
      expect(storeMock.refreshState).toHaveBeenCalled();
    });
    expect(storeMock.toast).not.toHaveBeenCalledWith(
      expect.objectContaining({ title: "步骤排序保存失败" }),
    );
  });

  it("rolls back the optimistic order and toasts when reorder saveQueue rejects", async () => {
    apiMock.saveQueue.mockRejectedValueOnce(new Error("网络异常"));
    storeMock.state = makeState({
      queues: [makeQueue([STEP_PRESET, STEP_CUSTOM])],
    });
    const { container } = renderWithOptical(<PipelineSection />);

    const handles = container.querySelectorAll<HTMLButtonElement>(
      '[data-drag-handle="true"]',
    );
    fireEvent.keyDown(handles[1]!, { key: "Home" });

    expect(stepOrder(container)).toEqual(["step-2", "step-1"]);

    await waitFor(() => {
      expect(stepOrder(container)).toEqual(["step-1", "step-2"]);
    });
    await waitFor(() => {
      expect(storeMock.toast).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "error",
          title: "步骤排序保存失败",
          description: expect.stringContaining("网络异常"),
        }),
      );
    });
  });

  it("starts the active queue when clicking 立即执行", async () => {
    storeMock.state = makeState({
      queues: [makeQueue([STEP_PRESET])],
      queue_state: { running: false },
    });
    renderWithOptical(<PipelineSection />);

    fireEvent.click(screen.getByRole("button", { name: "立即执行" }));

    await waitFor(() => {
      expect(apiMock.startQueue).toHaveBeenCalledWith("q1");
    });
    await waitFor(() => {
      expect(storeMock.toast).toHaveBeenCalledWith(
        expect.objectContaining({ type: "success", title: "已启动自动化流水线" }),
      );
    });
  });

  it("renders 停止队列 while running and stops the active queue on click", async () => {
    storeMock.state = makeState({
      queues: [makeQueue([STEP_PRESET, STEP_CUSTOM])],
      queue_state: {
        running: true,
        queue_name: "默认队列",
        current_step_index: 0,
        total_steps: 2,
        current_tool_name: "每日签到",
      },
    });
    renderWithOptical(<PipelineSection />);

    expect(screen.queryByRole("button", { name: "立即执行" })).not.toBeInTheDocument();
    expect(screen.getByText("队列运行中")).toBeInTheDocument();
    expect(screen.getByText("1/2")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "停止队列" }));

    await waitFor(() => {
      expect(apiMock.stopActiveQueue).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(storeMock.toast).toHaveBeenCalledWith(
        expect.objectContaining({ type: "success", title: "已请求停止队列" }),
      );
    });
  });
});

describe("DashboardView · history table & centered log modal", () => {
  it("uses .optical-table rows without inline 查看日志 buttons and opens the centered log modal on row click", async () => {
    storeMock.state = makeState({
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

    const { container } = renderWithOptical(<DashboardView />);

    expect(container.querySelector("table.optical-table")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "查看日志" })).not.toBeInTheDocument();
    expect(screen.queryByText("查看日志")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /上移步骤/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /下移步骤/ })).not.toBeInTheDocument();

    const row = screen.getByRole("button", { name: "查看 每日签到 运行日志" });
    fireEvent.click(row);

    const dialog = await screen.findByRole("dialog", {
      name: /运行历史日志/,
    });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(within(dialog).getByRole("heading", { name: "每日签到" })).toBeInTheDocument();
    expect(within(dialog).queryByText("Run History Log")).not.toBeInTheDocument();
    expect(await within(dialog).findByText("每日签到日志内容")).toBeInTheDocument();
    expect(apiMock.fetchHistoryLog).toHaveBeenCalledWith("run-1");
  });
});

describe("SchedulesSection + ScheduleEditorModal", () => {
  it("renders existing schedules with formatted summaries, targets, and Windows sync badges", () => {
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
    storeMock.state = makeState({ schedules: [daily, weekly] });

    renderWithOptical(<SchedulesSection />);

    expect(screen.getByText("每日计划")).toBeInTheDocument();
    expect(screen.getByText("每天 04:30")).toBeInTheDocument();
    expect(screen.getByText("目标：默认队列")).toBeInTheDocument();
    expect(screen.getAllByText("Win 托管")).toHaveLength(2);
    expect(screen.queryByText("Windows 同步")).not.toBeInTheDocument();

    expect(screen.getByText("每周巡检")).toBeInTheDocument();
    expect(screen.getByText("每周 一、三 07:15")).toBeInTheDocument();
    expect(screen.getByText("目标：每日签到")).toBeInTheDocument();
    expect(
      screen.getByRole("switch", { name: "启用定时计划 每周巡检" })
    ).toHaveAttribute("aria-checked", "false");
    expect(
      screen.getByRole("switch", { name: "停用定时计划 每日计划" })
    ).toHaveAttribute("aria-checked", "true");

    fireEvent.click(screen.getByRole("button", { name: "展开定时计划 每日计划" }));
    const editForm = screen.getByRole("form", { name: /编辑定时计划 每日计划/ });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(within(editForm).getByLabelText("计划名称")).toHaveValue("每日计划");
  });

  it("toggles enabled state via saveSchedule and surfaces Windows sync warning toasts", async () => {
    const schedule = makeSchedule({
      id: "s1",
      name: "每日计划",
      enabled: true,
      sync_to_windows: true,
    });
    storeMock.state = makeState({ schedules: [schedule] });
    apiMock.saveSchedule.mockResolvedValueOnce({
      success: true,
      schedule: { ...schedule, enabled: false },
      windows_sync: { success: false, error: "schtasks 拒绝访问" },
    });

    renderWithOptical(<SchedulesSection />);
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
      expect(storeMock.toast).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "warning",
          title: "计划已停用，但 Windows 任务移除失败",
          description: "schtasks 拒绝访问",
        }),
      );
    });
  });

  it("creates a weekly schedule with normalized weekdays and time", async () => {
    storeMock.state = makeState({ schedules: [] });
    renderWithOptical(<SchedulesSection />);

    fireEvent.click(screen.getByRole("button", { name: "新建定时计划" }));

    const form = await screen.findByRole("form", { name: /编辑定时计划/ });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    fireEvent.change(within(form).getByLabelText("计划名称"), {
      target: { value: "每周巡检" },
    });
    fireEvent.click(within(form).getByRole("radio", { name: "每周" }));
    fireEvent.click(within(form).getByRole("button", { name: "周六" }));
    fireEvent.click(within(form).getByRole("button", { name: "周日" }));
    fireEvent.change(within(form).getByLabelText("触发时间"), {
      target: { value: "06:15" },
    });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    fireEvent.click(within(form).getByRole("button", { name: "保存计划" }));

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
      expect(screen.queryByRole("form", { name: /编辑定时计划/ })).not.toBeInTheDocument();
    });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("creates an interval schedule with normalized interval_minutes and time window", async () => {
    storeMock.state = makeState({ schedules: [] });
    renderWithOptical(<SchedulesSection />);

    fireEvent.click(screen.getByRole("button", { name: "新建定时计划" }));

    const form = await screen.findByRole("form", { name: /编辑定时计划/ });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    fireEvent.click(within(form).getByRole("radio", { name: "间隔循环" }));
    fireEvent.change(within(form).getByLabelText("间隔执行周期"), {
      target: { value: "3" },
    });
    fireEvent.click(within(form).getByRole("switch", { name: "限定触发时段" }));
    fireEvent.change(within(form).getByLabelText("时段开始"), {
      target: { value: "09:00" },
    });
    fireEvent.change(within(form).getByLabelText("时段结束"), {
      target: { value: "21:30" },
    });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    fireEvent.click(within(form).getByRole("button", { name: "保存计划" }));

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
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("clones a schedule with a unique 副本 name, preserved enabled state, and disabled Windows sync", async () => {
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
    storeMock.state = makeState({ schedules: [source, existingCopy] });
    renderWithOptical(<SchedulesSection />);

    fireEvent.click(screen.getByRole("button", { name: "克隆定时计划 每日计划" }));

    await waitFor(() => {
      expect(apiMock.saveSchedule).toHaveBeenCalledTimes(1);
    });
    const clone = apiMock.saveSchedule.mock.calls[0]?.[0] as ScheduleItem;
    expect(clone).toMatchObject({
      name: "每日计划 副本 2",
      enabled: true,
      sync_to_windows: false,
      target_type: "queue",
      target_id: "q1",
      schedule_mode: "daily",
    });
    expect(clone.id).not.toBe("s1");
    expect(clone.id).not.toBe("s2");
  });

  it("opens ConfirmDialog on delete and calls deleteSchedule after confirmation", async () => {
    const schedule = makeSchedule({ id: "s1", name: "每日计划" });
    storeMock.state = makeState({ schedules: [schedule] });
    renderWithOptical(<SchedulesSection />);

    fireEvent.click(screen.getByRole("button", { name: "删除定时计划 每日计划" }));

    const dialog = await screen.findByRole("dialog", {
      name: "删除定时计划「每日计划」？",
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "删除计划" }));

    await waitFor(() => {
      expect(apiMock.deleteSchedule).toHaveBeenCalledWith("s1");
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
    expect(
      formatScheduleSummary(
        makeSchedule({
          schedule_mode: "once",
          once_datetime: "2026-12-31 23:59",
        }),
      ),
    ).toBe("单次 12-31 23:59");
    expect(
      formatScheduleSummary(
        makeSchedule({
          schedule_mode: "once",
          once_datetime: "2029-01-05 08:00",
        }),
      ),
    ).toBe("单次 2029-01-05 08:00");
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
