/**
 * Shared API and realtime payload contracts for the GAB React frontend.
 * Shapes mirror the FastAPI backend responses in `gab/api/routers/*`.
 */

export type NavView = "dashboard" | "tools" | "webui" | "settings";

export type RealtimeConnectionState =
  | "connecting"
  | "connected"
  | "reconnecting"
  | "polling"
  | "disconnected";

export interface SystemInstanceInfo {
  pid: number;
  base_dir: string;
  is_admin: boolean;
  web_exists: boolean;
  running_tools_count: number;
  queue_running: boolean;
  runtime_listen_host?: string;
  runtime_port?: number;
  configured_listen_host?: string;
  configured_port?: number;
  remote_enabled?: boolean;
  remote_listening?: boolean;
  needs_restart?: boolean;
}

export interface RemoteAuthStatus {
  api_version?: string;
  is_local: boolean;
  auth_required: boolean;
  authenticated: boolean;
  remote_enabled: boolean;
  server_id?: string;
  server_name?: string;
  device_id?: string;
  expires_at?: number;
}

export interface TrayStatus {
  supported: boolean;
  active: boolean;
  state?: string;
  tooltip?: string;
  is_admin?: boolean;
}

export interface BootAutostartStatus {
  available?: boolean;
  registered?: boolean;
  enabled?: boolean;
  task_name?: string;
  state_label?: string;
  highest_privilege?: boolean;
  is_admin?: boolean;
}

export interface TrayStatusResponse {
  success?: boolean;
  tray?: TrayStatus;
  autostart?: BootAutostartStatus;
  available?: boolean;
  running?: boolean;
  supported?: boolean;
  active?: boolean;
  state?: string;
  tooltip?: string;
  is_admin?: boolean;
}

export interface RunningToolSnapshot {
  tool_id: string;
  tool_name: string;
  target_label?: string;
  run_id?: string;
  phase?: string;
  pid?: number;
  elapsed_seconds?: number;
  idle_seconds?: number;
  max_duration_seconds?: number;
  log_idle_limit_seconds?: number;
  attempt?: number;
  max_attempts?: number;
  mode_label?: string;
  run_kind?: "task" | "service" | string;
  web_port?: number;
  trigger_source?: string;
  source_label?: string;
  log_channel_mode?: string;
  game_alive?: boolean;
  game_status_label?: string;
  game_crashed?: boolean;
  command_line?: string;
}

export type PostAction =
  | "none"
  | "close_games"
  | "close_gab_window"
  | "exit_gab"
  | "system_sleep"
  | "system_shutdown";

export type ActionCondition = "always" | "on_success" | "on_failure";

export type ScheduleMode = "daily" | "weekly" | "interval" | "monthly" | "once";

export type ScheduleTargetType = "queue" | "tool";

export interface SequenceStep {
  step_id: string;
  tool_id: string;
  wait_after_seconds: number;
}

export interface TaskQueueConfig {
  id: string;
  name: string;
  steps: SequenceStep[];
  post_action: PostAction;
  action_condition: ActionCondition;
}

export interface ScheduleItem {
  id: string;
  name: string;
  enabled: boolean;
  target_type: ScheduleTargetType;
  target_id: string;
  schedule_mode: ScheduleMode;
  daily_time: string;
  interval_minutes: number;
  interval_window_enabled: boolean;
  interval_window_start: string;
  interval_window_end: string;
  weekdays: number[];
  month_days: number[];
  monthly_last_day: boolean;
  once_datetime: string;
  last_triggered_date?: string | null;
  last_triggered_ts?: number;
  post_action: PostAction;
  action_condition: ActionCondition;
  sync_to_windows: boolean;
  wake_to_run: boolean;
}

export interface WindowsSyncResult {
  success: boolean;
  method?: string;
  task_name?: string;
  next_run_time?: string | null;
  message?: string;
  error?: string;
}

export interface SaveQueueResponse {
  success: boolean;
  queue?: TaskQueueConfig;
  message?: string;
  error?: string;
}

export interface SaveScheduleResponse {
  success: boolean;
  schedule?: ScheduleItem;
  windows_sync?: WindowsSyncResult;
  message?: string;
  error?: string;
}

export interface DeleteScheduleResponse {
  success: boolean;
  windows_sync?: WindowsSyncResult;
  message?: string;
  error?: string;
}

export interface QueueState {
  running: boolean;
  queue_name?: string;
  current_step_index?: number;
  total_steps?: number;
  current_tool_name?: string;
  wait_remaining_seconds?: number;
  wait_total_seconds?: number;
  next_tool_name?: string;
  queue_id?: string | null;
  current_tool_id?: string | null;
  schedule_id?: string | null;
  schedule_name?: string | null;
  step_results?: Record<string, string>;
  stop_requested?: boolean;
}

export interface ScheduleState {
  schedule_id: string;
  schedule_name?: string;
  phase_label?: string;
  current_tool_name?: string;
  started_at?: string;
  running?: boolean;
  target_type?: ScheduleTargetType;
  target_id?: string;
  status?: string;
  current_tool_id?: string | null;
  stop_requested?: boolean;
}

export interface AnomalyReport {
  id: string;
  timestamp: string;
  tool_id?: string;
  tool_name?: string;
  anomaly_type:
    | "timeout_stuck"
    | "log_idle_stuck"
    | "crash_exit"
    | "start_failed"
    | string;
  summary: string;
  runtime_seconds?: number;
  exit_code?: number | null;
  policy_taken?: string;
  tail_logs?: string[];
  resolved?: boolean;
}

export interface RunHistoryRecord {
  run_id: string;
  tool_id?: string;
  tool_name: string;
  game_id?: string | null;
  game_name?: string | null;
  managed_tool_id?: string | null;
  start_time?: string;
  end_time?: string;
  status: string;
  effective_status?: string;
  duration_seconds?: number;
  trigger_source?: string;
  exit_code?: number | null;
  command_line?: string;
  log_file?: string;
  anomaly_id?: string | null;
  summary?: string;
}

