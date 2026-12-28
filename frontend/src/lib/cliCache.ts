import { inspectToolCli } from "../api/client.js";
import type {
  CliInspectOption,
  CliInspectPreset,
  CliInspectResult,
} from "../api/types.js";

export const CLI_INSPECT_CACHE_STORAGE_KEY = "gab_cli_inspect_cache_v1";

const CLI_INSPECT_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const DEFAULT_ADAPTER_ID = "generic";

interface CliCacheEntry {
  savedAt: number;
  data: CliInspectResult;
}

type CliCacheBucket = Record<string, CliCacheEntry>;

export interface ToolCliCacheKeyParams {
  toolId?: string;
  execPath?: string;
  adapterId?: string;
}

export interface InspectToolCliCachedParams {
  toolId?: string;
  exec_path: string;
  adapter_id?: string;
  root_dir?: string;
  force?: boolean;
}

export interface ToolConfigLike {
  id?: string;
  cli_exec_path?: string;
  gui_exec_path?: string;
  cli_args?: string;
  gui_args?: string;
  args?: string;
  adapter_id?: string;
  root_dir?: string;
  use_gui_mode?: boolean;
  takeover_mode?: string;
  execution_mode_override?: string;
  effective_execution_mode?: string;
}

const memoryBucket: CliCacheBucket = {};
const inFlightRequests = new Map<string, Promise<CliInspectResult>>();

function getStorage(): Storage | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
    if (typeof localStorage !== "undefined") {
      return localStorage;
    }
  } catch {
    // Storage can be blocked by privacy settings; fall back to memory only.
  }
  return null;
}

function isCacheEntry(value: unknown): value is CliCacheEntry {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const candidate = value as Partial<CliCacheEntry>;
  return typeof candidate.savedAt === "number" && Boolean(candidate.data) && typeof candidate.data === "object";
}

function readBucket(): CliCacheBucket {
  const storage = getStorage();
  if (!storage) {
    return { ...memoryBucket };
  }
  try {
    const raw = storage.getItem(CLI_INSPECT_CACHE_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const bucket: CliCacheBucket = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (isCacheEntry(value)) {
        bucket[key] = { savedAt: value.savedAt, data: value.data };
      }
    }
    return bucket;
  } catch {
    return {};
  }
}

function writeBucket(bucket: CliCacheBucket): void {
  const storage = getStorage();
  if (!storage) {
    for (const key of Object.keys(memoryBucket)) {
      delete memoryBucket[key];
    }
    for (const [key, entry] of Object.entries(bucket)) {
      memoryBucket[key] = entry;
    }
    return;
  }
  try {
    if (Object.keys(bucket).length === 0) {
      storage.removeItem(CLI_INSPECT_CACHE_STORAGE_KEY);
    } else {
      storage.setItem(CLI_INSPECT_CACHE_STORAGE_KEY, JSON.stringify(bucket));
    }
  } catch {
    // Quota or security errors: keep using in-memory bucket as a fallback.
    for (const key of Object.keys(memoryBucket)) {
      delete memoryBucket[key];
    }
    for (const [key, entry] of Object.entries(bucket)) {
      memoryBucket[key] = entry;
    }
  }
}

function isFreshEntry(entry: CliCacheEntry): boolean {
  const age = Date.now() - entry.savedAt;
  return age >= 0 && age <= CLI_INSPECT_CACHE_TTL_MS;
}

function pruneExpired(bucket: CliCacheBucket): CliCacheBucket {
  const next: CliCacheBucket = {};
  for (const [key, entry] of Object.entries(bucket)) {
    if (isFreshEntry(entry)) next[key] = entry;
  }
  return next;
}

function normalizeAdapterId(adapterId?: string): string {
  const trimmed = (adapterId ?? "").trim();
  return trimmed || DEFAULT_ADAPTER_ID;
}

export function buildToolCliCacheKey(
  params: ToolCliCacheKeyParams | string,
): string {
  if (typeof params === "string") {
    return params;
  }
  const toolId = (params.toolId ?? "").trim();
  const execPath = (params.execPath ?? "").trim();
  const adapterId = normalizeAdapterId(params.adapterId);
  return `${toolId}|${execPath}|${adapterId}`;
}

export function getCachedToolCli(key: string): CliInspectResult | null {
  const normalizedKey = (key ?? "").trim();
  if (!normalizedKey) return null;
  const bucket = pruneExpired(readBucket());
  const entry = bucket[normalizedKey];
  if (!entry) {
    return null;
  }
  return entry.data;
}

export function setCachedToolCli(key: string, data: CliInspectResult): void {
  const normalizedKey = (key ?? "").trim();
  if (!normalizedKey) return;
  const bucket = pruneExpired(readBucket());
  bucket[normalizedKey] = { savedAt: Date.now(), data };
  writeBucket(bucket);
}

function keyMatchesTool(key: string, toolId: string): boolean {
  if (key === toolId) return true;
  if (key.startsWith(`${toolId}|`)) return true;
  return key.split("|")[0] === toolId;
}

