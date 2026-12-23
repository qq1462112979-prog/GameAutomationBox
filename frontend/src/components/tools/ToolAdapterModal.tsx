import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { createPortal } from "react-dom";
import { FolderOpen, Search, X } from "lucide-react";
import {
  ApiError,
  getAdapterDetail,
  getAdapters,
  inspectToolDir,
  pickDialogPath,
  saveTool,
} from "../../api/client.js";
import type {
  AdapterDetailPayload,
  AdapterSummaryItem,
  CliInspectResult,
  ExecutionModeOverride,
  ToolConfig,
  ToolInspectResponse,
  ToolUpdateConfig,
} from "../../api/types.js";
import {
  buildToolCliCacheKey,
  invalidateToolCliCache,
  setCachedToolCli,
} from "../../lib/cliCache.js";
import { setViewportOverlayState } from "../../optical/core/optical-engine.js";
import {
  OpticalSegmentedControl,
  OpticalSelect,
  type OpticalSegmentedOption,
  type OpticalSelectOption,
} from "../../optical/react/index.js";
import { useOpticalContext } from "../../optical/react/OpticalProvider.js";
import { useGabStore, useGabToast } from "../../store/realtimeStore.js";

export interface ToolAdapterModalProps {
  open: boolean;
  tool: ToolConfig | null;
  onApplied?: (updatedTool: ToolConfig) => void;
  onClose: () => void;
}

interface PreviewRow {
  label: string;
  value: string;
  mono?: boolean;
}

interface ContractRow {
  label: string;
  value: string;
  mono?: boolean;
}

