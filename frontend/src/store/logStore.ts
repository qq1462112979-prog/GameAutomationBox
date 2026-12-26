import { useCallback, useMemo, useRef, useSyncExternalStore } from "react";
import {
  classifyLogSeverity,
  matchesLogFilter,
  type LogSeverity,
} from "../lib/logFormat.js";
import type { EqualityFn, StoreListener } from "./configStore.js";

export type LogLevel = LogSeverity;

export interface LogEntry {
  /** Strictly monotonically increasing unique ID (never array index). */
  readonly lineId: number;
  readonly timestamp: string;
  readonly source: string;
  readonly toolId: string | null;
  readonly level: LogLevel;
  readonly raw: string;
  /** ANSI escape codes stripped once at ingest time (never in render). */
  readonly text: string;
}

export type LogIngestInput =
  | string
  | {
      line?: string;
      text?: string;
      message?: string;
      raw?: string;
      tool_id?: string | null;
      toolId?: string | null;
      source?: string | null;
      timestamp?: string | null;
      ts?: string | number | null;
      level?: string | null;
    };

export interface LogStoreState {
  readonly entries: readonly LogEntry[];
  readonly version: number;
  readonly maxLines: number;
  readonly droppedCount: number;
  readonly totalIngested: number;
}

const DEFAULT_MAX_LOG_LINES = 2000;
const MIN_MAX_LOG_LINES = 10;
const MAX_MAX_LOG_LINES = 20000;
const FALLBACK_FRAME_MS = 16;

// Matches CSI, OSC, and 2-byte ANSI escape sequences cleanly in one pass.
const ANSI_ESCAPE_RE =
  // eslint-disable-next-line no-control-regex
  /\u001B(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001B]*(?:\u0007|\u001B\\)|[@-Z\\-_])/g;

const LEADING_TIME_RE = /^\[?(\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?|\d{2}:\d{2}:\d{2}(?:\.\d+)?)\]?\s*/;
const BRACKET_TAG_RE = /\[([^\[\]]{1,48})\]/;

/** Strips ANSI terminal escape codes once at ingest time. */
export function stripAnsi(input: string): string {
  if (!input) return "";
  if (!input.includes("\u001B")) return input;
  return input.replace(ANSI_ESCAPE_RE, "");
}

function normalizeLevel(value: unknown, cleanText: string): LogLevel {
  if (typeof value === "string") {
    const low = value.trim().toLowerCase();
    if (low === "error" || low === "err" || low === "fatal" || low === "critical") {
      return "error";
    }
    if (low === "warn" || low === "warning") return "warn";
    if (low === "ok" || low === "success") return "ok";
    if (low === "sys" || low === "system") return "sys";
    if (low === "plain" || low === "info" || low === "debug") {
      return classifyLogSeverity(cleanText);
    }
  }
  return classifyLogSeverity(cleanText);
}

function parseMetadataFromText(cleanText: string): {
  timestamp: string;
  source: string;
} {
  let rest = cleanText;
  let timestamp = "";

  const timeMatch = LEADING_TIME_RE.exec(rest);
  if (timeMatch) {
    timestamp = timeMatch[1] ?? "";
    rest = rest.slice(timeMatch[0].length);
  }

  let source = "";
  const tagMatch = BRACKET_TAG_RE.exec(rest);
  if (tagMatch) {
    source = (tagMatch[1] ?? "").trim();
  }

  return { timestamp, source };
}

function normalizeMaxLines(limit: number): number {
  if (!Number.isFinite(limit)) return DEFAULT_MAX_LOG_LINES;
  return Math.min(
    MAX_MAX_LOG_LINES,
    Math.max(MIN_MAX_LOG_LINES, Math.trunc(limit)),
  );
}

/**
 * Defensively extracts log items from any `log_batch` WS payload shape:
 * supports top-level `items` / `entries` / `logs` / `lines`, nested `data.*`,
 * or direct arrays.
 */
function applyBatchDefaults(
  items: unknown[],
  defaultToolId?: string,
  defaultTimestamp?: string,
): LogIngestInput[] {
  if (!defaultToolId && !defaultTimestamp) {
    return items as LogIngestInput[];
  }
  return items.map((item): LogIngestInput => {
    if (typeof item === "string") {
      return {
        line: item,
        tool_id: defaultToolId,
        timestamp: defaultTimestamp,
      };
    }
    if (item && typeof item === "object") {
      const rec = item as Record<string, unknown>;
      return {
        ...(rec as Exclude<LogIngestInput, string>),
        tool_id:
          typeof rec.tool_id === "string"
            ? rec.tool_id
            : typeof rec.toolId === "string"
              ? rec.toolId
              : defaultToolId,
        timestamp:
          typeof rec.timestamp === "string"
            ? rec.timestamp
            : defaultTimestamp,
      };
    }
    return item as LogIngestInput;
  });
}

