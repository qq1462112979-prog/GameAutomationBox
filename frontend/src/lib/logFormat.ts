export type LogSeverity = "error" | "warn" | "ok" | "sys" | "plain";

/**
 * Classifies a GAB log line into a visual severity bucket.
 * Mirrors the legacy `classifyLogSeverity` rules in `gab/web/js/shared/formatters.js`.
 */
export function classifyLogSeverity(line: string): LogSeverity {
  const text = String(line ?? "");
  const low = text.toLowerCase();

  if (
    low.includes("error") ||
    low.includes("exception") ||
    low.includes("traceback") ||
    text.includes("失败") ||
    text.includes("异常") ||
    text.includes("错误") ||
    text.includes("闪退") ||
    text.includes("卡死")
  ) {
    return "error";
  }

  if (
    low.includes("warn") ||
    text.includes("警告") ||
    text.includes("超时") ||
    text.includes("重试")
  ) {
    return "warn";
  }

  if (
    text.includes("成功") ||
    text.includes("完成") ||
    /\b(done|ok)\b/i.test(text)
  ) {
    return "ok";
  }

  if (
    text.includes("[GAB系统]") ||
    text.includes("[调度]") ||
    low.includes("[watchdog]") ||
    low.includes("[watchdog ")
  ) {
    return "sys";
  }

  return "plain";
}

/** Matches a log line against the terminal channel filter (`all`, `__gab__`, or tool name). */
export function matchesLogFilter(line: string, filter: string): boolean {
  if (!filter || filter === "all") return true;
  const text = String(line ?? "");
  const low = text.toLowerCase();

  if (filter === "__gab__") {
    return (
      low.includes("[gab") ||
      text.includes("[调度") ||
      low.includes("[watchdog") ||
      text.includes("[系统")
    );
  }

  return low.includes(`[${filter.toLowerCase()}]`);
}

/** Formats seconds as compact duration text: `42s`, `3m 12s`, `1h 04m`. */
export function formatDuration(seconds?: number): string {
  if (seconds === undefined || seconds === null || !Number.isFinite(seconds)) {
    return "0s";
  }
  const total = Math.max(0, Math.floor(seconds));
  if (total < 60) {
    return `${total}s`;
  }
  const minutes = Math.floor(total / 60);
  const remSeconds = total % 60;
  if (total < 3600) {
    return `${minutes}m ${String(remSeconds).padStart(2, "0")}s`;
  }
  const hours = Math.floor(total / 3600);
  const remMinutes = Math.floor((total % 3600) / 60);
  return `${hours}h ${String(remMinutes).padStart(2, "0")}m`;
}

/** Formats a memory footprint in MB as `NN MB` or `X.XX GB`. */
export function formatMemoryMb(mb?: number): string {
  if (mb === undefined || mb === null || !Number.isFinite(mb)) {
    return "0 MB";
  }
  const value = Math.max(0, mb);
  if (value >= 1024) {
    return `${(value / 1024).toFixed(2)} GB`;
  }
  return `${Math.round(value)} MB`;
}