export function invalidateToolCliCache(toolId?: string): void {
  const normalizedToolId = (toolId ?? "").trim();
  const bucket = pruneExpired(readBucket());
  if (!normalizedToolId) {
    writeBucket({});
    for (const key of Array.from(inFlightRequests.keys())) {
      inFlightRequests.delete(key);
    }
    return;
  }

  let changed = false;
  for (const key of Object.keys(bucket)) {
    if (keyMatchesTool(key, normalizedToolId)) {
      delete bucket[key];
      changed = true;
    }
  }
  if (changed) {
    writeBucket(bucket);
  }
  for (const key of Array.from(inFlightRequests.keys())) {
    if (keyMatchesTool(key, normalizedToolId)) {
      inFlightRequests.delete(key);
    }
  }
}

function normalizePreset(preset: CliInspectPreset): CliInspectPreset {
  const rawName =
    typeof preset.name === "string" && preset.name.trim()
      ? preset.name.trim()
      : typeof preset.label === "string" && preset.label.trim()
        ? preset.label.trim()
        : "";
  const rawArgs = typeof preset.args === "string" ? preset.args : "";
  const rawDesc =
    typeof preset.desc === "string" && preset.desc
      ? preset.desc
      : typeof preset.description === "string"
        ? preset.description
        : "";
  return {
    name: rawName || rawArgs.trim() || "预设",
    args: rawArgs,
    desc: rawDesc,
  };
}

function normalizeOption(option: CliInspectOption): CliInspectOption | null {
  const flag = String(option.flag || option.long || option.short || "").trim();
  if (!flag) return null;
  const label = typeof option.label === "string" ? option.label.trim() : "";
  return {
    kind: option.kind || "option",
    flag,
    short: option.short || "",
    long: option.long || "",
    ...(label ? { label } : {}),
    takes_value: Boolean(option.takes_value),
    value_hint: option.value_hint || "",
    display: option.display || flag,
    desc: option.desc || "",
    recommended: Boolean(option.recommended),
    ...(option.default !== undefined ? { default: option.default } : {}),
    source: option.source || "",
  };
}

function normalizeOptions(
  options: CliInspectOption[] | undefined,
): CliInspectOption[] {
  if (!Array.isArray(options)) return [];
  const normalized: CliInspectOption[] = [];
  for (const option of options) {
    const next = normalizeOption(option);
    if (next) normalized.push(next);
  }
  return normalized;
}

function normalizeCliInspectResult(raw: CliInspectResult): CliInspectResult {
  const presets = Array.isArray(raw.presets)
    ? raw.presets.map(normalizePreset)
    : [];
  const options = normalizeOptions(raw.options);
  const subcommands = normalizeOptions(raw.subcommands);
  return {
    ...raw,
    success: raw.success !== false,
    presets,
    options,
    subcommands,
    raw_help: typeof raw.raw_help === "string" ? raw.raw_help : "",
  };
}

export function inspectToolCliCached(
  params: InspectToolCliCachedParams,
): Promise<CliInspectResult> {
  const execPath = (params.exec_path ?? "").trim();
  const adapterId = normalizeAdapterId(params.adapter_id);
  const rootDir = (params.root_dir ?? "").trim();
  const cacheKey = buildToolCliCacheKey({
    toolId: params.toolId,
    execPath,
    adapterId,
  });

  if (!params.force) {
    const cached = getCachedToolCli(cacheKey);
    if (cached) {
      return Promise.resolve(cached);
    }
  }

  const existing = inFlightRequests.get(cacheKey);
  if (existing) {
    return existing;
  }

  const request = (async (): Promise<CliInspectResult> => {
    const response = await inspectToolCli({
      exec_path: execPath,
      adapter_id: adapterId,
      root_dir: rootDir,
      run_probe: Boolean(params.force),
    });
    const normalized = normalizeCliInspectResult(response);
    if (normalized.success !== false) {
      setCachedToolCli(cacheKey, normalized);
    }
    return normalized;
  })();

  inFlightRequests.set(cacheKey, request);
  const clearInFlight = () => {
    if (inFlightRequests.get(cacheKey) === request) {
      inFlightRequests.delete(cacheKey);
    }
  };
  void request.then(clearInFlight, clearInFlight);
  return request;
}

function nonEmptyString(value: string | undefined): string {
  return typeof value === "string" ? value : "";
}

export function resolveToolEffectiveArgs(
  tool: ToolConfigLike | null | undefined,
): string {
  if (!tool) return "";
  const override = String(tool.execution_mode_override ?? "").trim().toLowerCase();
  const effective = String(tool.effective_execution_mode ?? "").trim().toLowerCase();
  const isGuiMode =
    Boolean(tool.use_gui_mode) ||
    override === "gui_observe" ||
    (!override && effective === "gui_observe") ||
    String(tool.takeover_mode ?? "").trim().toLowerCase() === "gui_observe";
  const guiArgs = nonEmptyString(tool.gui_args);
  const cliArgs = nonEmptyString(tool.cli_args);
  const fallbackArgs = nonEmptyString(tool.args);

  if (isGuiMode) {
    if (guiArgs.trim()) return guiArgs;
    if (cliArgs.trim()) return cliArgs;
    return fallbackArgs;
  }
  if (cliArgs.trim()) return cliArgs;
  if (guiArgs.trim()) return guiArgs;
  return fallbackArgs;
}