export function extractLogBatchItems(payload: unknown): LogIngestInput[] {
  if (Array.isArray(payload)) {
    return payload as LogIngestInput[];
  }
  if (!payload || typeof payload !== "object") {
    return [];
  }
  const rec = payload as Record<string, unknown>;
  const outerToolId =
    typeof rec.tool_id === "string"
      ? rec.tool_id
      : typeof rec.toolId === "string"
        ? rec.toolId
        : undefined;
  const outerTs =
    typeof rec.timestamp === "string" ? rec.timestamp : undefined;

  const topCandidates: unknown[] = [rec.items, rec.entries, rec.logs, rec.lines];
  for (const candidate of topCandidates) {
    if (Array.isArray(candidate)) {
      return applyBatchDefaults(candidate, outerToolId, outerTs);
    }
  }

  const data = rec.data;
  if (Array.isArray(data)) {
    return applyBatchDefaults(data, outerToolId, outerTs);
  }
  if (data && typeof data === "object") {
    const nested = data as Record<string, unknown>;
    const innerToolId =
      typeof nested.tool_id === "string"
        ? nested.tool_id
        : typeof nested.toolId === "string"
          ? nested.toolId
          : outerToolId;
    const innerTs =
      typeof nested.timestamp === "string" ? nested.timestamp : outerTs;
    const nestedCandidates: unknown[] = [
      nested.items,
      nested.entries,
      nested.logs,
      nested.lines,
    ];
    for (const candidate of nestedCandidates) {
      if (Array.isArray(candidate)) {
        return applyBatchDefaults(candidate, innerToolId, innerTs);
      }
    }
  }
  return [];
}

// ---------------------------------------------------------------------------
// Internal Ring Buffer + rAF Batching Engine
// ---------------------------------------------------------------------------

let nextLineId = 1;
let maxLines = DEFAULT_MAX_LOG_LINES;
let ringBuffer: Array<LogEntry | undefined> = new Array<LogEntry | undefined>(
  maxLines,
);
let ringHead = 0;
let ringSize = 0;
let droppedCount = 0;
let totalIngested = 0;
let version = 0;

let pendingQueue: LogEntry[] = [];
let scheduledHandle: number | ReturnType<typeof setTimeout> | null = null;
let scheduledViaRaf = false;

let snapshot: LogStoreState = {
  entries: [],
  version: 0,
  maxLines,
  droppedCount: 0,
  totalIngested: 0,
};

const listeners = new Set<StoreListener>();

function emit(): void {
  for (const listener of Array.from(listeners)) {
    listener();
  }
}

function createLogEntry(input: LogIngestInput): LogEntry | null {
  let raw = "";
  let explicitToolId: string | null = null;
  let explicitSource = "";
  let explicitTimestamp = "";
  let explicitLevel: unknown = undefined;

  if (typeof input === "string") {
    raw = input;
  } else if (input && typeof input === "object") {
    if (typeof input.line === "string") {
      raw = input.line;
    } else if (typeof input.raw === "string") {
      raw = input.raw;
    } else if (typeof input.text === "string") {
      raw = input.text;
    } else if (typeof input.message === "string") {
      raw = input.message;
    } else {
      return null;
    }
    const rawToolId = input.tool_id ?? input.toolId;
    if (typeof rawToolId === "string" && rawToolId.trim().length > 0) {
      explicitToolId = rawToolId.trim();
    }
    if (typeof input.source === "string" && input.source.trim().length > 0) {
      explicitSource = input.source.trim();
    }
    if (typeof input.timestamp === "string" && input.timestamp.trim().length > 0) {
      explicitTimestamp = input.timestamp.trim();
    } else if (typeof input.ts === "number" && Number.isFinite(input.ts)) {
      explicitTimestamp = new Date(input.ts).toISOString();
    } else if (typeof input.ts === "string" && input.ts.trim().length > 0) {
      explicitTimestamp = input.ts.trim();
    }
    explicitLevel = input.level;
  } else {
    return null;
  }

  const text = stripAnsi(raw);
  const parsed = parseMetadataFromText(text);
  const level = normalizeLevel(explicitLevel, text);

  return {
    lineId: nextLineId++,
    timestamp: explicitTimestamp || parsed.timestamp,
    source: explicitSource || parsed.source || explicitToolId || "",
    toolId: explicitToolId,
    level,
    raw,
    text,
  };
}

