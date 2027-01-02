import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
  buildMonthGridCells,
  buildYearHeatmapMatrix,
  formatCompactDuration,
  formatDateHeading,
  formatMonthHeading,
  pickDefaultSelectedDate,
  resolveDayIntensityLevel,
  resolveDayVerdict,
  resolveHistoryStatusMeta,
  shiftMonth,
} from "../lib/calendarUtils.js";
import { RunHistoryCalendar } from "../components/dashboard/RunHistoryCalendar.js";
import type {
  GameEntry,
  HistoryCalendarDay,
  HistoryCalendarResponse,
  HistoryCalendarYearResponse,
  HistoryQueryResponse,
} from "../api/types.js";
import * as apiClient from "../api/client.js";

describe("calendarUtils", () => {
  it("shifts months cleanly across year boundaries", () => {
    expect(shiftMonth("2026-01", -1)).toBe("2025-12");
    expect(shiftMonth("2026-12", 1)).toBe("2027-01");
    expect(formatMonthHeading("2026-12")).toBe("2026年 12月");
    expect(formatDateHeading("2026-12-28")).toBe("12月28日 · 周一");
  });

  it("resolves exact 4-state verdicts deterministically", () => {
    expect(resolveDayVerdict(null)).toBe("none");
    expect(
      resolveDayVerdict({
        date: "2026-12-01",
        total: 0,
        completed: 0,
        failed: 0,
        stuck: 0,
        terminated: 0,
        running: 0,
        abnormal: 0,
        total_duration_seconds: 0,
        unique_processes: 0,
      })
    ).toBe("none");
    expect(
      resolveDayVerdict({
        date: "2026-12-02",
        total: 3,
        completed: 3,
        failed: 0,
        stuck: 0,
        terminated: 0,
        running: 0,
        abnormal: 0,
        total_duration_seconds: 180,
        unique_processes: 2,
      })
    ).toBe("all_success");
    expect(
      resolveDayVerdict({
        date: "2026-12-03",
        total: 3,
        completed: 2,
        failed: 1,
        stuck: 0,
        terminated: 0,
        running: 0,
        abnormal: 1,
        total_duration_seconds: 180,
        unique_processes: 2,
      })
    ).toBe("partial");
    expect(
      resolveDayVerdict({
        date: "2026-12-04",
        total: 2,
        completed: 0,
        failed: 1,
        stuck: 1,
        terminated: 0,
        running: 0,
        abnormal: 2,
        total_duration_seconds: 60,
        unique_processes: 1,
      })
    ).toBe("all_failed");
    expect(resolveDayIntensityLevel(0, 10)).toBe(0);
    expect(resolveDayIntensityLevel(2, 10)).toBe(1);
    expect(resolveDayIntensityLevel(5, 10)).toBe(2);
    expect(resolveDayIntensityLevel(7, 10)).toBe(3);
    expect(resolveDayIntensityLevel(10, 10)).toBe(4);
  });

  it("builds Monday-first month grids with completed-only gradient by default and abnormal gradient in abnormal mode", () => {
    const dayMap = new Map<string, HistoryCalendarDay>([
      [
        "2026-12-27",
        {
          date: "2026-12-27",
          total: 4,
          completed: 0,
          failed: 4,
          stuck: 0,
          terminated: 0,
          running: 0,
          abnormal: 4,
          total_duration_seconds: 240,
          unique_processes: 1,
        },
      ],
      [
        "2026-12-28",
        {
          date: "2026-12-28",
          total: 3,
          completed: 2,
          failed: 1,
          stuck: 0,
          terminated: 0,
          running: 0,
          abnormal: 1,
          total_duration_seconds: 600,
          unique_processes: 2,
        },
      ],
    ]);
    const cells = buildMonthGridCells("2026-12", dayMap, "2026-12-28");
    expect(cells.length % 7).toBe(0);
    expect(cells[0].date).toBe("2026-11-30");
    expect(cells[0].inRange).toBe(false);
    expect(cells[1].date).toBe("2026-12-01");
    expect(cells[1].inRange).toBe(true);

    // 全部视图下，全失败日（completed=0）热力梯度为 0；成功日按 completed 计数
    const allFailedCell = cells.find((c) => c.date === "2026-12-27");
    expect(allFailedCell?.intensity).toBe(0);

    const todayCell = cells.find((c) => c.date === "2026-12-28");
    expect(todayCell?.isToday).toBe(true);
    expect(todayCell?.verdict).toBe("partial");
    expect(todayCell?.intensity).toBe(2);

    // 仅异常视图下，失败任务按 abnormal 计数点亮热力梯度
    const abnormalCells = buildMonthGridCells("2026-12", dayMap, "2026-12-28", "abnormal");
    expect(abnormalCells.find((c) => c.date === "2026-12-27")?.intensity).toBe(4);
    expect(abnormalCells.find((c) => c.date === "2026-12-28")?.intensity).toBe(1);

    const yearMatrix = buildYearHeatmapMatrix(2026, dayMap, "2026-12-28");
    expect(yearMatrix.weeks.length).toBeGreaterThanOrEqual(52);
    expect(yearMatrix.monthLabels.length).toBe(12);
    expect(yearMatrix.monthLabels[0].label).toBe("1月");
    expect(yearMatrix.monthLabels[11].label).toBe("12月");

    expect(
      pickDefaultSelectedDate("2026-12", Array.from(dayMap.values()), "2026-12-28")
    ).toBe("2026-12-28");
    expect(formatCompactDuration(3660)).toBe("1h 1m");
  });

  it("uses effective_status when resolving status metadata", () => {
    const meta = resolveHistoryStatusMeta({
      run_id: "r1",
      tool_name: "Demo",
      status: "running",
      effective_status: "terminated",
    });
    expect(meta.label).toBe("手动终止");
    expect(meta.tone).toBe("neutral");
  });
});

