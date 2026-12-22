import { describe, expect, it } from "vitest";
import {
  classifyLogSeverity,
  formatDuration,
  formatMemoryMb,
  matchesLogFilter,
} from "../lib/logFormat.js";

describe("classifyLogSeverity", () => {
  it("classifies error keywords in English and Chinese", () => {
    expect(classifyLogSeverity("ERROR: failed to start")).toBe("error");
    expect(classifyLogSeverity("java.lang.Exception: boom")).toBe("error");
    expect(classifyLogSeverity("Traceback (most recent call last):")).toBe("error");
    expect(classifyLogSeverity("任务执行失败")).toBe("error");
    expect(classifyLogSeverity("检测到异常状态")).toBe("error");
    expect(classifyLogSeverity("配置错误")).toBe("error");
    expect(classifyLogSeverity("游戏闪退")).toBe("error");
    expect(classifyLogSeverity("进程卡死")).toBe("error");
  });

  it("classifies warning keywords in English and Chinese", () => {
    expect(classifyLogSeverity("WARN queue is busy")).toBe("warn");
    expect(classifyLogSeverity("warning: retrying later")).toBe("warn");
    expect(classifyLogSeverity("警告：资源不足")).toBe("warn");
    expect(classifyLogSeverity("请求超时")).toBe("warn");
    expect(classifyLogSeverity("第 2 次重试")).toBe("warn");
  });

  it("classifies success lines including word-bounded done/ok", () => {
    expect(classifyLogSeverity("启动成功")).toBe("ok");
    expect(classifyLogSeverity("流程完成")).toBe("ok");
    expect(classifyLogSeverity("All done")).toBe("ok");
    expect(classifyLogSeverity("OK")).toBe("ok");
    expect(classifyLogSeverity("step is DONE")).toBe("ok");
  });

  it("classifies GAB system, scheduler, and watchdog bracket prefixes as sys", () => {
    expect(classifyLogSeverity("[GAB系统] 心跳检测")).toBe("sys");
    expect(classifyLogSeverity("[调度] 队列轮转")).toBe("sys");
    expect(classifyLogSeverity("[Watchdog] 进程巡检")).toBe("sys");
    expect(classifyLogSeverity("[watchdog probe] alive")).toBe("sys");
  });

  it("falls back to plain and preserves severity precedence", () => {
    expect(classifyLogSeverity("hello world")).toBe("plain");
    expect(classifyLogSeverity("[ToolA] stdout line")).toBe("plain");
    expect(classifyLogSeverity("token refreshed")).toBe("plain");
    expect(classifyLogSeverity("monkey business")).toBe("plain");
    expect(classifyLogSeverity("")).toBe("plain");

    expect(classifyLogSeverity("WARN: error ignored")).toBe("error");
    expect(classifyLogSeverity("系统错误 warning")).toBe("error");
    expect(classifyLogSeverity("[GAB系统] 初始化完成")).toBe("ok");
  });
});

describe("matchesLogFilter", () => {
  it("matches every line for all or an empty filter", () => {
    expect(matchesLogFilter("anything", "all")).toBe(true);
    expect(matchesLogFilter("[ToolA] line", "all")).toBe(true);
    expect(matchesLogFilter("anything", "")).toBe(true);
  });

  it("matches GAB-owned channels for __gab__", () => {
    expect(matchesLogFilter("[GAB系统] boot", "__gab__")).toBe(true);
    expect(matchesLogFilter("[GAB] boot", "__gab__")).toBe(true);
    expect(matchesLogFilter("[调度] step", "__gab__")).toBe(true);
    expect(matchesLogFilter("[Watchdog] tick", "__gab__")).toBe(true);
    expect(matchesLogFilter("[系统] event", "__gab__")).toBe(true);

    expect(matchesLogFilter("[ToolA] line", "__gab__")).toBe(false);
    expect(matchesLogFilter("GAB system without brackets", "__gab__")).toBe(false);
  });

  it("matches specific tool names case-insensitively with exact bracket boundaries", () => {
    expect(matchesLogFilter("[ToolA] hello", "toola")).toBe(true);
    expect(matchesLogFilter("[TOOLA] hello", "ToolA")).toBe(true);
    expect(matchesLogFilter("[toola] hello", "TOOLA")).toBe(true);
    expect(matchesLogFilter("[微信] 启动", "微信")).toBe(true);

    expect(matchesLogFilter("[ToolAB] hello", "toola")).toBe(false);
    expect(matchesLogFilter("ToolA hello", "toola")).toBe(false);
    expect(matchesLogFilter("[ToolB] hello", "toola")).toBe(false);
  });
});

describe("formatDuration", () => {
  it("returns 0s for missing, non-finite, zero, and negative inputs", () => {
    expect(formatDuration(undefined)).toBe("0s");
    expect(formatDuration(Number.NaN)).toBe("0s");
    expect(formatDuration(Number.POSITIVE_INFINITY)).toBe("0s");
    expect(formatDuration(Number.NEGATIVE_INFINITY)).toBe("0s");
    expect(formatDuration(0)).toBe("0s");
    expect(formatDuration(-15)).toBe("0s");
  });

  it("formats seconds below one minute", () => {
    expect(formatDuration(1)).toBe("1s");
    expect(formatDuration(42)).toBe("42s");
    expect(formatDuration(42.9)).toBe("42s");
    expect(formatDuration(59.9)).toBe("59s");
  });

  it("formats minutes with zero-padded remaining seconds", () => {
    expect(formatDuration(60)).toBe("1m 00s");
    expect(formatDuration(125)).toBe("2m 05s");
    expect(formatDuration(192)).toBe("3m 12s");
    expect(formatDuration(3599)).toBe("59m 59s");
  });

  it("formats hours with zero-padded remaining minutes", () => {
    expect(formatDuration(3600)).toBe("1h 00m");
    expect(formatDuration(3660)).toBe("1h 01m");
    expect(formatDuration(3840)).toBe("1h 04m");
    expect(formatDuration(7325)).toBe("2h 02m");
    expect(formatDuration(86400)).toBe("24h 00m");
  });
});

describe("formatMemoryMb", () => {
  it("returns 0 MB for missing, non-finite, zero, and negative values", () => {
    expect(formatMemoryMb(undefined)).toBe("0 MB");
    expect(formatMemoryMb(Number.NaN)).toBe("0 MB");
    expect(formatMemoryMb(Number.POSITIVE_INFINITY)).toBe("0 MB");
    expect(formatMemoryMb(0)).toBe("0 MB");
    expect(formatMemoryMb(-128)).toBe("0 MB");
  });

  it("rounds MB values below 1024", () => {
    expect(formatMemoryMb(1)).toBe("1 MB");
    expect(formatMemoryMb(512)).toBe("512 MB");
    expect(formatMemoryMb(512.6)).toBe("513 MB");
    expect(formatMemoryMb(1023.4)).toBe("1023 MB");
    expect(formatMemoryMb(1023.9)).toBe("1024 MB");
  });

  it("formats values at or above 1024 MB as GB with two decimals", () => {
    expect(formatMemoryMb(1024)).toBe("1.00 GB");
    expect(formatMemoryMb(1536)).toBe("1.50 GB");
    expect(formatMemoryMb(2048)).toBe("2.00 GB");
    expect(formatMemoryMb(2560)).toBe("2.50 GB");
  });
});