interface ContractSection {
  key: string;
  title: string;
  rows: ContractRow[];
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

function readText(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}

function readFlag(
  record: Record<string, unknown>,
  key: string
): boolean | undefined {
  const value = record[key];
  return typeof value === "boolean" ? value : undefined;
}

function readNumber(
  record: Record<string, unknown>,
  key: string
): number | undefined {
  const value = record[key];
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

function readTextList(
  record: Record<string, unknown>,
  key: string
): string[] {
  const value = record[key];
  if (!Array.isArray(value)) return [];
  const list: string[] = [];
  for (const item of value) {
    if (typeof item === "string" || typeof item === "number") {
      const text = String(item).trim();
      if (text) list.push(text);
    }
  }
  return list;
}

function formatTextList(items: readonly string[], fallback: string): string {
  return items.length > 0 ? items.join(" · ") : fallback;
}

function formatStuckPolicy(policy: string): string {
  if (policy === "terminate_and_next") return "终止并继续下一项";
  if (policy === "ignore") return "忽略不强杀";
  if (policy === "abort_queue") return "终止并中止队列";
  return policy || "terminate_and_next";
}

function formatExecutionModeLabel(mode: string): string {
  const normalized = mode.trim().toLowerCase();
  if (normalized === "config_driven") return "配置驱动 (config_driven)";
  if (normalized === "gui_observe") return "纯 GUI 观测 (gui_observe)";
  if (normalized === "auto") return "自动识别 (auto)";
  if (normalized === "cli") return "命令行驱动 (cli)";
  return mode.trim() || "命令行驱动 (cli)";
}

function summarizeConfigFiles(value: unknown): string {
  if (!Array.isArray(value)) return "未声明外部配置文件槽位";
  const parts: string[] = [];
  for (const item of value) {
    const rec = asRecord(item);
    const label = readText(rec, "label");
    const key = readText(rec, "key");
    const path = readText(rec, "path");
    const format = readText(rec, "format");
    if (!label && !key && !path) continue;
    const title = label || key || path;
    const formatSuffix = format ? ` [${format.toUpperCase()}]` : "";
    const pathSuffix = path && path !== title ? ` · ${path}` : "";
    parts.push(`${title}${formatSuffix}${pathSuffix}`);
  }
  return parts.length > 0 ? parts.join("；") : "未声明外部配置文件槽位";
}

function summarizeTaskSequences(value: unknown): string {
  if (!Array.isArray(value)) return "未声明任务序列映射";
  const parts: string[] = [];
  for (const item of value) {
    const rec = asRecord(item);
    const label = readText(rec, "label");
    const key = readText(rec, "key");
    const instanceMode = readText(rec, "instance_mode") || "single";
    const storageMode = readText(rec, "storage_mode") || "object_list";
    const pathTemplate = readText(rec, "path_template");
    if (!label && !key && !pathTemplate) continue;
    const title = label || key || "任务序列";
    parts.push(
      `${title} (${instanceMode} / ${storageMode})${
        pathTemplate ? ` · ${pathTemplate}` : ""
      }`
    );
  }
  return parts.length > 0 ? parts.join("；") : "未声明任务序列映射";
}

function summarizeCliFlags(value: unknown): string {
  if (!Array.isArray(value)) return "未显式声明固定参数";
  const parts: string[] = [];
  for (const item of value) {
    const rec = asRecord(item);
    const flag = readText(rec, "flag");
    if (!flag) continue;
    const alias = readText(rec, "alias");
    const label = readText(rec, "label");
    const takesValue = readFlag(rec, "takes_value") === true;
    const valueHint = readText(rec, "value_hint") || "<值>";
    const recommended = readFlag(rec, "recommended") === true;
    parts.push(
      `${flag}${alias ? ` / ${alias}` : ""}${
        takesValue ? ` ${valueHint}` : ""
      }${recommended ? " [推荐]" : ""}${label ? ` · ${label}` : ""}`
    );
  }
  return parts.length > 0 ? parts.join("；") : "未显式声明固定参数";
}

function summarizeCliPresets(value: unknown): string {
  if (!Array.isArray(value)) return "无";
  const parts: string[] = [];
  for (const item of value) {
    const rec = asRecord(item);
    const name = readText(rec, "name") || readText(rec, "label");
    const args = readText(rec, "args");
    if (!name && !args) continue;
    parts.push(`${name || "预设"} ${args || "(无参数)"}`.trim());
  }
  return parts.length > 0 ? parts.join("；") : "无";
}

function buildAdapterContractSections(
  adapter: AdapterDetailPayload
): ContractSection[] {
  const root = asRecord(adapter);
  const detection = asRecord(root.detection);
  const cli = asRecord(root.cli_parameters);
  const observation = asRecord(root.observation);
  const watchdog = asRecord(observation.default_watchdog);
  const configSchema = asRecord(root.config_schema);
  const versioning = asRecord(root.versioning);
  const runtime = asRecord(root.runtime);
  const webService = asRecord(root.web_service);

  const adapterId = readText(root, "adapter_id") || "generic";
  const name = readText(root, "name") || adapterId;
  const version = readText(root, "version") || "1.0.0";
  const author = readText(root, "author") || "GAB";
  const isBuiltin = readFlag(root, "is_builtin") === true;
  const description =
    readText(root, "description") ||
    "通用标准脚本适配器：按统一契约调度进程、探测参数与采集日志。";

  const detSignatureFiles = readTextList(detection, "signature_files");
  const detCliCandidates = readTextList(detection, "cli_candidates");
  const detGuiCandidates = readTextList(detection, "gui_candidates");
  const detExtensions = readTextList(detection, "script_extensions");
  const requireAdminHint = readFlag(detection, "require_admin_hint") === true;

  const execMode = (
    readText(runtime, "execution_mode") ||
    readText(root, "execution_mode") ||
    "cli"
  ).toLowerCase();
  const defaultArgs = readText(cli, "default_args");
  const guiDefaultArgs = readText(cli, "gui_default_args");
  const helpFlags = readTextList(cli, "help_flags");
  const supportsHelpProbe = readFlag(cli, "supports_help_probe") !== false;
  const supportsSchemaEdit =
    readFlag(configSchema, "supports_schema_edit") === true;
  const configFilesSummary = summarizeConfigFiles(configSchema.config_files);
  const taskSequencesSummary = summarizeTaskSequences(
    configSchema.task_sequences
  );
  const flagsSummary = summarizeCliFlags(cli.flags);
  const presetsSummary = summarizeCliPresets(cli.presets);

  const observationLogPath = readText(observation, "default_external_log_path");
  const candidateLogPaths = readTextList(observation, "candidate_log_paths");
  const logEncoding = readText(observation, "log_encoding") || "auto";
  const completeKeywords = readTextList(observation, "complete_keywords");
  const blockedKeywords = readTextList(observation, "blocked_keywords");
  const noiseKeywords = readTextList(observation, "noise_keywords");
  const successExitCodes = readTextList(observation, "success_exit_codes");
  const wdTimeout = readNumber(watchdog, "max_duration_minutes") ?? 45;
  const wdIdle = readNumber(watchdog, "log_idle_minutes") ?? 10;
  const wdMinRuntime = readNumber(watchdog, "min_runtime_seconds") ?? 5;
  const wdRetries = readNumber(watchdog, "max_retries") ?? 1;
  const wdPolicy = formatStuckPolicy(
    readText(watchdog, "on_stuck_policy") || "terminate_and_next"
  );

  const requiresGameEnv = readFlag(runtime, "requires_game_env") !== false;
  const associatedProcesses = readTextList(runtime, "associated_processes");
  const processHints = readTextList(runtime, "process_hints");
  const windowTitleHints = readTextList(runtime, "window_title_hints");
  const envEntries = Object.entries(asRecord(runtime.env)).map(
    ([key, value]) => `${key}=${typeof value === "string" ? value : String(value)}`
  );
  const takeoverMode = readText(runtime, "takeover_mode") || "auto";
  const webEnabled = readFlag(webService, "enabled") === true;

  const probeOrder = readTextList(versioning, "probe_order");
  const versionFiles = readTextList(versioning, "version_files");
  const versionField = readText(versioning, "version_field");
  const cliVersionFlag = readText(versioning, "cli_version_flag");
  const updateMethod = readText(versioning, "update_method") || "github_release";
  const githubRepo = readText(versioning, "github_repo");
  const branch = readText(versioning, "branch") || "main";

  const takeoverRows: ContractRow[] = [
    { label: "前端接管模式", value: takeoverMode },
    {
      label: "窗口标题关键词",
      value: formatTextList(windowTitleHints, "无"),
    },
    {
      label: "Web 服务",
      value: webEnabled
        ? "已启用 (web_service.enabled: true)"
        : "未启用 (web_service.enabled: false)",
    },
  ];
  if (webEnabled) {
    const launchMode = readText(webService, "launch_mode");
    const singleInstance = readFlag(webService, "single_instance") !== false;
    const autoSyncUrl = readFlag(webService, "auto_sync_url") !== false;
    const defaultPort = readNumber(webService, "default_port");
    const defaultTemplate = readText(webService, "default_web_url_template");
    const portConfigPath = readText(webService, "port_config_path");
    const portConfigField = readText(webService, "port_config_field");
    const enabledConfigField = readText(webService, "enabled_config_field");
    const reclaimPorts = readTextList(webService, "reclaim_ports");
    const detectPorts = readTextList(webService, "detect_ports");
    const portReadParts: string[] = [];
    if (portConfigPath) portReadParts.push(portConfigPath);
    if (portConfigField) portReadParts.push(`字段: ${portConfigField}`);
    if (enabledConfigField) portReadParts.push(`开关: ${enabledConfigField}`);
    takeoverRows.push(
      {
        label: "服务拉起模式",
        value:
          launchMode === "cli" ? "cli (独立服务)" : "gui (宿主附带)",
      },
      {
        label: "单实例策略",
        value: singleInstance
          ? "单实例防冲突"
          : "允许多开 (PID 绑定)",
      },
      {
        label: "默认端口 / 模板",
        value: `${defaultPort ? String(defaultPort) : "未指定"}${
          defaultTemplate ? ` · ${defaultTemplate}` : ""
        }`,
        mono: Boolean(defaultTemplate),
      },
      {
        label: "配置读端口",
        value: formatTextList(portReadParts, "未声明"),
      },
      {
        label: "防漂移回收端口",
        value: formatTextList(reclaimPorts, "无"),
        mono: reclaimPorts.length > 0,
      },
      {
        label: "嗅探候选端口",
        value: formatTextList(detectPorts, "无"),
        mono: detectPorts.length > 0,
      },
      {
        label: "自动同步地址",
        value: autoSyncUrl ? "已启用" : "已关闭",
      }
    );
  }

  const versionParts: string[] = [];
  if (versionFiles.length > 0) versionParts.push(versionFiles.join("、"));
  if (versionField) versionParts.push(`字段: ${versionField}`);
  if (cliVersionFlag) versionParts.push(`CLI: ${cliVersionFlag}`);

  return [
    {
      key: "basic",
      title: "基本信息",
      rows: [
        { label: "适配器名称", value: name },
        { label: "适配器 ID", value: adapterId, mono: true },
        { label: "版本 / 作者", value: `${version} · ${author}` },
        {
          label: "来源类型",
          value: isBuiltin ? "内置基准适配器" : "自定义覆盖适配器",
        },
        { label: "适配器描述", value: description },
      ],
    },
    {
      key: "entry",
      title: "执行模式与入口",
      rows: [
        { label: "执行模式", value: formatExecutionModeLabel(execMode) },
        {
          label: "特征文件",
          value: formatTextList(detSignatureFiles, "通用全目录扫描"),
          mono: detSignatureFiles.length > 0,
        },
        {
          label: "CLI 入口候选",
          value: formatTextList(detCliCandidates, "自动扫描"),
          mono: detCliCandidates.length > 0,
        },
        {
          label: "GUI 入口候选",
          value: formatTextList(detGuiCandidates, "无"),
          mono: detGuiCandidates.length > 0,
        },
        {
          label: "脚本后缀",
          value: formatTextList(
            detExtensions,
            ".exe/.py/.bat/.cmd"
          ),
          mono: true,
        },
        {
          label: "权限提示",
          value: requireAdminHint ? "建议管理员权限" : "普通权限即可",
        },
        {
          label: "默认 CLI 参数",
          value: defaultArgs || "(无)",
          mono: true,
        },
        {
          label: "GUI 参数",
          value: guiDefaultArgs || "(无)",
          mono: true,
        },
      ],
    },
    {
      key: "config",
      title: "配置模式",
      rows: [
        {
          label: "结构化编辑",
          value: supportsSchemaEdit ? "已启用" : "只读槽位声明",
        },
        { label: "配置文件槽位", value: configFilesSummary },
        { label: "任务序列映射", value: taskSequencesSummary },
        { label: "CLI 参数白盒", value: flagsSummary },
        { label: "常用参数预设", value: presetsSummary },
        {
          label: "后台 --help 探测",
          value: supportsHelpProbe
            ? `启用 ${formatTextList(helpFlags, "--help")} 探测`
            : "禁用后台 --help 探测",
        },
      ],
    },
    {
      key: "observation",
      title: "日志与看门狗",
      rows: [
        {
          label: "默认外部日志",
          value:
            observationLogPath ||
            "未声明（仅控制台 stdout/stderr 管道）",
          mono: Boolean(observationLogPath),
        },
        {
          label: "备选日志路径",
          value: formatTextList(candidateLogPaths, "无"),
          mono: candidateLogPaths.length > 0,
        },
        { label: "日志编码", value: logEncoding },
        {
          label: "完成关键词",
          value: formatTextList(completeKeywords, "无"),
        },
        {
          label: "阻塞关键词",
          value: formatTextList(blockedKeywords, "无"),
        },
        {
          label: "降噪过滤词",
          value: formatTextList(noiseKeywords, "无"),
        },
        {
          label: "看门狗默认",
          value: `总超时 ${wdTimeout}m · 静默 ${wdIdle}m · 最短运行 ${wdMinRuntime}s · 重试 ${wdRetries} · 策略 ${wdPolicy}`,
        },
        {
          label: "正常退出码",
          value: formatTextList(successExitCodes, "0"),
          mono: true,
        },
      ],
    },
    {
      key: "process",
      title: "进程特征",
      rows: [
        {
          label: "游戏联动",
          value: requiresGameEnv
            ? "联动所属游戏生命周期"
            : "独立服务 (不启停游戏)",
        },
        {
          label: "关联原生进程",
          value: formatTextList(associatedProcesses, "无"),
          mono: associatedProcesses.length > 0,
        },
        {
          label: "解释器特征词",
          value: formatTextList(processHints, "无"),
          mono: processHints.length > 0,
        },
        {
          label: "附加环境变量",
          value: formatTextList(envEntries, "无"),
          mono: envEntries.length > 0,
        },
      ],
    },
    {
      key: "takeover",
      title: "接管能力",
      rows: takeoverRows,
    },
    {
      key: "update",
      title: "更新来源",
      rows: [
        {
          label: "版本探测顺序",
          value: formatTextList(probeOrder, "git_head"),
          mono: true,
        },
        {
          label: "版本文件 / 字段",
          value: formatTextList(versionParts, "未声明"),
        },
        { label: "更新通道", value: updateMethod },
        {
          label: "远程仓库",
          value: githubRepo ? `${githubRepo}@${branch}` : "未绑定远程仓库",
          mono: Boolean(githubRepo),
        },
      ],
    },
  ];
}

const DEFAULT_TOOL_NAMES = new Set([
  "新建脚本",
  "新脚本工具",
  "新建自定义工具",
]);

function isDefaultToolName(name: string): boolean {
  const trimmed = name.trim();
  return (
    !trimmed ||
    DEFAULT_TOOL_NAMES.has(trimmed) ||
    trimmed.endsWith("新脚本")
  );
}

const EXECUTION_MODE_OPTIONS: readonly OpticalSegmentedOption<ExecutionModeOverride>[] =
  [
    { value: "", label: "跟随适配器默认" },
    { value: "cli", label: "CLI" },
    { value: "config_driven", label: "配置驱动" },
    { value: "gui_observe", label: "GUI 观测" },
  ];

const AUTO_ADAPTER_LABEL = "自动探测 (generic)";

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError) return error.message || fallback;
  if (error instanceof Error) return error.message || fallback;
  return fallback;
}

