import type {
  EmuLockWindowMode,
  ExecutionModeOverride,
  GameEntry,
  GamePlatform,
  PostLaunchWindowState,
  ProcessConfig,
  ProcessControlPolicy,
  ToolEntry,
  ToolUpdateConfig,
  UpdateMethod,
  WatchdogBlockActionMode,
  WatchdogConfig,
  WatchdogRetryGameAction,
  WatchdogStuckPolicy,
  WindowApplyScope,
  WindowControlConfig,
  WindowEngineHint,
  WindowLaunchArgsMode,
  WindowMode,
} from "../../api/types";

export interface ToolOption<T extends string = string> {
  value: T;
  label: string;
  description?: string;
}

export const GAME_PLATFORM_OPTIONS: ToolOption<GamePlatform>[] = [
  { value: "emulator", label: "安卓模拟器", description: "通过模拟器与 ADB 运行手游脚本" },
  { value: "pc", label: "PC 桌面客户端", description: "直接运行 PC 游戏客户端" },
];

export const PROCESS_POLICY_OPTIONS: ToolOption<ProcessControlPolicy>[] = [
  {
    value: "standard",
    label: "标准日常",
    description: "启动模拟器/游戏 -> 执行脚本 -> 完成后关闭模拟器与游戏释放内存",
  },
  {
    value: "pipeline",
    label: "流水线串联",
    description: "启动模拟器/游戏 -> 执行脚本 -> 仅关闭游戏并保持模拟器待命",
  },
  {
    value: "keep_alive",
    label: "前台常驻保活",
    description: "不自动开关模拟器与游戏，保持前台运行调试",
  },
  { value: "custom", label: "自定义管控", description: "自定义启动与终止触发条件" },
];

export const EXECUTION_MODE_OPTIONS: ToolOption<ExecutionModeOverride>[] = [
  { value: "", label: "跟随适配器默认", description: "使用适配器契约声明的默认执行模式" },
  { value: "cli", label: "CLI 执行", description: "调用无头命令行程序执行任务" },
  { value: "config_driven", label: "配置驱动", description: "通过临时覆写任务序列或黑盒配置驱动工具" },
  { value: "gui_observe", label: "GUI 观测", description: "拉起图形界面并观察其运行状态" },
];

export const WINDOW_SCOPE_OPTIONS: ToolOption<WindowApplyScope>[] = [
  { value: "off", label: "关闭", description: "不应用任何窗口控制" },
  { value: "automation_only", label: "仅任务自动拉起时", description: "只在脚本任务自动启动游戏时生效" },
];

export const WINDOW_MODE_OPTIONS: ToolOption<WindowMode>[] = [
  { value: "keep", label: "不干预", description: "保持游戏默认窗口模式" },
  { value: "windowed", label: "窗口化", description: "调整为指定尺寸的带边框窗口" },
  { value: "borderless", label: "无边框窗口", description: "去除标题栏与边框并调整客户区尺寸" },
  { value: "fullscreen", label: "全屏", description: "以全屏模式运行" },
];

export const WINDOW_ENGINE_OPTIONS: ToolOption<WindowEngineHint>[] = [
  { value: "auto", label: "自动识别", description: "根据目录与进程自动推断游戏引擎" },
  { value: "unity", label: "Unity", description: "按 Unity 引擎参数与窗口行为处理" },
  { value: "unreal", label: "Unreal", description: "按 Unreal 引擎参数与窗口行为处理" },
  { value: "custom", label: "自定义", description: "仅使用自定义启动参数，不注入引擎参数" },
];

export const WINDOW_LAUNCH_ARGS_MODE_OPTIONS: ToolOption<WindowLaunchArgsMode>[] = [
  { value: "preset", label: "按预设生成", description: "根据窗口模式与分辨率生成启动参数" },
  { value: "custom", label: "仅自定义参数", description: "仅使用自定义追加或覆写的启动参数" },
  { value: "none", label: "不注入参数", description: "不附加任何窗口控制启动参数" },
];

export const POST_LAUNCH_STATE_OPTIONS: ToolOption<PostLaunchWindowState>[] = [
  { value: "normal", label: "保持正常", description: "启动后保持窗口默认状态" },
  { value: "focus", label: "保持焦点", description: "启动后确保游戏窗口在前台获得焦点" },
  { value: "no_activate", label: "不抢焦点", description: "启动后不激活游戏窗口" },
  { value: "minimize", label: "最小化游戏", description: "启动后将游戏窗口最小化" },
];