export interface HistoryCalendarDay {
  date: string;
  total: number;
  completed: number;
  failed: number;
  stuck: number;
  terminated: number;
  running: number;
  abnormal: number;
  total_duration_seconds: number;
  unique_processes: number;
}

export interface HistoryCalendarSummary {
  total_runs: number;
  active_days: number;
  completed: number;
  failed: number;
  stuck: number;
  terminated: number;
  running: number;
  abnormal: number;
  success_rate: number | null;
  total_duration_seconds: number;
  avg_daily_duration_seconds: number;
  max_daily_runs: number;
  longest_streak_days: number;
  current_streak_days: number;
}

export interface HistoryCalendarResponse {
  success: boolean;
  month: string;
  today: string;
  available_months: string[];
  summary: HistoryCalendarSummary;
  days: HistoryCalendarDay[];
}

export interface HistoryCalendarYearResponse {
  success: boolean;
  year: number;
  today: string;
  available_years: number[];
  summary: HistoryCalendarSummary;
  days: HistoryCalendarDay[];
}

export interface GetHistoryCalendarOptions {
  month?: string;
  gameId?: string;
  toolId?: string;
  status?: string;
  signal?: AbortSignal;
}

export interface GetHistoryCalendarYearOptions {
  year?: number;
  gameId?: string;
  toolId?: string;
  status?: string;
  signal?: AbortSignal;
}

export interface HistoryQueryResponse {
  success: boolean;
  date?: string | null;
  month?: string | null;
  total: number;
  records: RunHistoryRecord[];
}

export interface QueryHistoryOptions {
  date?: string;
  month?: string;
  gameId?: string;
  toolId?: string;
  status?: string;
  limit?: number;
  signal?: AbortSignal;
}

export interface HistoryLogResponse {
  success: boolean;
  run_id: string;
  tool_name?: string;
  start_time?: string;
  status?: string;
  duration_seconds?: number;
  log_path?: string;
  path?: string;
  command_line?: string;
  content: string;
  truncated?: boolean;
  total_bytes?: number;
  returned_bytes?: number;
  error?: string | null;
}

export interface GetHistoryLogOptions {
  tailBytes?: number;
  tailLines?: number;
  full?: boolean;
  signal?: AbortSignal;
}

export interface GameProcessItem {
  pid: number;
  name: string;
  display_name?: string;
  memory_mb?: number;
  uptime_sec?: number;
  uptime_str?: string;
  status?: string;
  role?: string;
  ports?: number[];
  entry_label?: string;
  tool_id?: string;
  is_adb?: boolean;
  adb_address?: string;
  android_package?: string;
  emu_dir?: string;
  emulator_index?: number;
}

export interface GameProcessesPayload {
  summary: {
    total_running: number;
    total_memory_mb: number;
  };
  emulators: GameProcessItem[];
  games: GameProcessItem[];
  tools: GameProcessItem[];
  others: GameProcessItem[];
  tool_presence?: Record<string, unknown>;
  cached?: boolean;
  stale?: boolean;
  refreshing?: boolean;
  updated_at?: number;
}

export interface GameProcessesResponse {
  success?: boolean;
  data: GameProcessesPayload;
  cached: boolean;
  stale: boolean;
  refreshing: boolean;
  updated_at: number;
}

export interface GetGameProcessesOptions {
  refresh?: boolean;
  signal?: AbortSignal;
}

// ---------------------------------------------------------------------------
// Phase 2B: Games & Tools Workspace contracts
// ---------------------------------------------------------------------------

export type GamePlatform = "emulator" | "pc";

export type ProcessControlPolicy =
  | "standard"
  | "pipeline"
  | "keep_alive"
  | "custom";

export type ProcessPolicyKey = ProcessControlPolicy;

export type WindowApplyScope = "off" | "automation_only" | "always";

export type WindowEngineHint = "auto" | "unity" | "unreal" | "custom";

export type WindowLaunchArgsMode = "preset" | "custom" | "none";

export type WindowMode = "keep" | "borderless" | "windowed" | "fullscreen";

export type PostLaunchWindowState =
  | "normal"
  | "focus"
  | "no_activate"
  | "minimize";

export type EmuLockWindowMode = "keep" | "lock" | "unlock";

export type ExecutionModeOverride =
  | ""
  | "cli"
  | "config_driven"
  | "gui_observe";

export type WatchdogStuckPolicy =
  | "terminate_and_next"
  | "ignore"
  | "abort_queue";

export type WatchdogRetryGameAction = "keep_game" | "restart_game";

export type WatchdogBlockActionMode = "soft_alert" | "idle_confirm";

export type ConfigOverrideMode = "sequence" | "blackbox";

export type UpdateMethod = "github_release" | "builtin" | "git_pull";

export interface WindowControlConfig {
  apply_scope: WindowApplyScope;
  engine_hint: WindowEngineHint;
  launch_args_mode: WindowLaunchArgsMode;
  window_mode: WindowMode;
  target_width: number;
  target_height: number;
  target_monitor: number;
  custom_launch_args: string;
  win32_enforce: boolean;
  post_launch_state: PostLaunchWindowState;
  pos_x?: number | null;
  pos_y?: number | null;
  emu_sync_resolution: boolean;
  emu_android_width: number;
  emu_android_height: number;
  emu_android_dpi: number;
  emu_lock_window: EmuLockWindowMode;
}

export interface GameEntry {
  id: string;
  name: string;
  platform?: GamePlatform;
  icon_key?: string;
  game_exec_path?: string;
  emulator_dir?: string;
  emulator_index?: number | null;
  android_package?: string;
  adb_address?: string;
  game_process_names?: string[];
  process_policy?: ProcessControlPolicy;
  process_control?: Record<string, unknown>;
  policy_custom_config?: Record<string, unknown>;
  window_control?: WindowControlConfig;
  enabled?: boolean;
}

export interface WatchdogConfig {
  enabled: boolean;
  max_duration_minutes: number;
  log_idle_minutes: number;
  min_runtime_seconds: number;
  on_stuck_policy: WatchdogStuckPolicy;
  max_retries: number;
  on_retry_game_action: WatchdogRetryGameAction;
  monitor_game_process: boolean;
  enable_log_events: boolean;
  block_action_mode: WatchdogBlockActionMode;
  game_restart_grace_seconds: number;
  game_crash_confirm_seconds: number;
  resident_mode: boolean;
  treat_game_exit_as_done: boolean;
  done_grace_seconds: number;
  success_exit_codes: number[];
  log_complete_keywords: string[];
  log_blocked_keywords: string[];
}