function normalizeUpdateMethod(
  value: string | undefined
): ToolUpdateConfig["method"] | undefined {
  if (value === "github_release" || value === "builtin" || value === "git_pull") {
    return value;
  }
  return undefined;
}

function inspectSignature(rootDir: string, adapterId: string): string {
  return `${rootDir.trim()}::${adapterId.trim()}`;
}

function buildPreviewRows(result: ToolInspectResponse): PreviewRow[] {
  const rows: PreviewRow[] = [];
  const add = (label: string, value: string | undefined | null, mono = false) => {
    const text = (value ?? "").trim();
    if (!text) return;
    rows.push(mono ? { label, value: text, mono: true } : { label, value: text });
  };

  if (result.adapter_id) {
    const namePart = result.adapter_name ? `${result.adapter_name} ` : "";
    add("匹配适配器", `${namePart}(${result.adapter_id})`, true);
  }
  add("执行模式", result.execution_mode);
  add("脚本名称", result.name);
  add("解析根目录", result.resolved_root_dir, true);
  if (typeof result.is_portable === "boolean") {
    add("便携路径", result.is_portable ? "是" : "否");
  }
  add("命令行程序", result.cli_exec_path, true);
  add("默认参数", result.cli_args, true);
  add("GUI 程序", result.gui_exec_path, true);
  add("GUI 参数", result.gui_args, true);
  add("WebUI 地址", result.web_ui_url, true);
  add("接管方式", result.takeover_mode);
  add("外部日志", result.external_log_path, true);
  add("更新仓库", result.github_repo, true);
  add("更新方式", result.update_method);
  add("当前版本", result.current_version, true);
  if (typeof result.require_admin === "boolean") {
    add("需要管理员", result.require_admin ? "是" : "否");
  }
  if (result.detected_features && result.detected_features.length > 0) {
    add("探测特性", result.detected_features.join(" · "));
  }
  if (result.cli_presets && result.cli_presets.length > 0) {
    add("命令行预设", `${result.cli_presets.length} 项`);
  }
  if (result.default_watchdog) {
    add("默认看门狗", result.default_watchdog.enabled ? "已启用" : "已提供配置");
  }
  return rows;
}