describe("RunHistoryCalendar component", () => {
  const sampleGames: GameEntry[] = [
    {
      id: "game_gi",
      name: "原神",
      platform: "pc",
    },
  ];

  const makeMonthResponse = (month: string): HistoryCalendarResponse => ({
    success: true,
    month,
    today: `${month}-15`,
    available_months: [month],
    summary: {
      total_runs: 4,
      active_days: 2,
      completed: 3,
      failed: 1,
      stuck: 0,
      terminated: 0,
      running: 0,
      abnormal: 1,
      success_rate: 75.0,
      total_duration_seconds: 1800,
      avg_daily_duration_seconds: 900,
      max_daily_runs: 3,
      longest_streak_days: 2,
      current_streak_days: 2,
    },
    days: [
      {
        date: `${month}-14`,
        total: 1,
        completed: 1,
        failed: 0,
        stuck: 0,
        terminated: 0,
        running: 0,
        abnormal: 0,
        total_duration_seconds: 300,
        unique_processes: 1,
      },
      {
        date: `${month}-15`,
        total: 3,
        completed: 2,
        failed: 1,
        stuck: 0,
        terminated: 0,
        running: 0,
        abnormal: 1,
        total_duration_seconds: 1500,
        unique_processes: 2,
      },
    ],
  });

  const makeYearResponse = (year: number): HistoryCalendarYearResponse => ({
    success: true,
    year,
    today: `${year}-12-15`,
    available_years: [year],
    summary: {
      total_runs: 12,
      active_days: 5,
      completed: 10,
      failed: 2,
      stuck: 0,
      terminated: 0,
      running: 0,
      abnormal: 2,
      success_rate: 83.3,
      total_duration_seconds: 7200,
      avg_daily_duration_seconds: 1440,
      max_daily_runs: 4,
      longest_streak_days: 4,
      current_streak_days: 2,
    },
    days: [
      {
        date: `${year}-10-08`,
        total: 2,
        completed: 2,
        failed: 0,
        stuck: 0,
        terminated: 0,
        running: 0,
        abnormal: 0,
        total_duration_seconds: 600,
        unique_processes: 1,
      },
    ],
  });

  const sampleDayResponse: HistoryQueryResponse = {
    success: true,
    date: "2026-12-15",
    total: 1,
    records: [
      {
        run_id: "run_abc1",
        tool_id: "proc_gi",
        tool_name: "原神日常",
        game_id: "game_gi",
        game_name: "原神",
        start_time: "2026-12-15 08:30:00",
        duration_seconds: 420,
        status: "failed",
        effective_status: "failed",
        exit_code: 1,
      },
    ],
  };

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date(2026, 11, 15, 12, 0, 0));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("supports month view with blended day table, year view hiding day detail, and drill-down", async () => {
    const calSpy = vi
      .spyOn(apiClient, "getHistoryCalendar")
      .mockImplementation(async (opts) =>
        makeMonthResponse(opts?.month || "2026-12")
      );
    const yearSpy = vi
      .spyOn(apiClient, "getHistoryCalendarYear")
      .mockImplementation(async (opts) =>
        makeYearResponse(opts?.year || 2026)
      );
    vi.spyOn(apiClient, "queryHistoryRecords").mockResolvedValue(
      sampleDayResponse
    );

    const onOpenHistory = vi.fn();
    const { container } = render(
      <RunHistoryCalendar
        games={sampleGames}
        toolMap={new Map()}
        refreshToken={0}
        onOpenHistory={onOpenHistory}
      />
    );

    await waitFor(() => {
      expect(screen.getByText("75.0%")).toBeTruthy();
    });

    // 校验所有内容切换区均接入原生 OpticalSlideView 转场容器
    expect(container.querySelectorAll(".optical-slide-stage").length).toBeGreaterThanOrEqual(3);

    // 月汇总中采用无背景框极简网格，无底部图例提示条；点击选中保留原生光效动画
    expect(screen.getByTestId("calendar-month-grid")).toBeTruthy();
    expect(screen.queryByText("无运行历史")).toBeNull();
    expect(screen.getByTestId("calendar-day-detail")).toBeTruthy();
    const activeCell = screen.getByTestId("calendar-cell-2026-12-15");
    fireEvent.click(activeCell);
    expect(activeCell.getAttribute("data-selected")).toBe("true");
    // 2026-12-15 completed=2, failed=1 -> 默认全部视图仅计成功次数（level=2）
    expect(activeCell.getAttribute("data-level")).toBe("2");
    expect(activeCell.className).toContain("optical-prism");
    expect(activeCell.className).toContain("optical-active-beam");
    expect(activeCell.getAttribute("title")).toBeNull();

    // 悬停月汇总色块复用 SSOT `.optical-popover` 玻璃浮层，移出后自动关闭
    fireEvent.mouseEnter(activeCell);
    const monthTooltip = screen.getByTestId("calendar-hover-tooltip");
    expect(monthTooltip.className).toContain("optical-popover");
    expect(monthTooltip.getAttribute("data-open")).toBe("true");
    expect(monthTooltip.textContent).toContain("12月15日");
    expect(monthTooltip.textContent).toContain("3 次");
    expect(monthTooltip.textContent).toContain("25m");
    fireEvent.mouseLeave(activeCell);
    expect(screen.queryByTestId("calendar-hover-tooltip")).toBeNull();

    const logRow = await screen.findByRole("button", {
      name: /查看 原神日常 运行日志/,
    });
    fireEvent.click(logRow);
    expect(onOpenHistory).toHaveBeenCalledWith("run_abc1");

    // 切换年汇总：显示 52-53 周扁平梯度矩阵，隐藏当日列表且无图例条
    fireEvent.click(screen.getByRole("tab", { name: "年汇总" }));
    await waitFor(() => {
      expect(yearSpy).toHaveBeenCalled();
      expect(screen.getByTestId("calendar-year-heatmap")).toBeTruthy();
    });
    expect(screen.queryByTestId("calendar-day-detail")).toBeNull();
    expect(screen.queryByText("全部成功")).toBeNull();
    expect(screen.getByText("83.3%")).toBeTruthy();

    // 悬停年汇总色块同样复用 SSOT `.optical-popover` 展示统计
    const yearCell = screen.getByTestId("calendar-year-cell-2026-10-08");
    expect(yearCell.getAttribute("data-level")).toBe("2");
    fireEvent.mouseEnter(yearCell);
    const yearTooltip = screen.getByTestId("calendar-hover-tooltip");
    expect(yearTooltip.className).toContain("optical-popover");
    expect(yearTooltip.textContent).toContain("10月8日");
    expect(yearTooltip.textContent).toContain("2 次");

    // 点击年汇总中的日期色块切回月汇总并加载该月
    fireEvent.click(yearCell);
    await waitFor(() => {
      expect(calSpy).toHaveBeenCalledWith(
        expect.objectContaining({ month: "2026-10" })
      );
      expect(screen.getByTestId("calendar-day-detail")).toBeTruthy();
    });
    expect(screen.queryByTestId("calendar-hover-tooltip")).toBeNull();

    // 整个日历视图高度定死 + 接入 OpticalCollapse 高度形变容器；月汇总区域支持抓住左右滑动切换月份
    expect(screen.getByTestId("run-history-calendar").className).toContain("lg:h-[596px]");
    expect(container.querySelector(".optical-collapse")).toBeTruthy();
    const workspace = screen.getByTestId("calendar-month-workspace");
    expect(workspace.className).toContain("lg:flex-1");
    expect(workspace.className).toContain("lg:grid-rows-[minmax(0,1fr)]");
    expect(screen.getByTestId("calendar-day-detail").className).toContain("min-h-0");

    const dispatchPointer = (
      target: Element,
      type: "pointerdown" | "pointermove" | "pointerup",
      clientX: number,
      clientY: number,
      pointerId: number
    ) => {
      const ev = new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        button: 0,
        clientX,
        clientY,
      });
      Object.defineProperty(ev, "pointerId", { value: pointerId });
      fireEvent(target, ev);
    };

    dispatchPointer(workspace, "pointerdown", 300, 120, 1);
    dispatchPointer(workspace, "pointermove", 210, 122, 1);
    dispatchPointer(workspace, "pointerup", 210, 122, 1);
    await waitFor(() => {
      expect(calSpy).toHaveBeenCalledWith(
        expect.objectContaining({ month: "2026-11" })
      );
    });

    const workspaceAfterLeft = screen.getByTestId("calendar-month-workspace");
    dispatchPointer(workspaceAfterLeft, "pointerdown", 200, 120, 2);
    dispatchPointer(workspaceAfterLeft, "pointermove", 295, 122, 2);
    dispatchPointer(workspaceAfterLeft, "pointerup", 295, 122, 2);
    await waitFor(() => {
      expect(screen.getByTestId("calendar-period-heading").textContent).toBe("2026年 10月");
    });
  });
});