export interface ToolUpdateConfig {
  method: UpdateMethod;
  github_repo: string;
  builtin_updater_cmd: string;
  branch: string;
  current_version: string;
  latest_version: string;
  last_check_time?: string | null;
}

export interface TaskOverrideItem {
  id: string;
  name?: string;
  label?: string;
  enabled: boolean;
  [key: string]: unknown;
}

export interface ToolCliOption {
  kind?: string;
  flag: string;
  short?: string;
  long?: string;
  takes_value?: boolean;
  value_hint?: string;
  display?: string;
  label?: string;
  desc?: string;
  recommended?: boolean;
  default?: boolean;
  source?: string;
}

export interface ToolCliPreset {
  name?: string;
  label?: string;
  args?: string;
  desc?: string;
  description?: string;
}

export interface CliInspectPreset extends ToolCliPreset {
  name: string;
  args: string;
  desc?: string;
}

export interface CliInspectOption {
  kind?: string;
  flag: string;
  short?: string;
  long?: string;
  takes_value?: boolean;
  value_hint?: string;
  display?: string;
  label?: string;
  desc?: string;
  recommended?: boolean;
  default?: boolean;
  source?: string;
}

export interface CliInspectResult {
  success: boolean;
  error?: string;
  adapter_id?: string;
  adapter_name?: string;
  execution_mode?: string;
  supports_help_probe?: boolean;
  probe_status?: string;
  probe_message?: string;
  exec_path?: string;
  presets?: CliInspectPreset[];
  options?: CliInspectOption[];
  subcommands?: CliInspectOption[];
  raw_help?: string;
}

export interface ToolProcessSummary {
  id: string;
  name: string;
  enabled: boolean;
  execution_mode_override: ExecutionModeOverride;
  last_status: string;
  last_run_time: string | null;
  has_policy_override: boolean;
  has_window_override: boolean;
}

/** Tool entity (工具本体) — stored in `config.tools`; never carries process-only fields. */
export interface ToolEntry {
  id: string;
  game_id: string;
  name: string;
  adapter_id: string;
  root_dir: string;
  cli_exec_path: string;
  gui_exec_path: string;
  web_ui_url: string;
  require_admin: boolean;
  update: ToolUpdateConfig;
  notes: string;
  is_in_tools_dir?: boolean;
  process_ids?: string[];
  process_count?: number;
  processes?: ToolProcessSummary[];
}

/** Process preset (流程预设) — stored in `config.processes`, always belongs to a ToolEntry. */
export interface ProcessConfig {
  id: string;
  tool_id: string;
  name: string;
  enabled: boolean;
  execution_mode_override: ExecutionModeOverride;
  effective_execution_mode?: string;
  cli_args: string;
  gui_args: string;
  external_log_path: string;
  emulator_index_override: number | null;
  process_policy_override: ProcessPolicyKey | "" | null;
  policy_custom_config_override: Record<string, unknown> | null;
  window_control_override: WindowControlConfig | null;
  config_override_enabled: boolean;
  config_override_mode: ConfigOverrideMode;
  config_sequence_key: string;
  config_instance_id: string;
  task_overrides: TaskOverrideItem[];
  blackbox_profile_files: Array<Record<string, unknown>>;
  watchdog: WatchdogConfig;
  notes: string;
  last_run_time: string | null;
  last_status: string;
}

/** Runtime-combined view of a ProcessConfig + its parent ToolEntry (+ optional GameEntry). */
export interface ResolvedProcess extends ProcessConfig {
  tool_name: string;
  game_id: string;
  game_name: string;
  adapter_id: string;
  root_dir: string;
  cli_exec_path: string;
  gui_exec_path: string;
  web_ui_url: string;
  require_admin: boolean;
  update: ToolUpdateConfig;
}

export function resolveProcessView(
  process: ProcessConfig,
  tool?: ToolEntry | null,
  game?: GameEntry | null
): ResolvedProcess {
  const update: ToolUpdateConfig = tool?.update ?? {
    method: "github_release",
    github_repo: "",
    builtin_updater_cmd: "",
    branch: "main",
    current_version: "未知",
    latest_version: "未知",
    last_check_time: null,
  };
  return {
    ...process,
    tool_name: tool?.name ?? "",
    game_id: tool?.game_id ?? "",
    game_name: game?.name ?? "",
    adapter_id: tool?.adapter_id || "generic",
    root_dir: tool?.root_dir ?? "",
    cli_exec_path: tool?.cli_exec_path ?? "",
    gui_exec_path: tool?.gui_exec_path ?? "",
    web_ui_url: tool?.web_ui_url ?? "",
    require_admin: Boolean(tool?.require_admin),
    update,
  };
}

export interface SaveToolResponse {
  success: boolean;
  tool?: ToolEntry;
  error?: string;
}

export interface ToolsListResponse {
  success: boolean;
  tools: ToolEntry[];
  count: number;
}

export interface DeleteToolResponse {
  success: boolean;
  deleted_tool_id?: string;
  deleted_tool_ids?: string[];
  deleted_process_ids?: string[];
  deleted_count?: number;
  removed_queue_steps?: number;
  removed_schedules?: number;
  error?: string;
}

export interface SaveProcessResponse {
  success: boolean;
  process?: ProcessConfig;
  error?: string;
}

export interface ProcessesListResponse {
  success: boolean;
  processes: ProcessConfig[];
  count: number;
}

export interface DeleteProcessResponse {
  success: boolean;
  deleted_process_id?: string;
  deleted_process_ids?: string[];
  removed_queue_steps?: number;
  removed_schedules?: number;
  error?: string;
}