interface MergeArgs {
  tool: ToolConfig;
  rootDir: string;
  adapterId: string;
  executionModeOverride: ExecutionModeOverride;
  inspection: ToolInspectResponse | null;
  autoFill: boolean;
  adapterWebEnabled?: boolean;
}

function buildMergedTool({
  tool,
  rootDir,
  adapterId,
  executionModeOverride,
  inspection,
  autoFill,
  adapterWebEnabled,
}: MergeArgs): ToolConfig {
  const next: ToolConfig = { ...tool };
  const trimmedRoot = rootDir.trim();
  const trimmedAdapter = adapterId.trim();
  const usableInspection =
    autoFill && inspection && inspection.valid ? inspection : null;
  const previousAdapterId = (tool.adapter_id ?? "").trim();

  next.root_dir = trimmedRoot;
  next.adapter_id = trimmedAdapter || usableInspection?.adapter_id || "";
  next.execution_mode_override = executionModeOverride;

  if (usableInspection) {
    if (
      usableInspection.name &&
      isDefaultToolName(tool.name ?? "")
    ) {
      next.name = usableInspection.name;
    }
    if (usableInspection.cli_exec_path) {
      next.cli_exec_path = usableInspection.cli_exec_path;
    }
    if (usableInspection.cli_args) next.cli_args = usableInspection.cli_args;
    if (usableInspection.gui_exec_path) {
      next.gui_exec_path = usableInspection.gui_exec_path;
    }
    if (usableInspection.gui_args) next.gui_args = usableInspection.gui_args;
    if (usableInspection.web_ui_url) {
      next.web_ui_url = usableInspection.web_ui_url;
    } else if (
      previousAdapterId !== next.adapter_id &&
      (adapterWebEnabled === false ||
        (next.adapter_id && next.adapter_id !== "generic"))
    ) {
      next.web_ui_url = "";
    }
    if (usableInspection.external_log_path) {
      next.external_log_path = usableInspection.external_log_path;
    }
    if (typeof usableInspection.require_admin === "boolean") {
      next.require_admin = usableInspection.require_admin;
    }
    if (usableInspection.cli_presets && usableInspection.cli_presets.length > 0) {
      next.cli_presets = usableInspection.cli_presets;
    }
    if (usableInspection.default_watchdog) {
      next.watchdog = {
        ...(tool.watchdog ?? {}),
        ...usableInspection.default_watchdog,
      };
    }

    const update: Partial<ToolUpdateConfig> = { ...(tool.update ?? {}) };
    if (usableInspection.github_repo) {
      update.github_repo = usableInspection.github_repo;
    }
    const method = normalizeUpdateMethod(usableInspection.update_method);
    if (method) update.method = method;
    if (
      usableInspection.current_version &&
      usableInspection.current_version !== "未知"
    ) {
      update.current_version = usableInspection.current_version;
    }
    if (Object.keys(update).length > 0) {
      next.update = update;
    }

    invalidateToolCliCache(tool.id);
    if (
      usableInspection.cli_options ||
      usableInspection.cli_presets ||
      usableInspection.cli_probe_message
    ) {
      const cacheKey = buildToolCliCacheKey({
        toolId: tool.id,
        execPath: next.cli_exec_path ?? "",
        adapterId: next.adapter_id || usableInspection.adapter_id || "",
      });
      const cachedCli: CliInspectResult = {
        success: true,
        adapter_id: next.adapter_id || undefined,
        adapter_name: usableInspection.adapter_name,
        execution_mode:
          executionModeOverride ||
          usableInspection.execution_mode ||
          "cli",
        probe_status:
          executionModeOverride === "gui_observe"
            ? "skipped_gui_mode"
            : usableInspection.cli_probe_status || "not_run",
        probe_message:
          executionModeOverride === "gui_observe"
            ? "当前卡片已切换为纯 GUI 观测覆盖模式"
            : usableInspection.cli_probe_message || "",
        exec_path: next.cli_exec_path ?? "",
        presets: (usableInspection.cli_presets ?? []).map((preset) => ({
          name:
            (preset.name || preset.label || "").trim() ||
            (preset.args || "").trim() ||
            "预设",
          args: preset.args || "",
          desc: preset.desc || preset.description || "",
        })),
        options: usableInspection.cli_options ?? [],
        subcommands: usableInspection.cli_subcommands ?? [],
        raw_help: "",
      };
      setCachedToolCli(cacheKey, cachedCli);
    }
  } else {
    invalidateToolCliCache(tool.id);
    if (
      previousAdapterId !== next.adapter_id &&
      adapterWebEnabled === false
    ) {
      next.web_ui_url = "";
    }
  }

  return next;
}

