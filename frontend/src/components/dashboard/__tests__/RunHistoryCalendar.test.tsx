import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RunHistoryCalendar } from "../RunHistoryCalendar.js";
import type {
  GameEntry,
  HistoryCalendarResponse,
  HistoryQueryResponse,
} from "../../../api/types.js";
import * as apiClient from "../../../api/client.js";

const sampleGames: GameEntry[] = [
  { id: "game_gi", name: "原神", platform: "pc" },
];

function makeMonthResponse(month: string): HistoryCalendarResponse {
  return {
    success: true,
    month,
    today: `${month}-15`,
    available_months: [month],
    summary: {
      total_runs: 1,
      active_days: 1,
      completed: 1,
      failed: 0,
      stuck: 0,
      terminated: 0,
      running: 0,
      abnormal: 0,
      success_rate: 100,
      total_duration_seconds: 300,
      avg_daily_duration_seconds: 300,
      max_daily_runs: 1,
      longest_streak_days: 1,
      current_streak_days: 1,
    },
    days: [
      {
        date: `${month}-15`,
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
    ],
  };
}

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
      status: "completed",
      effective_status: "completed",
      exit_code: 0,
    },
  ],
};

describe("RunHistoryCalendar compact mode scroll behavior", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(apiClient, "getHistoryCalendar").mockImplementation(async (opts) =>
      makeMonthResponse(opts?.month || "2026-12")
    );
    vi.spyOn(apiClient, "queryHistoryRecords").mockResolvedValue(sampleDayResponse);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("does not trap vertical page scroll in compact day detail", async () => {
    render(
      <RunHistoryCalendar
        games={sampleGames}
        toolMap={new Map()}
        refreshToken={0}
        onOpenHistory={vi.fn()}
        compact
      />
    );

    const activeCell = await waitFor(() => {
      const cell = document.querySelector<HTMLButtonElement>(
        '[data-testid="calendar-month-grid"] [data-in-range="true"]'
      );
      if (!cell) throw new Error("calendar cell not ready");
      return cell;
    });
    fireEvent.click(activeCell);

    await screen.findByRole("listitem", { name: /查看 原神日常 运行日志/ });

    const dayDetail = screen.getByTestId("calendar-day-detail");
    expect(dayDetail.className).not.toContain("h-[288px]");
    expect(dayDetail.className).not.toContain("overflow-y-auto");
    expect(dayDetail.querySelector(".overflow-y-auto")).toBeNull();
    expect(dayDetail.querySelector(".overscroll-contain")).toBeNull();

    const workspace = screen.getByTestId("calendar-month-workspace");
    expect(workspace.style.touchAction).toBe("pan-y");
  });

  it("keeps desktop non-compact day detail fixed-height scroll container intact", async () => {
    render(
      <RunHistoryCalendar
        games={sampleGames}
        toolMap={new Map()}
        refreshToken={0}
        onOpenHistory={vi.fn()}
      />
    );

    const activeCell = await waitFor(() => {
      const cell = document.querySelector<HTMLButtonElement>(
        '[data-testid="calendar-month-grid"] [data-in-range="true"]'
      );
      if (!cell) throw new Error("calendar cell not ready");
      return cell;
    });
    fireEvent.click(activeCell);
    await screen.findByRole("button", { name: /查看 原神日常 运行日志/ });

    const dayDetail = screen.getByTestId("calendar-day-detail");
    expect(dayDetail.className).toContain("h-[320px]");
    expect(dayDetail.querySelector(".overflow-y-auto")).not.toBeNull();
    const workspace = screen.getByTestId("calendar-month-workspace");
    expect(workspace.style.touchAction || "").toBe("");
  });
});