export interface ProcessConfigPreset {
  config_override_enabled: boolean;
  config_override_mode: ConfigOverrideMode;
  config_sequence_key: string;
  config_instance_id: string;
  task_overrides: TaskOverrideItem[];
  blackbox_profile_files: Array<Record<string, unknown>>;
  cli_args: string;
  gui_args: string;
}

export interface ProcessConfigPresetResponse {
  success: boolean;
  process?: ProcessConfig;
  config_preset?: ProcessConfigPreset;
  error?: string;
}

export interface SaveToolBlackboxProfileResponse extends SaveProcessResponse {
  blackbox_status?: ConfigSchemaBlackboxStatus[];
}

export interface SaveGameResponse {
  success: boolean;
  game?: GameEntry;
}

export interface DeleteGameResponse {
  success: boolean;
  error?: string;
}

export interface LaunchGameResponse {
  success: boolean;
  already_running?: boolean;
  mode?: string;
  message?: string;
  error?: string;
  pid?: number;
  target_exe?: string;
  merged_args?: string[];
}

export interface EmulatorPackagesResponse {
  success: boolean;
  error?: string;
  adb_address?: string;
  foreground?: string;
  packages?: string[];
}

export interface ProcessProbeCandidate {
  name: string;
  label: string;
  source: string;
  running: boolean;
  pid: number;
  memory_mb: number;
}

export interface ProbeProcessesResponse {
  success: boolean;
  platform?: GamePlatform;
  driver?: string;
  recommended?: string[];
  candidates?: ProcessProbeCandidate[];
  error?: string;
}

export interface PcEngineFingerprint {
  engine: string;
  engine_label: string;
  target_exe: string;
  working_dir: string;
  is_shortcut: boolean;
  shortcut_args: string;
  has_launcher_risk: boolean;
  warnings: string[];
  evidence: string[];
  suggestions: string[];
}

export interface PcLiveProcessProbe {
  pid: number;
  name: string;
  has_safe_args: boolean;
  safe_args: string[];
  has_redacted: boolean;
}

export interface ProbePcLaunchResponse {
  success: boolean;
  error?: string;
  fingerprint?: PcEngineFingerprint;
  live_processes?: PcLiveProcessProbe[];
}

export interface WindowInfo {
  hwnd: number;
  title: string;
  window_x: number;
  window_y: number;
  window_w: number;
  window_h: number;
  client_w: number;
  client_h: number;
  borderless: boolean;
  is_minimized: boolean;
  is_maximized: boolean;
}

export interface TestPcWindowResponse {
  success: boolean;
  error?: string;
  already_running?: boolean;
  pid?: number;
  engine?: string;
  cli_args?: string[];
  found?: boolean;
  hwnd?: number;
  title?: string;
  client_w?: number;
  client_h?: number;
  borderless?: boolean;
  applied?: boolean;
  degraded?: boolean;
  reason?: string;
  message?: string;
}

export interface EmulatorConsoleCapabilities {
  detected: boolean;
  driver_name: string;
  driver_label: string;
  console_exe: string;
  console_verified: boolean;
  supports_android_resolution: boolean;
  supports_read_resolution: boolean;
  supports_lock_window: boolean;
  supports_host_win32: boolean;
  warnings: string[];
}

export interface EmulatorInstanceWindowInfo {
  driver_name: string;
  index: number;
  instance_name: string;
  is_running: boolean;
  pid: number;
  top_hwnd: number;
  android_width: number;
  android_height: number;
  android_dpi: number;
  window: Partial<WindowInfo>;
}

export interface EmulatorPrelaunchResult {
  applied?: boolean;
  skipped?: boolean;
  skipped_running?: boolean;
  supported?: boolean;
  already_matched?: boolean;
  reason?: string;
}

export interface ProbeEmulatorWindowResponse {
  success: boolean;
  error?: string;
  capabilities?: EmulatorConsoleCapabilities;
  instance?: EmulatorInstanceWindowInfo;
}

export interface TestEmulatorWindowResponse {
  success: boolean;
  error?: string;
  already_running?: boolean;
  prelaunch?: EmulatorPrelaunchResult;
  found?: boolean;
  pid?: number;
  hwnd?: number;
  instance?: EmulatorInstanceWindowInfo;
  window?: Partial<WindowInfo>;
  applied?: boolean;
  degraded?: boolean;
  message?: string;
}

export interface ToolInspectResponse {
  valid: boolean;
  error?: string;
  adapter_id?: string;
  adapter_name?: string;
  execution_mode?: string;
  root_dir?: string;
  resolved_root_dir?: string;
  is_portable?: boolean;
  name?: string;
  cli_exec_path?: string;
  cli_args?: string;
  gui_exec_path?: string;
  gui_args?: string;
  web_ui_url?: string;
  takeover_mode?: string;
  external_log_path?: string;
  github_repo?: string;
  update_method?: string;
  current_version?: string;
  require_admin?: boolean;
  default_watchdog?: Partial<WatchdogConfig> | null;
  detected_features?: string[];
  cli_presets?: ToolCliPreset[];
  cli_options?: ToolCliOption[];
  cli_subcommands?: ToolCliOption[];
  cli_probe_status?: string;
  cli_probe_message?: string;
}

export interface ToolInspectCliResponse extends CliInspectResult {}

export interface ConfigSchemaInstance {
  id: string;
  dir?: string;
  label?: string;
  active?: boolean;
}

export interface ConfigSchemaTask {
  id: string;
  name?: string;
  label?: string;
  enabled: boolean;
  order?: number;
  meta?: string;
}

export interface ConfigSchemaSlot {
  key: string;
  label?: string;
  path: string;
  format?: string;
  exists: boolean;
  valid: boolean;
  size_bytes: number;
  error?: string;
}

export interface ConfigSchemaBlackboxStatus {
  rel_path: string;
  size_bytes: number;
  captured_at: string;
  status: string;
}

export interface ConfigSchemaTaskSequence {
  supported: boolean;
  found: boolean;
  error?: string;
  sequence_key?: string;
  sequence_label?: string;
  instance_mode?: string;
  storage_mode?: string;
  instances?: ConfigSchemaInstance[];
  instance_id?: string;
  instance_label?: string;
  cli_instance_hint?: string;
  source_path?: string;
  index_path?: string;
  label_source_paths?: string[];
  format?: string;
  tasks?: ConfigSchemaTask[];
  available_sequences?: Array<{ key: string; label: string }>;
}