function pushIntoRing(entry: LogEntry): void {
  if (ringSize < maxLines) {
    const writeIndex = (ringHead + ringSize) % maxLines;
    ringBuffer[writeIndex] = entry;
    ringSize += 1;
  } else {
    ringBuffer[ringHead] = entry;
    ringHead = (ringHead + 1) % maxLines;
    droppedCount += 1;
  }
  totalIngested += 1;
}

function materializeRing(): LogEntry[] {
  if (ringSize === 0) return [];
  const result = new Array<LogEntry>(ringSize);
  for (let i = 0; i < ringSize; i += 1) {
    result[i] = ringBuffer[(ringHead + i) % maxLines] as LogEntry;
  }
  return result;
}

function rebuildSnapshotAndEmit(): void {
  version += 1;
  snapshot = {
    entries: materializeRing(),
    version,
    maxLines,
    droppedCount,
    totalIngested,
  };
  emit();
}

function cancelScheduledFlush(): void {
  if (scheduledHandle === null) return;
  if (scheduledViaRaf && typeof cancelAnimationFrame === "function") {
    cancelAnimationFrame(scheduledHandle as number);
  } else {
    clearTimeout(scheduledHandle as ReturnType<typeof setTimeout>);
  }
  scheduledHandle = null;
  scheduledViaRaf = false;
}

function scheduleFlush(): void {
  if (scheduledHandle !== null) return;
  if (typeof requestAnimationFrame === "function") {
    scheduledViaRaf = true;
    scheduledHandle = requestAnimationFrame(() => {
      scheduledHandle = null;
      scheduledViaRaf = false;
      flushLogs();
    });
  } else {
    scheduledViaRaf = false;
    scheduledHandle = setTimeout(() => {
      scheduledHandle = null;
      scheduledViaRaf = false;
      flushLogs();
    }, FALLBACK_FRAME_MS);
  }
}

export function flushLogs(): void {
  cancelScheduledFlush();
  if (pendingQueue.length === 0) return;

  const batch = pendingQueue;
  pendingQueue = [];

  // If incoming batch itself exceeds maxLines, skip allocating evictions for dropped prefix
  // while accurately accounting for droppedCount & totalIngested.
  if (batch.length >= maxLines) {
    const overflowFromRing = ringSize;
    const overflowFromBatch = batch.length - maxLines;
    droppedCount += overflowFromRing + overflowFromBatch;
    totalIngested += batch.length;

    ringBuffer = new Array<LogEntry | undefined>(maxLines);
    ringHead = 0;
    ringSize = maxLines;
    for (let i = 0; i < maxLines; i += 1) {
      ringBuffer[i] = batch[overflowFromBatch + i];
    }
  } else {
    for (let i = 0; i < batch.length; i += 1) {
      pushIntoRing(batch[i]!);
    }
  }

  rebuildSnapshotAndEmit();
}

export function appendLog(input: LogIngestInput): void {
  const entry = createLogEntry(input);
  if (!entry) return;
  pendingQueue.push(entry);
  scheduleFlush();
}

export function appendLogBatch(inputs: readonly LogIngestInput[]): void {
  if (!Array.isArray(inputs) || inputs.length === 0) return;
  let added = false;
  for (let i = 0; i < inputs.length; i += 1) {
    const entry = createLogEntry(inputs[i]!);
    if (entry) {
      pendingQueue.push(entry);
      added = true;
    }
  }
  if (added) {
    scheduleFlush();
  }
}

export function replaceLogs(inputs: readonly LogIngestInput[]): void {
  cancelScheduledFlush();
  pendingQueue = [];
  ringBuffer = new Array<LogEntry | undefined>(maxLines);
  ringHead = 0;
  ringSize = 0;

  if (Array.isArray(inputs) && inputs.length > 0) {
    const startIdx = Math.max(0, inputs.length - maxLines);
    if (startIdx > 0) {
      droppedCount += startIdx;
      totalIngested += startIdx;
    }
    for (let i = startIdx; i < inputs.length; i += 1) {
      const entry = createLogEntry(inputs[i]!);
      if (entry) {
        pushIntoRing(entry);
      }
    }
  }

  rebuildSnapshotAndEmit();
}

export function clearLogs(): void {
  cancelScheduledFlush();
  pendingQueue = [];
  ringBuffer = new Array<LogEntry | undefined>(maxLines);
  ringHead = 0;
  ringSize = 0;
  // NOTE: `nextLineId` is intentionally NOT reset on clearLogs so React keys
  // remain globally monotonic across clear/re-append cycles.
  rebuildSnapshotAndEmit();
}