/**
 * Adapter binding & directory auto-inspect modal for a `ToolConfig` card.
 * Rendered as a body portal sibling pair: `.optical-backdrop.optical-backdrop-frosted`
 * (Z3.5) + `.optical-dialog-layer` with a borderless solid `bg-surface-2` surface.
 */
export function ToolAdapterModal({
  open,
  tool,
  onApplied,
  onClose,
}: ToolAdapterModalProps) {
  const titleId = useId();
  const rootDirId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const optical = useOpticalContext();
  const setOverlayOpen = optical?.setOverlayOpen ?? setViewportOverlayState;
  const { refreshState, openSettingsTab, bumpToolIconRevision } = useGabStore();
  const toast = useGabToast();

  const [adapters, setAdapters] = useState<AdapterSummaryItem[]>([]);
  const [adaptersLoading, setAdaptersLoading] = useState(false);
  const [adapterLoadError, setAdapterLoadError] = useState<string | null>(null);
  const [adapterDetail, setAdapterDetail] = useState<AdapterDetailPayload | null>(
    null
  );
  const [adapterDetailLoading, setAdapterDetailLoading] = useState(false);
  const [adapterDetailError, setAdapterDetailError] = useState<string | null>(
    null
  );
  const adapterDetailSeqRef = useRef(0);

  const [rootDir, setRootDir] = useState("");
  const [adapterId, setAdapterId] = useState("");
  const [executionModeOverride, setExecutionModeOverride] =
    useState<ExecutionModeOverride>("");

  const [inspectResult, setInspectResult] = useState<ToolInspectResponse | null>(
    null
  );
  const [inspectSig, setInspectSig] = useState("");
  const [autoFill, setAutoFill] = useState(true);

  const [probing, setProbing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Reset form state whenever the modal opens for a card.
  useEffect(() => {
    if (!open) return;
    setRootDir(tool?.root_dir ?? "");
    setAdapterId(tool?.adapter_id ?? "");
    setExecutionModeOverride(tool?.execution_mode_override ?? "");
    setInspectResult(null);
    setInspectSig("");
    setAutoFill(true);
    setProbing(false);
    setBusy(false);
    setError(null);
    setAdapterDetail(null);
    setAdapterDetailError(null);
    setAdapterDetailLoading(false);
  }, [open, tool]);

  // Load adapter registry when opened.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setAdaptersLoading(true);
    setAdapterLoadError(null);
    getAdapters()
      .then((response) => {
        if (cancelled) return;
        if (response.success) {
          setAdapters(response.adapters ?? []);
        } else {
          setAdapterLoadError("适配器列表加载失败");
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setAdapterLoadError(errorMessage(err, "适配器列表加载失败"));
      })
      .finally(() => {
        if (!cancelled) setAdaptersLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setOverlayOpen(true);
    return () => {
      setOverlayOpen(false);
    };
  }, [open, setOverlayOpen]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (busy) return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, busy, onClose]);

  useEffect(() => {
    if (!open) return;
    const frame = window.requestAnimationFrame(() => {
      dialogRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open]);

  const adapterOptions = useMemo<readonly OpticalSelectOption[]>(() => {
    const options: OpticalSelectOption[] = [
      { value: "", label: AUTO_ADAPTER_LABEL },
    ];
    for (const adapter of adapters) {
      const name = adapter.name?.trim() || adapter.adapter_id;
      const description = adapter.description?.trim();
      const label = description
        ? `${name} · ${adapter.adapter_id} · ${description}`
        : `${name} · ${adapter.adapter_id}`;
      options.push({ value: adapter.adapter_id, label });
    }
    if (
      adapterId &&
      !options.some((option) => option.value === adapterId)
    ) {
      options.push({
        value: adapterId,
        label: `未知适配器 · ${adapterId}`,
      });
    }
    return options;
  }, [adapters, adapterId]);

  const selectedAdapter = useMemo(
    () =>
      adapters.find((adapter) => adapter.adapter_id === adapterId.trim()) ?? null,
    [adapters, adapterId]
  );

  const trimmedAdapterId = adapterId.trim();

  // Fetch full 7-dimension adapter contract detail for the current selection.
  useEffect(() => {
    if (!open) return;
    const requestId = adapterDetailSeqRef.current + 1;
    adapterDetailSeqRef.current = requestId;
    if (!trimmedAdapterId) {
      setAdapterDetail(null);
      setAdapterDetailError(null);
      setAdapterDetailLoading(false);
      return;
    }
    let cancelled = false;
    setAdapterDetailLoading(true);
    setAdapterDetailError(null);
    const loadDetail = async () => {
      try {
        const response = await getAdapterDetail(trimmedAdapterId);
        if (cancelled || requestId !== adapterDetailSeqRef.current) return;
        if (response.success === false || !response.adapter) {
          setAdapterDetail(null);
          setAdapterDetailError(response.error || "未找到该适配器");
          return;
        }
        setAdapterDetail(response.adapter);
      } catch (err: unknown) {
        if (cancelled || requestId !== adapterDetailSeqRef.current) return;
        setAdapterDetail(null);
        setAdapterDetailError(errorMessage(err, "读取适配器详情失败"));
      } finally {
        if (!cancelled && requestId === adapterDetailSeqRef.current) {
          setAdapterDetailLoading(false);
        }
      }
    };
    void loadDetail();
    return () => {
      cancelled = true;
    };
  }, [open, trimmedAdapterId]);

  const previewRows = useMemo<PreviewRow[]>(
    () => (inspectResult ? buildPreviewRows(inspectResult) : []),
    [inspectResult]
  );
  const contractSections = useMemo<ContractSection[]>(
    () => (adapterDetail ? buildAdapterContractSections(adapterDetail) : []),
    [adapterDetail]
  );

  if (!open) return null;
  if (typeof document === "undefined") return null;

  const handleClose = () => {
    if (busy) return;
    onClose();
  };

  const handleOpenAdapterCenter = () => {
    if (busy) return;
    onClose();
    if (typeof openSettingsTab === "function") {
      openSettingsTab("adapters");
    }
  };

  const handleBrowse = async () => {
    if (busy || probing) return;
    setError(null);
    try {
      const response = await pickDialogPath({
        mode: "folder",
        initial_dir: rootDir,
        title: "选择脚本工具根目录",
      });
      if (response.success && response.path) {
        setRootDir(response.path);
      } else if (response.error) {
        setError(response.error);
      }
    } catch (err: unknown) {
      setError(errorMessage(err, "选择目录失败"));
    }
  };

  const handleProbe = async () => {
    if (busy || probing) return;
    const trimmedRoot = rootDir.trim();
    if (!trimmedRoot) {
      setError("请先填写或选择脚本根目录");
      return;
    }
    setProbing(true);
    setError(null);
    try {
      const response = await inspectToolDir(
        trimmedRoot,
        adapterId.trim() || undefined
      );
      setInspectResult(response);
      setInspectSig(inspectSignature(rootDir, adapterId));
      setAutoFill(response.valid);
      if (!response.valid) {
        setError(response.error || "目录探测未通过校验");
      }
    } catch (err: unknown) {
      setError(errorMessage(err, "目录探测失败"));
    } finally {
      setProbing(false);
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!tool || busy) return;
    setBusy(true);
    setError(null);
    try {
      const trimmedRoot = rootDir.trim();
      const trimmedAdapter = adapterId.trim();
      const sig = inspectSignature(rootDir, adapterId);

      let finalInspection = inspectResult;
      if (trimmedRoot && (!inspectResult || inspectSig !== sig)) {
        try {
          const response = await inspectToolDir(
            trimmedRoot,
            trimmedAdapter || undefined
          );
          finalInspection = response;
          setInspectResult(response);
          setInspectSig(sig);
          if (response.valid && !inspectResult) setAutoFill(true);
        } catch (err: unknown) {
          const message = errorMessage(
            err,
            "目录探测失败，请检查根目录路径"
          );
          setError(message);
          toast({
            type: "error",
            title: "目录探测失败",
            description: message,
          });
          return;
        }
      }

      if (trimmedRoot && finalInspection && !finalInspection.valid) {
        const message =
          finalInspection.error || "目录探测失败，请检查根目录路径";
        setError(message);
        toast({
          type: "error",
          title: "目录探测失败",
          description: message,
        });
        return;
      }

      const resolvedAdapterId =
        trimmedAdapter || (finalInspection?.adapter_id ?? "");
      const resolvedAdapterSummary =
        adapters.find((adapter) => adapter.adapter_id === resolvedAdapterId) ??
        selectedAdapter;
      const mergedTool = buildMergedTool({
        tool,
        rootDir,
        adapterId,
        executionModeOverride,
        inspection: finalInspection,
        autoFill,
        adapterWebEnabled: resolvedAdapterSummary?.web_enabled,
      });

      const response = await saveTool(mergedTool);
      if (!response.success) {
        const message = response.error || "保存适配器配置失败";
        setError(message);
        toast({
          type: "error",
          title: "保存适配器配置失败",
          description: message,
        });
        return;
      }

      const savedTool = response.tool ?? mergedTool;
      const savedId = (savedTool.id || tool.id || "").trim();
      if (typeof bumpToolIconRevision === "function") {
        bumpToolIconRevision(savedId || undefined);
      }
      await refreshState();
      toast({
        type: "success",
        title: "适配器已应用",
        description: savedTool.name || savedTool.id || "脚本卡片已更新",
      });
      onApplied?.(savedTool);
      onClose();
    } catch (err: unknown) {
      const message = errorMessage(err, "保存适配器配置失败");
      setError(message);
      toast({
        type: "error",
        title: "保存适配器配置失败",
        description: message,
      });
    } finally {
      setBusy(false);
    }
  };

  const submitDisabled = busy || !tool;

  return createPortal(
    <>
      <div
        className="optical-backdrop optical-backdrop-frosted gab-backdrop-enter"
        data-open="true"
        aria-hidden="true"
        onClick={handleClose}
      />
      <div className="optical-dialog-layer" data-open="true">
        <div
          ref={dialogRef}
          tabIndex={-1}
          className="optical-dialog gab-modal-enter flex max-h-[88vh] w-full max-w-[740px] flex-col overflow-hidden rounded-2xl bg-surface-2 shadow-2xl outline-none"
          data-open="true"
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          aria-busy={busy || undefined}
        >
          <form
            onSubmit={handleSubmit}
            noValidate
            className="flex min-h-0 flex-1 flex-col"
          >
            <div className="flex shrink-0 items-start justify-between gap-3 border-b border-divider bg-surface-2 px-5 py-4">
              <div className="min-w-0">
                <p className="gab-eyebrow">ADAPTER BINDING · 适配器绑定</p>
                <h2
                  id={titleId}
                  className="mt-1 text-base font-medium text-ink-primary"
                >
                  适配器绑定与目录探测
                </h2>
                <p className="mt-1 truncate text-xs leading-5 text-ink-muted">
                  {tool
                    ? `当前卡片：${tool.name || tool.id}`
                    : "未选择脚本卡片"}
                </p>
              </div>
              <button
                type="button"
                onClick={handleClose}
                disabled={busy}
                aria-label="关闭弹窗"
                title="关闭"
                className="optical-btn-ghost inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full disabled:cursor-not-allowed disabled:opacity-50"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="gab-scroll-thin min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
              {!tool ? (
                <p className="rounded-xl bg-surface-1 px-3 py-2.5 text-xs text-status-warning">
                  请先选择一张脚本卡片，再绑定适配器并探测目录。
                </p>
              ) : null}

              <div>
                <label htmlFor={rootDirId} className="gab-eyebrow">
                  脚本根目录 (root_dir)
                </label>
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                  <div className="optical-prism prism-focus-within min-w-[220px] flex-1 rounded-lg bg-surface-3 transition-colors duration-150 focus-within:bg-surface-hover">
                    <input
                      id={rootDirId}
                      type="text"
                      value={rootDir}
                      onChange={(event) => {
                        setRootDir(event.target.value);
                        if (error) setError(null);
                      }}
                      disabled={busy}
                      spellCheck={false}
                      autoComplete="off"
                      placeholder="例如 tools/MyTool 或绝对目录路径"
                      className="w-full bg-transparent px-2.5 py-1.5 font-mono text-xs text-ink-primary outline-none placeholder:font-sans placeholder:text-ink-subtle disabled:opacity-60"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleBrowse()}
                    disabled={busy || probing}
                    className="optical-btn-tonal inline-flex h-8 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-full px-3 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
                    浏览目录
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleProbe()}
                    disabled={busy || probing || !rootDir.trim()}
                    className="optical-btn-tonal inline-flex h-8 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-full px-3 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <Search className="h-3.5 w-3.5" aria-hidden="true" />
                    {probing ? "探测中…" : "探测目录"}
                  </button>
                </div>
                <p className="mt-1.5 text-[11px] leading-4 text-ink-muted">
                  相对路径会基于 GAB 便携目录或当前工作目录解析；留空可继续手动填写各路径。
                </p>
              </div>

              <div>
                <span className="gab-eyebrow">适配器绑定 (adapter_id)</span>
                <OpticalSelect
                  options={adapterOptions}
                  value={adapterId}
                  onChange={(nextAdapterId) => {
                    setAdapterId(nextAdapterId);
                    if (error) setError(null);
                  }}
                  ariaLabel="选择适配器"
                  placeholder={adaptersLoading ? "加载适配器中…" : AUTO_ADAPTER_LABEL}
                  disabled={busy || adaptersLoading}
                  size="md"
                  className="mt-1.5 w-full"
                  triggerClassName="w-full"
                />
                {selectedAdapter?.description ? (
                  <p className="mt-1.5 text-[11px] leading-4 text-ink-muted">
                    {selectedAdapter.description}
                  </p>
                ) : null}
                {adapterLoadError ? (
                  <p
                    className="mt-1.5 text-[11px] leading-4 text-status-warning"
                    role="alert"
                  >
                    {adapterLoadError}
                  </p>
                ) : null}
              </div>

              <div>
                <span className="gab-eyebrow">
                  单卡执行模式覆盖 (execution_mode_override)
                </span>
                <div className="mt-1.5">
                  <OpticalSegmentedControl<ExecutionModeOverride>
                    options={EXECUTION_MODE_OPTIONS}
                    value={executionModeOverride}
                    onChange={setExecutionModeOverride}
                    ariaLabel="单卡执行模式覆盖"
                  />
                </div>
                <p className="mt-1.5 text-[11px] leading-4 text-ink-muted">
                  仅覆盖当前脚本卡片的执行方式，不会修改适配器本身的默认模式。
                </p>
              </div>

              <div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="gab-eyebrow">适配器契约预览</span>
                  <span className="rounded-full bg-surface-1 px-2 py-0.5 text-[10px] font-medium text-ink-muted">
                    7 维契约
                  </span>
                </div>
                <div className="mt-1.5 rounded-xl bg-surface-1 p-3">
                  {!trimmedAdapterId ? (
                    <div className="rounded-lg bg-surface-2 p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-xs font-medium text-ink-primary">
                          自动识别匹配适配器
                        </p>
                        <span className="rounded-full bg-accent-bg px-2 py-0.5 text-[10px] font-medium text-ink-primary">
                          AUTO MATCH
                        </span>
                      </div>
                      <p className="mt-1.5 text-[11px] leading-5 text-ink-muted">
                        点击「保存并应用」后，系统将根据上方探测根目录中的特征文件自动匹配评分最高的已注册适配器（未命中专属特征时自动回退至通用标准适配器），并立即探测回填 CLI/GUI 入口、默认参数、Web 地址与版本号。
                      </p>
                    </div>
                  ) : adapterDetailLoading ? (
                    <p className="text-[11px] leading-4 text-ink-muted">
                      正在加载适配器详情…
                    </p>
                  ) : adapterDetailError ? (
                    <p
                      role="alert"
                      className="break-words text-[11px] leading-4 text-status-warning"
                    >
                      读取适配器详情失败：{adapterDetailError}
                    </p>
                  ) : adapterDetail ? (
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      {contractSections.map((section, index) => (
                        <section
                          key={section.key}
                          className={`min-w-0 rounded-lg bg-surface-2 p-2.5 ${
                            section.key === "takeover" ||
                            section.key === "config"
                              ? "sm:col-span-2"
                              : ""
                          }`}
                        >
                          <div className="flex items-center gap-1.5">
                            <span
                              className="optical-tabular font-mono text-[10px] text-ink-muted"
                              aria-hidden="true"
                            >
                              [{index + 1}]
                            </span>
                            <h3 className="text-[11px] font-medium text-ink-primary">
                              {section.title}
                            </h3>
                          </div>
                          <dl className="mt-1.5 space-y-1">
                            {section.rows.map((row) => (
                              <div
                                key={row.label}
                                className="grid grid-cols-[84px_minmax(0,1fr)] gap-2 text-[11px] leading-4"
                              >
                                <dt className="text-ink-muted">{row.label}</dt>
                                <dd
                                  className={
                                    row.mono
                                      ? "min-w-0 break-all font-mono text-ink-primary"
                                      : "min-w-0 break-words text-ink-primary"
                                  }
                                >
                                  {row.value}
                                </dd>
                              </div>
                            ))}
                          </dl>
                        </section>
                      ))}
                    </div>
                  ) : (
                    <p className="text-[11px] leading-4 text-ink-muted">
                      暂无适配器契约信息。
                    </p>
                  )}
                </div>
              </div>

              <div>
                <span className="gab-eyebrow">探测回填预览区</span>
                <div className="mt-1.5 rounded-xl bg-surface-1 p-3">
                  {!inspectResult ? (
                    <p className="text-[11px] leading-4 text-ink-muted">
                      点击「探测目录」后，将在此处显示自动探测到的适配器、可执行路径、默认参数与更新源。
                    </p>
                  ) : !inspectResult.valid ? (
                    <div role="alert">
                      <p className="text-xs font-medium text-ink-primary">
                        目录探测未通过
                      </p>
                      <p className="mt-1 break-words text-[11px] leading-4 text-status-warning">
                        {inspectResult.error || "未能识别有效的脚本工具目录"}
                      </p>
                    </div>
                  ) : (
                    <>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-medium text-ink-primary">
                          已探测到 {previewRows.length} 项结果
                        </span>
                        {inspectResult.is_portable ? (
                          <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full bg-surface-2 px-2 py-0.5 font-mono text-[10px] text-ink-muted">
                            便携路径
                          </span>
                        ) : null}
                      </div>
                      {previewRows.length > 0 ? (
                        <dl className="mt-2.5 space-y-1.5">
                          {previewRows.map((row) => (
                            <div
                              key={row.label}
                              className="grid grid-cols-[88px_minmax(0,1fr)] gap-2 text-[11px] leading-4"
                            >
                              <dt className="text-ink-muted">{row.label}</dt>
                              <dd
                                className={
                                  row.mono
                                    ? "min-w-0 break-all font-mono text-ink-primary"
                                    : "min-w-0 break-words text-ink-primary"
                                }
                              >
                                {row.value}
                              </dd>
                            </div>
                          ))}
                        </dl>
                      ) : (
                        <p className="mt-2 text-[11px] leading-4 text-ink-muted">
                          未探测到可回填字段，仍会保存已绑定的适配器与根目录。
                        </p>
                      )}

                      <div className="mt-3 flex items-start justify-between gap-3 border-t border-divider pt-3">
                        <div className="min-w-0">
                          <p className="text-xs font-medium text-ink-primary">
                            用探测结果自动回填路径、默认参数与更新源
                          </p>
                          <p className="mt-0.5 text-[11px] leading-4 text-ink-muted">
                            仅覆盖探测到的字段；脚本名称仅在留空或默认占位名时回填，不会改动游戏归属与任务序列覆写。
                          </p>
                        </div>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={autoFill}
                          aria-label="用探测结果自动回填路径、默认参数与更新源"
                          onClick={() => setAutoFill((value) => !value)}
                          className="optical-switch mt-0.5"
                        />
                      </div>
                    </>
                  )}
                </div>
              </div>
            </div>

            <div className="sticky bottom-0 z-10 flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-divider bg-surface-2 px-5 py-3.5">
              <span
                className="min-h-[16px] min-w-0 flex-1 text-[11px] leading-4 text-status-danger"
                role={error ? "alert" : undefined}
              >
                {error ?? ""}
              </span>
              <div className="flex shrink-0 flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleOpenAdapterCenter}
                  disabled={busy}
                  className="optical-btn-tonal inline-flex h-8 items-center justify-center whitespace-nowrap rounded-full px-3.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50"
                >
                  前往适配器中心编辑
                </button>
                <button
                  type="button"
                  onClick={handleClose}
                  disabled={busy}
                  className="optical-btn-tonal inline-flex h-8 min-w-[72px] items-center justify-center whitespace-nowrap rounded-full px-3.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={submitDisabled}
                  className="optical-btn-primary inline-flex h-8 min-w-[96px] items-center justify-center whitespace-nowrap rounded-full px-3.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {busy ? "保存中…" : "保存并应用"}
                </button>
              </div>
            </div>
          </form>
        </div>
      </div>
    </>,
    document.body
  );
}

export default ToolAdapterModal;