export interface ToolConfigSchemaData {
  adapter_id: string;
  adapter_name: string;
  adapter_version?: string;
  schema_supported: boolean;
  has_task_sequence: boolean;
  description?: string;
  config_files?: ConfigSchemaSlot[];
  task_sequence?: ConfigSchemaTaskSequence;
  observation?: Record<string, unknown>;
  cli_parameters?: Record<string, unknown>;
  active_pids?: number[];
  process_active?: boolean;
  blackbox_status?: ConfigSchemaBlackboxStatus[];
}

export interface ToolConfigSchemaResponse {
  success: boolean;
  data?: ToolConfigSchemaData;
  error?: string;
}

export interface ToolConfigFileResponse {
  success: boolean;
  error?: string;
  key?: string;
  label?: string;
  path?: string;
  format?: string;
  size_bytes?: number;
  content?: unknown;
  raw_text?: string;
}

export interface ConfigSnapshotItem {
  snapshot_id: string;
  tool_id: string;
  kind: string;
  status: string;
  note: string;
  created_at: string;
  restored_at: string;
  files: string[];
}

export interface ToolSnapshotsResponse {
  success: boolean;
  snapshots: ConfigSnapshotItem[];
}

export interface RestoreConfigSnapshotResponse {
  success: boolean;
  error?: string;
  snapshot_id?: string;
  tool_id?: string;
  restored_files?: string[];
}

export interface ToolUpdateProgressResponse {
  tool_id?: string;
  sibling_tool_ids?: string[];
  root_key?: string;
  status: string;
  percent: number;
  speed_str?: string;
  message?: string;
  cancellable?: boolean;
  downloaded_bytes?: number;
  total_bytes?: number;
  asset_name?: string;
  new_version?: string;
  updated_at?: number;
  error?: string | null;
}

export interface ToolUpdateCancelResponse {
  success: boolean;
  status?: string;
  tool_id?: string;
  message?: string;
  error?: string;
}

export interface ToolUpdateTasksResponse {
  success: boolean;
  tasks: Record<string, ToolUpdateProgressResponse>;
}

export interface ToolUpdateCheckResponse {
  success: boolean;
  error?: string;
  tool_id?: string;
  tool_name?: string;
  has_update?: boolean;
  current_version?: string;
  latest_version?: string;
  release_url?: string;
  release_notes?: string;
  download_assets?: Array<{
    name?: string;
    url?: string;
    size_mb?: number;
  }>;
  recommended_asset?: {
    name?: string;
    url?: string;
    size_mb?: number;
  } | null;
}

export interface ToolUpdateExecuteResponse {
  success: boolean;
  status?: string;
  message?: string;
  error?: string;
}

export interface ToolLaunchGuiResponse {
  success: boolean;
  already_running?: boolean;
  pid?: number;
  window?: ToolWindowTakeoverResponse | null;
  message?: string;
  error?: string;
  status_code?: number;
}

export interface ToolWebTakeoverResponse extends WebTakeoverResponse {
  already_running?: boolean;
  status_code?: number;
}

export interface ToolWindowTakeoverResponse {
  success: boolean;
  ready?: boolean;
  found?: boolean;
  supported?: boolean;
  already_running?: boolean;
  action?: string;
  hwnd?: number;
  pid?: number;
  title?: string;
  is_minimized?: boolean;
  is_maximized?: boolean;
  is_foreground?: boolean;
  windows_count?: number;
  message?: string;
  error?: string;
  status_code?: number;
}

export type AdapterDeleteAction = "none" | "reset" | "delete";
export type AdapterSourceLayer = "builtin" | "catalog" | "local";

export interface AdapterSummaryItem {
  adapter_id: string;
  name: string;
  version: string;
  author: string;
  description: string;
  has_cli_flags: boolean;
  supports_help_probe: boolean;
  supports_schema_edit: boolean;
  has_config_files: boolean;
  has_task_sequence: boolean;
  execution_mode: string;
  takeover_mode: string;
  web_enabled: boolean;
  web_launch_mode: string;
  web_single_instance: boolean;
  is_builtin: boolean;
  is_user_override?: boolean;
  is_deletable?: boolean;
  delete_action?: AdapterDeleteAction;
  source_layer?: AdapterSourceLayer;
  catalog_version?: string;
  min_gab_version?: string;
  tags?: string[];
  github_repo?: string;
  update_method?: string;
  installable?: boolean;
  default_install_folder?: string;
  install_notes?: string;
  cli_presets?: ToolCliPreset[];
  cli_options?: ToolCliOption[];
}

export type AdapterCatalogItemStatus =
  | "not_installed"
  | "installed"
  | "update_available"
  | "overridden_locally"
  | "incompatible";

export interface AdapterCatalogItem {
  adapter_id: string;
  name: string;
  version: string;
  author: string;
  description: string;
  min_gab_version?: string;
  compatible: boolean;
  tags: string[];
  github_repo: string;
  update_method: string;
  installable: boolean;
  default_install_folder: string;
  install_notes: string;
  execution_mode: string;
  takeover_mode: string;
  path: string;
  download_url?: string;
  sha256: string;
  status: AdapterCatalogItemStatus;
  installed_version: string;
  has_catalog: boolean;
  has_local_override: boolean;
  update_available: boolean;
}

export interface AdapterCatalogResponse {
  success: boolean;
  catalog_url: string;
  catalog_version: number;
  generated_at?: string;
  current_gab_version: string;
  cached: boolean;
  stale: boolean;
  fetched_at: number;
  source_mode: string;
  warning?: string;
  adapters: AdapterCatalogItem[];
}

export interface AdapterCatalogInstallResponse {
  success: boolean;
  message?: string;
  adapter_id?: string;
  version?: string;
  sha256?: string;
  overridden_locally?: boolean;
  adapter?: AdapterDetailPayload | null;
  error?: string;
}

export interface AdapterCatalogUninstallResponse {
  success: boolean;
  adapter_id?: string;
  message?: string;
  error?: string;
}

