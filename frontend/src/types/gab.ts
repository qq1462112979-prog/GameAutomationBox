export type OnStuckPolicy =
  | "terminate_and_next"
  | "retry_task"
  | "ignore"
  | "abort_queue";

export type OnRetryGameAction = "keep_game" | "restart_game";

export type UpdateMethod = "builtin" | "git_pull" | "github_release";

export type ProcessControlPolicy =
  | "standard"
  | "pipeline"
  | "keep_alive"
  | "night_idle"
  | "custom";

export interface GameEntry {
  id: string;
  name: string;
  platform: "emulator" | "pc" | string;
  icon_key: string;
  game_exec_path: string;
  emulator_dir: string;
  emulator_index: number;
  game_process_names: string[];
  process_policy: ProcessControlPolicy;
  policy_custom_config: Record<string, unknown>;
  sort_order: number;
  enabled: boolean;
}

export interface WatchdogConfig {
  enabled: boolean;
  max_duration_minutes: number;
  log_idle_minutes: number;
  min_runtime_seconds: number;
  on_stuck_policy: OnStuckPolicy;
  max_retries: number;
  on_retry_game_action: OnRetryGameAction;
  monitor_game_process: boolean;
  enable_log_events: boolean;
  block_action_mode: "soft_alert" | "idle_confirm" | string;
  game_restart_grace_seconds: number;
  game_crash_confirm_seconds: number;
  resident_mode: boolean;
  treat_game_exit_as_done: boolean;
  done_grace_seconds: number;
  success_exit_codes: number[];
  log_complete_keywords: string[];
  log_blocked_keywords: string[];
}

export interface UpdateConfig {
  auto_check: boolean;
  auto_apply: boolean;
  method: UpdateMethod;
  github_repo: string;
  builtin_updater_cmd: string;
  branch: string;
  current_version: string;
  latest_version: string;
  last_check_time: string | null;
}

export interface ToolConfig {
  id: string;
  game_id: string;
  name: string;
  game_name: string;
  adapter_id: string;
  root_dir: string;
  cli_exec_path: string;
  cli_args: string;
  gui_exec_path: string;
  gui_args: string;
  web_ui_url: string;
  web_ui_start_cmd: string;
  external_log_path: string;
  emulator_dir: string;
  emulator_index: number;
  auto_start_emulator: boolean;
  close_emulator_after: boolean;
  process_policy: string;
  watchdog: WatchdogConfig;
  update: UpdateConfig;
  enabled: boolean;
  require_admin: boolean;
  notes: string;
  last_run_time: string | null;
  last_status: "idle" | "running" | "success" | "error" | "stuck" | string;
}

export interface SequenceStep {
  step_id: string;
  tool_id: string;
  enabled: boolean;
  param_mode: "preset" | "custom" | string;
  override_args: string;
  use_gui_mode: boolean;
  wait_after_seconds: number;
}

export interface TaskQueueConfig {
  id: string;
  name: string;
  steps: SequenceStep[];
  post_action: string;
  action_condition: string;
}

export interface ScheduleItem {
  id: string;
  name: string;
  enabled: boolean;
  target_type: "queue" | "tool" | string;
  target_id: string;
  schedule_mode: "daily" | "interval" | string;
  daily_time: string;
  interval_minutes: number;
  weekdays: number[];
  last_triggered_date: string | null;
  last_triggered_ts: number;
  post_action: string;
  action_condition: string;
  sync_to_windows: boolean;
  wake_to_run: boolean;
}

export interface AnomalyReport {
  id: string;
  timestamp: string;
  tool_id: string;
  tool_name: string;
  anomaly_type: string;
  summary: string;
  runtime_seconds: number;
  exit_code: number | null;
  policy_taken: string;
  tail_logs: string[];
  resolved: boolean;
}

export interface TaskRunRecord {
  run_id: string;
  tool_id: string;
  tool_name: string;
  start_time: string;
  end_time: string | null;
  duration_seconds: number;
  status: string;
  exit_code: number | null;
  command_line: string;
  log_file: string;
  anomaly_id: string | null;
}

export interface GlobalPresetSettings {
  window_width: number;
  window_height: number;
  ui_density: "standard" | "compact" | string;
  terminal_font_size: number;
  max_log_lines: number;
  confirm_before_delete: boolean;
  auto_scroll_terminal: boolean;
  default_emulator_dir: string;
  default_emulator_index: number;
  check_updates_on_startup: boolean;
  auto_clear_logs_on_run: boolean;
  github_proxy_prefix: string;
  http_proxy: string;
  queue_default_post_action: string;
}

export interface SanitizedRemoteConfig {
  enabled: boolean;
  require_pin: boolean;
  has_pin: boolean;
  custom_remote_url: string;
  token_ttl_hours: number;
}

export interface GABSystemConfig {
  host: string;
  port: number;
  open_app_window: boolean;
  check_updates_on_startup: boolean;
  remote: SanitizedRemoteConfig;
  settings: GlobalPresetSettings;
  games: GameEntry[];
  tools: ToolConfig[];
  queues: TaskQueueConfig[];
  schedules: ScheduleItem[];
}

export interface AdapterSummary {
  id: string;
  name: string;
  description?: string;
  [key: string]: unknown;
}

export interface RunningToolSummary {
  tool_id: string;
  tool_name?: string;
  pid?: number;
  start_time?: string;
  runtime_seconds?: number;
  status?: string;
  [key: string]: unknown;
}

export interface QueueState {
  running: boolean;
  queue_id?: string | null;
  queue_name?: string;
  current_step_index?: number;
  total_steps?: number;
  current_tool_id?: string | null;
  current_tool_name?: string;
  status?: string;
  [key: string]: unknown;
}

export interface FullStateResponse {
  config: GABSystemConfig;
  adapters: AdapterSummary[];
  running_tools: Record<string, RunningToolSummary>;
  queue_state: QueueState;
  shutdown_remaining_seconds: number | null;
  history: TaskRunRecord[];
  anomalies: AnomalyReport[];
  logs: string[];
}

export interface PollEventsResponse {
  logs: string[];
  running_tools: Record<string, RunningToolSummary>;
  queue_state: QueueState;
  shutdown_remaining_seconds: number | null;
}

export interface AuthStatusResponse {
  auth_required: boolean;
  authenticated: boolean;
  is_local?: boolean;
  remote_enabled?: boolean;
  [key: string]: unknown;
}

export interface WsMessage {
  type: string;
  data?: unknown;
  line?: string;
  tool_id?: string;
  [key: string]: unknown;
}

