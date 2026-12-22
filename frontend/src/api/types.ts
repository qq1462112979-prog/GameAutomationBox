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
}

export interface RemoteAuthStatus {
  is_local: boolean;
  auth_required: boolean;
  authenticated: boolean;
  remote_enabled: boolean;
}

export interface TrayStatus {
  supported: boolean;
  active: boolean;
  state?: string;
  tooltip?: string;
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

export type StepParamMode = "preset" | "custom";

export type ScheduleMode = "daily" | "weekly" | "interval" | "monthly" | "once";

export type ScheduleTargetType = "queue" | "tool";

export interface SequenceStep {
  step_id: string;
  tool_id: string;
  enabled: boolean;
  param_mode: StepParamMode;
  override_args: string;
  use_gui_mode: boolean;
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
  start_time?: string;
  end_time?: string;
  status: string;
  duration_seconds?: number;
  trigger_source?: string;
  exit_code?: number | null;
  summary?: string;
}

export interface HistoryLogResponse {
  success: boolean;
  run_id: string;
  tool_name?: string;
  start_time?: string;
  status?: string;
  duration_seconds?: number;
  log_path?: string;
  command_line?: string;
  content: string;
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

export interface AppConfigSummary {
  games?: Array<{ id: string; name: string; platform?: string }>;
  tools?: Array<{
    id: string;
    name: string;
    game_id?: string;
    adapter_id?: string;
    execution_mode?: string;
    effective_execution_mode?: string;
    args?: string;
    task_overrides?: Array<Record<string, unknown>>;
    cli_presets?: Array<{ label?: string; args?: string; description?: string }>;
    supported_modes?: string[];
  }>;
  queues?: Array<Partial<TaskQueueConfig> & Pick<TaskQueueConfig, "id" | "name">>;
  schedules?: Array<{ id: string; name: string; enabled?: boolean }>;
  remote?: { enabled?: boolean; require_pin?: boolean };
  settings?: {
    close_to_tray_behavior?: "minimize_to_tray" | "exit" | "ask" | string;
    [key: string]: unknown;
  };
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
}

export interface PollEventsPayload {
  logs: string[];
  running_tools: Record<string, RunningToolSnapshot>;
  queue_state: QueueState;
  schedule_states: Record<string, ScheduleState>;
  shutdown_remaining_seconds: number;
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
    };