export const EMU_LOCK_WINDOW_OPTIONS: ToolOption<EmuLockWindowMode>[] = [
  { value: "keep", label: "不干预", description: "保持模拟器默认窗口缩放行为" },
  { value: "lock", label: "锁定大小", description: "锁定模拟器窗口尺寸，禁止缩放" },
  { value: "unlock", label: "允许缩放", description: "解除锁定，允许自由缩放窗口" },
];

export const PC_RESOLUTION_PRESETS: ToolOption[] = [
  { value: "0x0", label: "不限制", description: "不修改游戏窗口分辨率" },
  { value: "1280x720", label: "1280 × 720 (HD)", description: "720p 窗口化" },
  { value: "1600x900", label: "1600 × 900 (HD+)", description: "900p 窗口化" },
  { value: "1920x1080", label: "1920 × 1080 (FHD)", description: "1080p 窗口化" },
  { value: "2560x1440", label: "2560 × 1440 (QHD)", description: "2K 窗口化" },
];

export const EMU_RESOLUTION_PRESETS: ToolOption[] = [
  { value: "0x0@0", label: "不修改", description: "不修改模拟器安卓内部分辨率与 DPI" },
  { value: "1280x720@240", label: "1280 × 720 @ 240 DPI", description: "常用 720p 模拟器分辨率" },
  { value: "1600x900@240", label: "1600 × 900 @ 240 DPI", description: "常用 900p 模拟器分辨率" },
  { value: "1920x1080@320", label: "1920 × 1080 @ 320 DPI", description: "常用 1080p 模拟器分辨率" },
];

export const WATCHDOG_STUCK_POLICY_OPTIONS: ToolOption<WatchdogStuckPolicy>[] = [
  {
    value: "terminate_and_next",
    label: "终止并继续下一个任务",
    description: "终止当前任务，清理后继续序列中的下一个任务",
  },
  { value: "abort_queue", label: "终止并中止整个队列", description: "终止当前任务并中止整个任务队列" },
  { value: "ignore", label: "仅生成异常报告", description: "忽略异常，不强行终止任务" },
];

export const WATCHDOG_RETRY_GAME_OPTIONS: ToolOption<WatchdogRetryGameAction>[] = [
  { value: "keep_game", label: "保持游戏运行", description: "仅重启脚本，维持游戏/模拟器运行" },
  { value: "restart_game", label: "重启游戏后重试", description: "清理并重启游戏/模拟器后再重启脚本" },
];

export const WATCHDOG_BLOCK_MODE_OPTIONS: ToolOption<WatchdogBlockActionMode>[] = [
  { value: "soft_alert", label: "仅事后提示", description: "命中阻塞关键词时仅生成异常提示，不抢杀进程" },
  { value: "idle_confirm", label: "停滞确认后提前介入", description: "命中阻塞关键词且停滞 12 秒后提前介入" },
];

export const UPDATE_METHOD_OPTIONS: ToolOption<UpdateMethod>[] = [
  { value: "github_release", label: "GitHub Releases", description: "检测 GitHub Releases 最新版本并下载更新" },
  { value: "git_pull", label: "Git 拉取更新", description: "通过 Git 仓库拉取更新，适合 Git 源码版脚本" },
  { value: "builtin", label: "工具内置更新器", description: "调用第三方工具自带的更新程序或命令参数" },
];

function findOptionLabel<T extends string>(
  options: readonly ToolOption<T>[],
  value: string | undefined,
  fallback: string
): string {
  if (!value) return fallback;
  const normalized = value.trim().toLowerCase();
  const match = options.find((option) => option.value.toLowerCase() === normalized);
  if (match) return match.label;
  return normalized ? value.trim() : fallback;
}

export function getPlatformLabel(platform?: string): string {
  return findOptionLabel(GAME_PLATFORM_OPTIONS, platform, "安卓模拟器");
}

export function getProcessPolicyLabel(policy?: string): string {
  return findOptionLabel(PROCESS_POLICY_OPTIONS, policy, "标准日常");
}

export function getExecutionModeLabel(mode?: string): string {
  return findOptionLabel(EXECUTION_MODE_OPTIONS, mode, "跟随适配器默认");
}

const SHORT_ID_CHARS = "abcdefghijklmnopqrstuvwxyz0123456789";

function randomShortToken(length = 8): string {
  let token = "";
  for (let i = 0; i < length; i += 1) {
    token += SHORT_ID_CHARS[Math.floor(Math.random() * SHORT_ID_CHARS.length)];
  }
  return token;
}