export interface ToolInstallAssetItem {
  name: string;
  size: number;
  size_mb: number;
  browser_download_url: string;
  api_url?: string;
}

export interface ToolInstallPreviewResponse {
  success: boolean;
  adapter_id: string;
  adapter_name: string;
  github_repo: string;
  installable_declared: boolean;
  tag_name: string;
  release_url: string;
  published_at?: string;
  release_notes?: string;
  source: string;
  cached: boolean;
  rate_limit?: {
    limited: boolean;
    reset_at: number;
    remaining_seconds: number;
  };
  recommended_asset: ToolInstallAssetItem | null;
  zip_assets: ToolInstallAssetItem[];
  non_zip_assets: ToolInstallAssetItem[];
  has_supported_zip: boolean;
  unsupported_reason?: string;
  default_install_folder: string;
  default_portable_dir: string;
  strip_top_dir: string;
  install_notes?: string;
  error?: string;
}

export interface ToolInstallTaskSnapshot {
  install_id: string;
  adapter_id?: string;
  adapter_name?: string;
  tool_name?: string;
  game_id?: string;
  github_repo?: string;
  target_dir?: string;
  root_dir?: string;
  status: string;
  percent: number;
  downloaded_bytes?: number;
  total_bytes?: number;
  speed_str?: string;
  source_mode?: string;
  asset_name?: string;
  tag_name?: string;
  message: string;
  cancellable?: boolean;
  error?: string | null;
  install_notes?: string;
  tool?: ToolEntry;
  process?: ProcessConfig | null;
  updated_at?: number;
}

export interface ToolInstallStartRequest {
  adapter_id: string;
  game_id?: string;
  tool_name?: string;
  install_mode?: "portable" | "custom";
  folder_name?: string;
  custom_dir?: string;
  asset_name?: string;
  create_default_process?: boolean;
}

export interface ToolInstallStartResponse {
  success: boolean;
  install_id?: string;
  task?: ToolInstallTaskSnapshot;
  message?: string;
  error?: string;
}

export interface ToolInstallCancelResponse {
  success: boolean;
  install_id?: string;
  status?: string;
  message?: string;
  error?: string;
}

export interface AdaptersListResponse {
  success: boolean;
  adapters: AdapterSummaryItem[];
}

export interface LocalDiscoveryManagedTool {
  id: string;
  name: string;
  game_id?: string;
  adapter_id?: string;
}

export interface LocalDiscoverySummary {
  success: boolean;
  tools_dir: string;
  total_count: number;
  managed_count: number;
  unmanaged_count: number;
  unmanaged_folders: string[];
}

export interface LocalDiscoveryCandidate {
  folder_name: string;
  portable_root_dir: string;
  resolved_root_dir: string;
  already_managed: boolean;
  managed_tools: LocalDiscoveryManagedTool[];
  suggested_name: string;
  suggested_game_id: string;
  adapter_id: string;
  adapter_name: string;
  execution_mode: string;
  cli_exec_path: string;
  cli_args: string;
  gui_exec_path: string;
  gui_args: string;
  external_log_path: string;
  web_ui_url: string;
  require_admin: boolean;
  current_version: string;
  github_repo: string;
  update_method: string;
  detected_features: string[];
  has_detected_entry: boolean;
}

export interface LocalDiscoveryScanResponse {
  success: boolean;
  tools_dir: string;
  total_count: number;
  managed_count: number;
  unmanaged_count: number;
  items: LocalDiscoveryCandidate[];
}

export interface LocalDiscoveryInspectCandidateResponse {
  success: boolean;
  item: LocalDiscoveryCandidate;
}

export interface LocalDiscoveryImportItem {
  folder_name: string;
  name?: string;
  game_id?: string;
  adapter_id?: string;
}

export interface LocalDiscoveryImportError {
  folder_name: string;
  error: string;
}

export interface LocalDiscoveryImportResponse {
  success: boolean;
  imported: ToolEntry[];
  imported_count: number;
  errors: LocalDiscoveryImportError[];
  summary: LocalDiscoverySummary;
}

export interface DialogPickResponse {
  success: boolean;
  path: string;
  error?: string | null;
}

export interface SelfUpdateStatus {
  current_version: string;
  is_portable: boolean;
  is_git_source: boolean;
  last_check?: {
    success?: boolean;
    has_update?: boolean;
    latest_version?: string;
    error?: string;
    last_check_time?: string;
    release_notes?: string;
  } | null;
  task?: {
    status?: string;
    percent?: number;
    message?: string;
    error?: string;
  } | null;
}

// ---------------------------------------------------------------------------
// Phase 2C: WebUI Takeover, Global Settings, Self-Update, Remote & Adapters
// ---------------------------------------------------------------------------

export interface WebTakeoverResponse {
  success: boolean;
  ready?: boolean;
  url?: string;
  port?: number | null;
  pid?: number | null;
  embeddable?: boolean;
  block_reason?: string;
  managed_by_gab?: boolean;
  launch_mode?: string;
  message?: string;
  error?: string;
}

export type CloseToTrayBehavior = "minimize_to_tray" | "ask" | "exit" | "tray";

export interface WindowMonitorInfo {
  index: number;
  name?: string;
  device?: string;
  label: string;
  width: number;
  height: number;
  left: number;
  top: number;
  is_primary: boolean;
  work_left?: number;
  work_top?: number;
  work_w?: number;
  work_h?: number;
}

export interface GlobalPresetSettings {
  ui_density?: string;
  terminal_font_size?: number;
  max_log_lines?: number;
  confirm_before_delete?: boolean;
  auto_scroll_terminal?: boolean;
  default_emulator_dir?: string;
  check_updates_on_startup?: boolean;
  auto_clear_logs_on_run?: boolean;
  auto_minimize_on_run?: boolean;
  github_proxy_prefix?: string;
  http_proxy?: string;
  adapter_catalog_url?: string;
  github_token?: string;
  has_github_token?: boolean;
  clear_github_token?: boolean;
  close_to_tray_behavior?: CloseToTrayBehavior;
  start_minimized_to_tray?: boolean;
  silent_schedule_wakeup?: boolean;
  tray_notifications_enabled?: boolean;
  auto_start_on_boot?: boolean;
}