export function setMaxLogLines(limit: number): void {
  const nextLimit = normalizeMaxLines(limit);
  if (nextLimit === maxLines) return;

  // Preserve the latest entries up to nextLimit.
  const current = materializeRing();
  const pending = pendingQueue;
  pendingQueue = [];
  cancelScheduledFlush();

  maxLines = nextLimit;
  ringBuffer = new Array<LogEntry | undefined>(maxLines);
  ringHead = 0;
  ringSize = 0;

  const combined =
    pending.length > 0 ? [...current, ...pending] : current;
  const startIdx = Math.max(0, combined.length - maxLines);
  if (startIdx > 0) {
    droppedCount += startIdx;
  }
  for (let i = startIdx; i < combined.length; i += 1) {
    const entry = combined[i]!;
    ringBuffer[ringSize] = entry;
    ringSize += 1;
  }
  if (pending.length > 0) {
    totalIngested += pending.length;
  }

  rebuildSnapshotAndEmit();
}

export function getLogSnapshot(): LogStoreState {
  return snapshot;
}

export function subscribeLogs(listener: StoreListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function resetLogStore(options?: { maxLines?: number }): void {
  cancelScheduledFlush();
  pendingQueue = [];
  nextLineId = 1;
  maxLines =
    options?.maxLines !== undefined
      ? normalizeMaxLines(options.maxLines)
      : DEFAULT_MAX_LOG_LINES;
  ringBuffer = new Array<LogEntry | undefined>(maxLines);
  ringHead = 0;
  ringSize = 0;
  droppedCount = 0;
  totalIngested = 0;
  version = 0;
  snapshot = {
    entries: [],
    version: 0,
    maxLines,
    droppedCount: 0,
    totalIngested: 0,
  };
  emit();
}

// ---------------------------------------------------------------------------
// Filtering Helpers & React 19 Selector Hooks
// ---------------------------------------------------------------------------

export function filterLogEntries(
  entries: readonly LogEntry[],
  filter: string,
  toolName?: string,
): readonly LogEntry[] {
  if (!filter || filter === "all") return entries;
  return entries.filter((entry) => {
    if (filter === "__gab__") {
      return matchesLogFilter(entry.text, "__gab__");
    }
    if (entry.toolId && entry.toolId === filter) {
      return true;
    }
    if (toolName && matchesLogFilter(entry.text, toolName)) {
      return true;
    }
    return matchesLogFilter(entry.text, filter);
  });
}

export function useLogSelector<T>(
  selector: (state: LogStoreState) => T,
  isEqual: EqualityFn<T> = Object.is,
): T {
  const lastSnapshotRef = useRef<LogStoreState | null>(null);
  const lastSelectorRef = useRef<((state: LogStoreState) => T) | null>(null);
  const lastSelectedRef = useRef<T>(undefined as unknown as T);
  const hasSelectedRef = useRef(false);

  const getSelectedSnapshot = useCallback((): T => {
    const nextSnapshot = getLogSnapshot();
    if (
      hasSelectedRef.current &&
      Object.is(lastSnapshotRef.current, nextSnapshot) &&
      Object.is(lastSelectorRef.current, selector)
    ) {
      return lastSelectedRef.current;
    }
    const nextSelected = selector(nextSnapshot);
    if (hasSelectedRef.current && isEqual(lastSelectedRef.current, nextSelected)) {
      lastSnapshotRef.current = nextSnapshot;
      lastSelectorRef.current = selector;
      return lastSelectedRef.current;
    }
    lastSnapshotRef.current = nextSnapshot;
    lastSelectorRef.current = selector;
    lastSelectedRef.current = nextSelected;
    hasSelectedRef.current = true;
    return nextSelected;
  }, [selector, isEqual]);

  return useSyncExternalStore(
    subscribeLogs,
    getSelectedSnapshot,
    getSelectedSnapshot,
  );
}

export function useLogs(): readonly LogEntry[] {
  return useLogSelector((s) => s.entries);
}

export function useLogVersion(): number {
  return useLogSelector((s) => s.version);
}

export function useFilteredLogs(
  filter: string,
  toolName?: string,
): readonly LogEntry[] {
  const entries = useLogs();
  return useMemo(
    () => filterLogEntries(entries, filter, toolName),
    [entries, filter, toolName],
  );
}

export function useToolLogs(
  toolId: string | null | undefined,
  toolName?: string,
): readonly LogEntry[] {
  const filter = toolId && toolId.trim() ? toolId.trim() : "all";
  return useFilteredLogs(filter, toolName);
}

export const logStore = {
  getSnapshot: getLogSnapshot,
  subscribe: subscribeLogs,
  appendLog,
  appendLogBatch,
  replaceLogs,
  clearLogs,
  flushLogs,
  setMaxLogLines,
  stripAnsi,
  extractLogBatchItems,
  filterLogEntries,
  reset: resetLogStore,
};