export function generateToolShortId(prefix = "tool_"): string {
  return `${prefix}${randomShortToken(8)}`;
}

export function createDefaultWindowControl(): WindowControlConfig {
  return {
    apply_scope: "automation_only",
    engine_hint: "auto",
    launch_args_mode: "preset",
    window_mode: "keep",
    target_width: 0,
    target_height: 0,
    target_monitor: 0,
    custom_launch_args: "",
    win32_enforce: false,
    post_launch_state: "normal",
    pos_x: null,
    pos_y: null,
    emu_sync_resolution: false,
    emu_android_width: 0,
    emu_android_height: 0,
    emu_android_dpi: 0,
    emu_lock_window: "keep",
  };
}

export function createDefaultWatchdog(): WatchdogConfig {
  return {
    enabled: true,
    max_duration_minutes: 45,
    log_idle_minutes: 10,
    min_runtime_seconds: 5,
    on_stuck_policy: "terminate_and_next",
    max_retries: 1,
    on_retry_game_action: "keep_game",
    monitor_game_process: true,
    enable_log_events: true,
    block_action_mode: "soft_alert",
    game_restart_grace_seconds: 90,
    game_crash_confirm_seconds: 15,
    resident_mode: false,
    treat_game_exit_as_done: false,
    done_grace_seconds: 12,
    success_exit_codes: [0],
    log_complete_keywords: [],
    log_blocked_keywords: [],
  };
}

export function createDefaultToolUpdate(): ToolUpdateConfig {
  return {
    method: "github_release",
    github_repo: "",
    builtin_updater_cmd: "",
    branch: "main",
    current_version: "未知",
    latest_version: "未知",
    last_check_time: null,
  };
}

export function createEmptyGame(platform: GamePlatform = "emulator"): GameEntry {
  return {
    id: `game_${randomShortToken(8)}`,
    name: "",
    platform,
    icon_key: "generic",
    game_exec_path: "",
    emulator_dir: "",
    emulator_index: 0,
    android_package: "",
    adb_address: "",
    game_process_names: [],
    process_policy: "standard",
    policy_custom_config: {},
    window_control: createDefaultWindowControl(),
    enabled: true,
  };
}