export type SystemSettings = GlobalPresetSettings;
export type AppSettings = GlobalPresetSettings;

export interface SaveSettingsResponse {
  success: boolean;
  settings?: GlobalPresetSettings;
  autostart_sync?: {
    success: boolean;
    error?: string;
    message?: string;
  } | null;
  schedules_resynced?: number;
  error?: string;
}

export interface SelfUpdateCheckResponse {
  success: boolean;
  current_version?: string;
  latest_version?: string;
  has_update?: boolean;
  is_portable?: boolean;
  is_git_source?: boolean;
  install_mode?: string;
  can_self_update?: boolean;
  release_url?: string;
  release_notes?: string;
  published_at?: string;
  recommended_asset?: Record<string, unknown> | null;
  last_check_time?: string | null;
  error?: string;
  git_info?: Record<string, unknown> | null;
}

export interface CustomRemoteEndpointItem {
  id: string;
  label: string;
  url: string;
}

export interface RemoteLanInterfaceItem {
  ip: string;
  iface: string;
  kind: "primary" | "vpn" | "lan" | "virtual" | string;
  label: string;
  priority?: number;
}

export interface RemoteDeviceSession {
  device_id: string;
  device_name: string;
  client_type: "android_app" | "mobile_pwa" | "web_desktop" | "api_client" | string;
  app_version?: string;
  created_at: number;
  last_seen_at: number;
  last_ip: string;
  expires_at: number;
  auth_mode?: "token" | "open_access" | string;
  revoked?: boolean;
  expired?: boolean;
  is_current?: boolean;
}

export interface RemoteEndpointItem {
  id: string;
  label: string;
  iface?: string;
  ip?: string;
  base_url: string;
  desktop_url?: string;
  mobile_url: string;
  kind: "primary" | "vpn" | "lan" | "virtual" | "custom" | "local" | "ip" | string;
  recommended?: boolean;
}

export interface RemoteFirewallStatus {
  supported?: boolean;
  allowed?: boolean;
  rule_name?: string;
  stale_rules?: string[];
  message?: string;
}

export interface RemoteFirewallActionResponse {
  success?: boolean;
  message?: string;
  error?: string;
  rule_name?: string;
  cleaned_rules?: string[];
  removed?: string[];
  firewall?: RemoteFirewallStatus;
}

export interface RemoteInfoResponse {
  success: boolean;
  api_version?: string;
  is_local?: boolean;
  enabled: boolean;
  require_pin: boolean;
  has_pin?: boolean;
  pin_code?: string;
  server_id?: string;
  server_name?: string;
  resolved_server_name?: string;
  listen_host?: string;
  configured_listen_host?: string;
  configured_port?: number;
  runtime_listen_host?: string;
  runtime_port?: number;
  remote_listening?: boolean;
  needs_restart?: boolean;
  custom_remote_url?: string;
  custom_remote_urls?: CustomRemoteEndpointItem[];
  token_ttl_hours?: number;
  allow_mobile_app_cors?: boolean;
  cors_allowed_origins?: string[];
  daily_report_enabled?: boolean;
  daily_report_time?: string;
  is_admin?: boolean;
  firewall?: RemoteFirewallStatus;
  endpoints?: RemoteEndpointItem[];
  lan_interfaces?: RemoteLanInterfaceItem[];
  devices?: RemoteDeviceSession[];
  error?: string;
}

export interface RemoteConfigPayload {
  enabled?: boolean;
  port?: number;
  listen_host?: string;
  require_pin?: boolean;
  pin_code?: string;
  server_name?: string;
  custom_remote_url?: string;
  custom_remote_urls?: CustomRemoteEndpointItem[];
  token_ttl_hours?: number;
  allow_mobile_app_cors?: boolean;
  cors_allowed_origins?: string[];
  daily_report_enabled?: boolean;
  daily_report_time?: string;
}

export interface RemotePairingQrResponse {
  success: boolean;
  mode?: "pwa" | "app";
  url?: string;
  svg?: string;
  ttl_seconds?: number;
  app_payload?: {
    version: number;
    server_id: string;
    server_name: string;
    code: string;
    candidate_urls: string[];
    ttl_seconds: number;
  };
  error?: string;
}

export interface RemoteHandshakeResponse {
  ok: boolean;
  api_version: string;
  gab_version: string;
  server_id: string;
  server_name: string;
  is_local: boolean;
  remote_enabled: boolean;
  auth_required: boolean;
  pin_configured: boolean;
  ws_path: string;
  auth_methods: string[];
  capabilities: {
    device_sessions: boolean;
    multi_endpoint_pair: boolean;
    ws_frame_auth: boolean;
    cors_mobile_shell: boolean;
    offline_inbox?: boolean;
    calendar_sync_manifest?: boolean;
  };
}

export type RemoteInboxItemKind =
  | "daily_report"
  | "run_failed"
  | "watchdog_anomaly"
  | "queue_completed";

export type RemoteInboxSeverity = "info" | "success" | "warning" | "error";

export interface DailyReportGameBreakdown {
  game_id: string;
  game_name: string;
  total: number;
  completed: number;
  abnormal: number;
  total_duration_seconds: number;
}

export interface DailyReportAbnormalItem {
  run_id: string;
  process_name: string;
  game_name: string;
  status: string;
  start_time: string;
  exit_code: number | null;
  error_summary: string;
}

export interface DailyReportPayload {
  date: string;
  total_runs: number;
  completed: number;
  failed: number;
  stuck: number;
  terminated: number;
  running: number;
  abnormal: number;
  total_duration_seconds: number;
  unique_processes: number;
  games: DailyReportGameBreakdown[];
  abnormal_items: DailyReportAbnormalItem[];
}

export interface RemoteInboxItem {
  seq: number;
  id: string;
  kind: RemoteInboxItemKind | string;
  severity: RemoteInboxSeverity | string;
  title: string;
  summary: string;
  created_at: string;
  date: string;
  dedupe_key?: string | null;
  payload: Record<string, unknown>;
}