function defaultToolName(gameName: string): string {
  const trimmed = gameName.trim();
  if (!trimmed) return "新工具";
  const shortGameName = trimmed.split(/[\s(（]/)[0] || trimmed;
  return `${shortGameName}工具`;
}

export function createEmptyToolEntry(
  gameId = "",
  gameName = ""
): ToolEntry {
  return {
    id: generateToolShortId("tool_"),
    game_id: gameId,
    name: defaultToolName(gameName),
    adapter_id: "generic",
    root_dir: "",
    cli_exec_path: "",
    gui_exec_path: "",
    web_ui_url: "",
    require_admin: false,
    update: createDefaultToolUpdate(),
    notes: "",
  };
}

export const createEmptyTool = createEmptyToolEntry;

export function createEmptyProcess(
  toolId: string,
  name?: string
): ProcessConfig {
  return {
    id: generateToolShortId("proc_"),
    tool_id: toolId,
    name: name?.trim() || "新流程",
    enabled: true,
    execution_mode_override: "",
    cli_args: "",
    gui_args: "",
    external_log_path: "",
    emulator_index_override: null,
    process_policy_override: null,
    policy_custom_config_override: null,
    window_control_override: null,
    config_override_enabled: false,
    config_override_mode: "sequence",
    config_sequence_key: "",
    config_instance_id: "",
    task_overrides: [],
    blackbox_profile_files: [],
    watchdog: createDefaultWatchdog(),
    notes: "",
    last_run_time: null,
    last_status: "idle",
  };
}

function buildUniqueCloneName(rawName: string, existingNames: readonly string[]): string {
  const trimmed = rawName.trim() || "未命名脚本";
  const match = trimmed.match(/^(.*?)(?:\s*(?:[（(]流程\s*(\d+)[)）]|流程\s*(\d+)))?$/);
  const base = (match && match[1] ? match[1].trim() : trimmed) || "未命名脚本";
  const digits = match ? (match[2] ?? match[3]) : undefined;
  let index = digits ? Number.parseInt(digits, 10) + 1 : 2;
  if (!Number.isFinite(index) || index < 2) index = 2;

  const taken = new Set(existingNames);
  let candidate = `${base} 流程 ${index}`;
  while (taken.has(candidate)) {
    index += 1;
    candidate = `${base} 流程 ${index}`;
  }
  return candidate;
}

export function cloneSiblingProcess(
  source: ProcessConfig,
  existingNames: readonly string[]
): ProcessConfig {
  const watchdog: WatchdogConfig = {
    ...source.watchdog,
    success_exit_codes: [...(source.watchdog?.success_exit_codes ?? [0])],
    log_complete_keywords: [...(source.watchdog?.log_complete_keywords ?? [])],
    log_blocked_keywords: [...(source.watchdog?.log_blocked_keywords ?? [])],
  };

  return {
    ...source,
    id: generateToolShortId("proc_"),
    name: buildUniqueCloneName(source.name, existingNames),
    ...(source.task_overrides
      ? { task_overrides: source.task_overrides.map((item) => ({ ...item })) }
      : {}),
    ...(source.blackbox_profile_files
      ? {
          blackbox_profile_files: source.blackbox_profile_files.map((item) => ({
            ...item,
          })),
        }
      : {}),
    watchdog,
    last_run_time: null,
    last_status: "idle",
  };
}

export function normalizeProcessNames(input: string | readonly string[]): string[] {
  const rawItems = typeof input === "string" ? input.split(/[\r\n,，;；]+/) : input;
  const seen = new Set<string>();
  const result: string[] = [];

  for (const item of rawItems) {
    const cleaned = String(item)
      .trim()
      .replace(/^["']+|["']+$/g, "")
      .trim();
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(cleaned);
  }
  return result;
}

export function formatWatchdogSummary(watchdog?: Partial<WatchdogConfig>): string {
  if (!watchdog || watchdog.enabled === false) return "未启用看门狗";
  const maxDuration = watchdog.max_duration_minutes ?? 45;
  const logIdle = watchdog.log_idle_minutes ?? 10;
  const retries = watchdog.max_retries ?? 1;
  const policy = findOptionLabel(
    WATCHDOG_STUCK_POLICY_OPTIONS,
    watchdog.on_stuck_policy,
    "终止并继续下一个任务"
  );
  return `超时 ${maxDuration}m / 静默 ${logIdle}m / 重试 ${retries} 次 / ${policy}`;
}

export function normalizeDirPath(path?: string): string {
  if (!path) return "";
  let normalized = path
    .trim()
    .replace(/^["']+|["']+$/g, "")
    .trim();
  if (!normalized) return "";

  normalized = normalized.replace(/\//g, "\\");
  const isUnc = normalized.startsWith("\\\\");
  normalized = normalized.replace(/\\{2,}/g, "\\");
  if (isUnc) normalized = `\\${normalized}`;

  if (/^[A-Za-z]:\\$/.test(normalized)) return normalized;
  const stripped = normalized.replace(/\\+$/, "");
  if (/^[A-Za-z]:$/.test(stripped)) return `${stripped}\\`;
  return stripped;
}

export const POLICY_SHORT_LABELS: Record<ProcessControlPolicy, string> = {
  standard: "标准闭环",
  pipeline: "流水线",
  keep_alive: "保活调试",
  custom: "自定义",
};

export const POLICY_DESCRIPTIONS: Record<ProcessControlPolicy, string> = {
  standard: "启动模拟器/游戏并执行脚本，完成后关闭模拟器与游戏释放内存。",
  pipeline: "启动模拟器/游戏并执行脚本，完成后仅关闭游戏并保持模拟器待命。",
  keep_alive: "不自动拉起或关闭模拟器/游戏，保持前台运行调试。",
  custom: "按下方自定义启动与终态清理条件执行。",
};

export function formatVersionLabel(raw?: string | null): string {
  const text = (raw ?? "").trim();
  if (!text || text === "未知" || text === "未检测") return "";
  if (/^v\d/i.test(text)) return text;
  if (text.toLowerCase().startsWith("git@")) return text;
  return `v${text}`;
}

export function splitGitDescribeVersion(raw?: string | null): {
  base: string;
  ahead: number;
  sha: string;
} {
  const cleaned = (raw ?? "").trim();
  const match = cleaned.match(/^(.+?)-(\d+)-g([0-9a-fA-F]{4,40})(?:-dirty)?$/);
  if (match && match[1] && match[2] && match[3]) {
    return {
      base: match[1].trim(),
      ahead: Number.parseInt(match[2], 10) || 0,
      sha: match[3].toLowerCase(),
    };
  }
  return { base: cleaned, ahead: 0, sha: "" };
}

function extractCommitSha(raw?: string | null): string {
  const cleaned = (raw ?? "").trim();
  const gitMatch = cleaned.match(/^git@([0-9a-fA-F]{4,40})\b/i);
  if (gitMatch && gitMatch[1]) return gitMatch[1].toLowerCase();
  return splitGitDescribeVersion(cleaned).sha;
}

function isSameCommitSha(a: string, b: string): boolean {
  const la = a.trim().toLowerCase();
  const lb = b.trim().toLowerCase();
  if (!la || !lb) return false;
  if (Math.min(la.length, lb.length) >= 7) {
    return la.startsWith(lb) || lb.startsWith(la);
  }
  return la === lb;
}

/**
 * Semver + git-describe aware version comparison mirroring backend
 * `gab/services/github_release_client.py:is_newer_version`.
 * Prevents false "update available" warnings when local is ahead of the release
 * tag (e.g. `v2.6.2-25-g0c8be82a` vs `v2.6.2`).
 */
export function isNewerVersion(
  currentVer?: string | null,
  latestVer?: string | null
): boolean {
  const cur = (currentVer ?? "").trim();
  const lat = (latestVer ?? "").trim();
  if (
    !cur ||
    cur === "未知" ||
    cur === "未检测" ||
    cur === "待导入目录检测" ||
    !lat ||
    lat === "未知" ||
    lat === "未检测"
  ) {
    return false;
  }

  if (cur.toLowerCase().startsWith("git@")) {
    if (lat.toLowerCase().startsWith("git@")) {
      return !isSameCommitSha(extractCommitSha(cur), extractCommitSha(lat));
    }
    return true;
  }

  const { base: curBase } = splitGitDescribeVersion(cur);
  const parseSemver = (
    ver: string
  ): { nums: number[]; suffix: string } | null => {
    const match = ver.match(/^v?(\d+(?:\.\d+)*)(.*)$/i);
    if (!match || !match[1]) return null;
    const nums = match[1].split(".").map((n) => Number.parseInt(n, 10));
    if (nums.some((n) => !Number.isFinite(n))) return null;
    return { nums, suffix: (match[2] ?? "").trim() };
  };

  const cParsed = parseSemver(curBase);
  const lParsed = parseSemver(lat);
  if (cParsed && lParsed) {
    const maxLen = Math.max(cParsed.nums.length, lParsed.nums.length);
    for (let i = 0; i < maxLen; i += 1) {
      const cVal = cParsed.nums[i] ?? 0;
      const lVal = lParsed.nums[i] ?? 0;
      if (lVal !== cVal) return lVal > cVal;
    }
    if (cParsed.suffix && !lParsed.suffix) return true;
    if (!cParsed.suffix && lParsed.suffix) return false;
    return lParsed.suffix !== cParsed.suffix;
  }

  return lat.replace(/^v/i, "") !== curBase.replace(/^v/i, "");
}

/**
 * Formats git-describe strings (e.g. `v2.6.2-25-g0c8be82a`) into compact
 * human-readable labels (`v2.6.2 (+25)`) while keeping regular tags untouched.
 */
export function formatVersionDisplay(raw?: string | null): string {
  const labeled = formatVersionLabel(raw);
  if (!labeled) return "";
  const { base, ahead } = splitGitDescribeVersion(labeled);
  if (ahead > 0 && base) {
    return `${formatVersionLabel(base)} (+${ahead})`;
  }
  return labeled;
}

export function computeToolGroupKey(tool: { id: string; root_dir?: string | null }): string {
  const raw = (tool.root_dir ?? "").trim();
  if (!raw) return `standalone:${tool.id}`;
  const normalized = normalizeDirPath(raw)
    .replace(/\//g, "\\")
    .replace(/\\{2,}/g, "\\")
    .replace(/\\+$/, "")
    .toLowerCase();
  return normalized || `standalone:${tool.id}`;
}

export function rootDirBasename(rootDir?: string): string {
  const normalized = normalizeDirPath(rootDir ?? "");
  const stripped = normalized.replace(/[\\/]+$/, "");
  if (!stripped) return "";
  const parts = stripped.split(/[\\/]/).filter((part) => part.length > 0);
  return parts[parts.length - 1] ?? "";
}

export function isToolsDirPath(rootDir?: string): boolean {
  const raw = (rootDir ?? "").trim();
  if (!raw) return false;
  const normalized = raw.replace(/\//g, "\\").toLowerCase();
  return (
    normalized === "tools" ||
    normalized.startsWith("tools\\") ||
    normalized.includes("\\tools\\")
  );
}