export interface RemoteInboxResponse {
  success: boolean;
  latest_seq: number;
  has_more: boolean;
  items: RemoteInboxItem[];
}

export interface DailyReportTriggerResponse {
  success: boolean;
  item: RemoteInboxItem;
  report?: Partial<DailyReportPayload> & Record<string, unknown>;
}

export interface HistorySyncManifestMonth {
  month: string;
  record_count: number;
  abnormal_count: number;
  latest_start_time: string;
  etag: string;
}

export interface HistorySyncManifestResponse {
  success: boolean;
  schema_version: number;
  generated_at: string;
  months: HistorySyncManifestMonth[];
}

export interface RemoteDevicesResponse {
  success: boolean;
  devices: RemoteDeviceSession[];
  revoked_count?: number;
  device_id?: string;
}

export interface RestartServerResponse {
  success?: boolean;
  message?: string;
  error?: string;
  target_port?: number;
  target_host?: string;
  port_changed?: boolean;
}

export interface AdapterDetailPayload {
  adapter_id: string;
  name?: string;
  version?: string;
  author?: string;
  description?: string;
  is_builtin?: boolean;
  is_user_override?: boolean;
  is_deletable?: boolean;
  delete_action?: AdapterDeleteAction;
  source_layer?: AdapterSourceLayer;
  catalog_version?: string;
  catalog_sha256?: string;
  execution_mode?: string;
  takeover_mode?: string;
  _raw_yaml?: string;
  _file_path?: string;
  [key: string]: unknown;
}

export type AdapterDetail = AdapterDetailPayload;

export interface AdapterDetailResponse {
  success: boolean;
  adapter?: AdapterDetailPayload;
  error?: string;
}

export interface AdapterSaveResponse {
  success: boolean;
  message?: string;
  adapter?: AdapterDetail | null;
  error?: string;
}

export interface AdapterDeleteResponse {
  success: boolean;
  action?: "reset" | "delete";
  message?: string;
  adapter?: AdapterDetail | null;
  error?: string;
}

export interface AdapterDraftResponse {
  success: boolean;
  adapter_id?: string;
  adapter?: AdapterDetailPayload;
  raw_yaml?: string;
  probe_summary?: {
    probed?: boolean;
    execution_mode?: string;
    flags_count?: number;
    github_repo?: string;
    current_version?: string;
    manual_todo?: string[];
    root_dir?: string;
  };
  error?: string;
}

export interface AdapterTestResponse {
  success?: boolean;
  matched?: boolean;
  root_dir?: string;
  diagnostics?: string[];
  matched_signatures?: string[];
  total_signatures?: string[];
  found_cli_executables?: string[];
  found_gui_executables?: string[];
  error?: string;
}

export interface AppConfigSummary {
  games?: GameEntry[];
  tools?: ToolEntry[];
  processes?: ProcessConfig[];
  queues?: Array<Partial<TaskQueueConfig> & Pick<TaskQueueConfig, "id" | "name">>;
  schedules?: Array<{ id: string; name: string; enabled?: boolean }>;
  remote?: { enabled?: boolean; require_pin?: boolean };
  settings?: GlobalPresetSettings;
}

export interface AppStatePayload {
  config: AppConfigSummary;
  adapters: Record<string, unknown> | unknown[];
  running_tools: Record<string, RunningToolSnapshot>;
  queue_state: QueueState;
  schedule_states: Record<string, ScheduleState>;
  shutdown_remaining_seconds: number;
  history: RunHistoryRecord[];
  anomalies: AnomalyReport[];
  logs: string[];
  tray_status: TrayStatus;
  tool_updates?: Record<string, ToolUpdateProgressResponse>;
  tool_installs?: Record<string, ToolInstallTaskSnapshot>;
}

export interface PollEventsPayload {
  logs: string[];
  running_tools: Record<string, RunningToolSnapshot>;
  queue_state: QueueState;
  schedule_states: Record<string, ScheduleState>;
  shutdown_remaining_seconds: number;
  tool_updates?: Record<string, ToolUpdateProgressResponse>;
  tool_installs?: Record<string, ToolInstallTaskSnapshot>;
}

export interface WsInitLogsData {
  logs: string[];
  running_tools: Record<string, RunningToolSnapshot>;
  queue_state: QueueState;
  schedule_states: Record<string, ScheduleState>;
  shutdown_remaining_seconds: number;
}

export interface WsLogData {
  tool_id?: string;
  line: string;
}

export interface WsLogBatchData {
  lines?: Array<string | WsLogData>;
  items?: Array<string | WsLogData>;
}

export interface WsStatusChangeData {
  tool_id?: string;
  status?: string;
  record?: RunHistoryRecord;
  web_ui_url?: string;
}

export interface WsProcessRefreshData {
  tool_id?: string;
  pid?: number;
  status?: string;
}

export interface WsShutdownCountdownData {
  remaining_seconds: number;
  source_label?: string;
}

export type WsEventMessage =
  | { type: "init_logs"; data: WsInitLogsData; timestamp?: string }
  | { type: "log"; data: WsLogData; timestamp?: string }
  | { type: "log_batch"; data: WsLogBatchData | Array<string | WsLogData>; timestamp?: string }
  | { type: "logs_cleared"; data?: Record<string, never>; timestamp?: string }
  | {
      type: "monitor_tick";
      data: Record<string, RunningToolSnapshot>;
      timestamp?: string;
    }
  | { type: "status_change"; data: WsStatusChangeData; timestamp?: string }
  | { type: "queue_update"; data: QueueState; timestamp?: string }
  | {
      type: "schedule_update";
      data: Record<string, ScheduleState>;
      timestamp?: string;
    }
  | { type: "anomaly"; data: AnomalyReport; timestamp?: string }
  | { type: "process_refresh"; data: WsProcessRefreshData; timestamp?: string }
  | {
      type: "shutdown_countdown";
      data: WsShutdownCountdownData;
      timestamp?: string;
    }
  | {
      type: "tool_update_progress";
      data: ToolUpdateProgressResponse;
      timestamp?: string;
    };
