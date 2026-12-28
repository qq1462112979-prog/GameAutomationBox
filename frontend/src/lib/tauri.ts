import { exitGab, notifyTray, restartGabBackend } from "../api/client.js";

interface TauriCurrentWindow {
  minimize: () => Promise<void>;
  toggleMaximize: () => Promise<void>;
  close: () => Promise<void>;
}

interface TauriWindowModule {
  getCurrentWindow?: () => TauriCurrentWindow;
}

interface TauriCoreModule {
  invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
}

interface TauriGlobal {
  window?: TauriWindowModule;
  core?: TauriCoreModule;
}

interface TauriInternals {
  invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
  metadata?: {
    currentWindow?: {
      label?: string;
    };
  };
}

declare global {
  interface Window {
    __TAURI__?: TauriGlobal;
    __TAURI_INTERNALS__?: TauriInternals;
  }
}

/** Returns true when the page is hosted inside the Tauri v2 desktop shell. */
export function isTauriShell(): boolean {
  if (typeof window === "undefined") return false;
  return Boolean(window.__TAURI__ || window.__TAURI_INTERNALS__);
}

function getTauriWindowLabel(): string {
  if (typeof window === "undefined") return "main";
  return window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label || "main";
}

async function invokeWindowAction(action: "minimize" | "toggle_maximize" | "close"): Promise<void> {
  if (typeof window === "undefined") return;

  const currentWindow = window.__TAURI__?.window?.getCurrentWindow?.();
  if (currentWindow) {
    if (action === "minimize") {
      await currentWindow.minimize();
      return;
    }
    if (action === "toggle_maximize") {
      await currentWindow.toggleMaximize();
      return;
    }
    await currentWindow.close();
    return;
  }

  const internals = window.__TAURI_INTERNALS__;
  if (internals && typeof internals.invoke === "function") {
    await internals.invoke(`plugin:window|${action}`, { label: getTauriWindowLabel() });
  }
}

export async function minimizeTauriWindow(): Promise<void> {
  try {
    await invokeWindowAction("minimize");
  } catch (error) {
    console.warn("Minimize window failed", error);
  }
}

export async function toggleMaximizeTauriWindow(): Promise<void> {
  try {
    await invokeWindowAction("toggle_maximize");
  } catch (error) {
    console.warn("Toggle maximize failed", error);
  }
}

export async function closeTauriWindow(): Promise<void> {
  if (typeof window === "undefined") return;
  if (isTauriShell()) {
    try {
      await invokeWindowAction("close");
      return;
    } catch (error) {
      console.warn("Close Tauri window failed", error);
    }
  }
  try {
    window.close();
  } catch {
    // Ignore browsers that block script-initiated window.close().
  }
}

/**
 * Navigates the main desktop window to a new loopback URL (e.g. after changing the listening port).
 * Uses the native `navigate_main_window` command in Tauri v2 when available, falling back to `window.location.replace`.
 */
export async function navigateMainTauriWindow(url: string): Promise<boolean> {
  if (typeof window === "undefined") return false;
  if (isTauriShell()) {
    try {
      const invoke =
        window.__TAURI__?.core?.invoke ?? window.__TAURI_INTERNALS__?.invoke;
      if (typeof invoke === "function") {
        await invoke("navigate_main_window", { url });
        return true;
      }
    } catch {
      // Older desktop shell binary without navigate_main_window: fall back to location replace.
    }
  }
  try {
    window.location.replace(url);
    return true;
  } catch {
    return false;
  }
}

export type TauriCloseBehavior = "minimize_to_tray" | "ask" | "exit";

export type ClosePromptChoice = "confirm" | "alt" | "cancel";

export type ClosePromptResult =
  | ClosePromptChoice
  | boolean
  | string
  | null
  | undefined;

export interface ClosePromptCopy {
  title: string;
  message: string;
  cancelText: string;
  confirmText: string;
  altText?: string;
  isDanger?: boolean;
}

export type ClosePromptHandler = (
  prompt: ClosePromptCopy
) => ClosePromptResult | Promise<ClosePromptResult>;

export interface TauriCloseFlowOptions {
  behavior?: string;
  trayRunning?: boolean;
  trayActive?: boolean;
  hasActiveTasks?: boolean;
  runningTools?: Record<string, { run_kind?: string } | undefined> | null;
  queueRunning?: boolean;
  onPrompt?: ClosePromptHandler;
  onAsk?: () => void | Promise<void>;
  onClose?: () => Promise<void>;
  onExit?: (stopRunningTools: boolean) => Promise<unknown>;
  onNotifyTray?: (kind: string) => Promise<unknown>;
}

export interface ExitGabCompletelyOptions
  extends Omit<TauriCloseFlowOptions, "behavior" | "trayRunning" | "trayActive"> {}

export interface RestartBackendOptions
  extends Omit<TauriCloseFlowOptions, "behavior" | "trayRunning" | "trayActive"> {
  onRestart?: () => Promise<unknown>;
}

/** Normalizes persisted/legacy close behaviors (`tray` alias maps to `minimize_to_tray`). */
export function normalizeCloseBehavior(
  behavior: string | undefined | null
): TauriCloseBehavior {
  if (behavior === "ask" || behavior === "exit") return behavior;
  return "minimize_to_tray";
}

/** Matches legacy `_hasActiveBackgroundTasks()`: service tasks do not block exit. */
export function hasActiveBackgroundTasks(
  runningTools: Record<string, { run_kind?: string } | undefined> | null | undefined,
  queueRunning = false
): boolean {
  const runningMap = runningTools ?? {};
  const hasTasks = Object.values(runningMap).some(
    (item) => item && item.run_kind !== "service"
  );
  return hasTasks || Boolean(queueRunning);
}

/** Exact legacy ask-mode dialog copy from `settings_modals.js`. */
export function buildCloseWindowPrompt(trayRunning: boolean): ClosePromptCopy {
  return {
    title: "关闭 GameAutomationBox",
    message: trayRunning
      ? "关闭窗口后可最小化到系统托盘继续运行（释放前端内存，支持双击恢复与右键控制），或彻底退出 GAB 后台服务。"
      : "后台服务当前以静默模式运行。您可以选择“仅关闭窗口”（后台继续驻留以支持定时任务与手机远程），或“彻底退出 GAB”。",
    cancelText: "取消",
    altText: trayRunning ? "最小化到托盘" : "仅关闭窗口",
    confirmText: "彻底退出 GAB",
    isDanger: true,
  };
}

/** Exact legacy active-task confirmation copy when behavior is `exit`. */
export function buildExitActiveTasksPrompt(): ClosePromptCopy {
  return {
    title: "确认彻底退出 GAB",
    message:
      "当前仍有自动化任务或序列正在运行。确定要中止任务并彻底退出 GameAutomationBox 吗？",
    cancelText: "取消",
    confirmText: "停止任务并退出",
    isDanger: true,
  };
}

/** Exact legacy copy for the settings "exit completely" action. */
export function buildExitCompletelyPrompt(hasActiveTasks: boolean): ClosePromptCopy {
  return {
    title: "彻底退出 GameAutomationBox",
    message: hasActiveTasks
      ? "当前仍有自动化任务或队列正在运行。彻底退出将中止运行中的任务并停止系统托盘与后端服务，是否继续？"
      : "彻底退出将关闭系统托盘、停止内置定时调度与远程访问服务，是否继续？",
    cancelText: "取消",
    confirmText: hasActiveTasks ? "停止任务并退出" : "彻底退出 GAB",
    isDanger: true,
  };
}

/** Exact legacy copy for the settings "restart backend" action. */
export function buildRestartBackendPrompt(): ClosePromptCopy {
  return {
    title: "重启后台服务提醒",
    message:
      "当前有自动化任务正在运行，重启后台服务可能导致正在执行的监控中断。确认继续吗？",
    cancelText: "取消",
    confirmText: "仍要重启",
    isDanger: true,
  };
}

function normalizePromptChoice(result: ClosePromptResult): ClosePromptChoice {
  if (typeof result === "boolean") return result ? "confirm" : "cancel";
  if (typeof result === "string") {
    const normalized = result.trim().toLowerCase();
    if (
      normalized === "confirm" ||
      normalized === "ok" ||
      normalized === "yes" ||
      normalized === "true"
    ) {
      return "confirm";
    }
    if (
      normalized === "alt" ||
      normalized === "secondary" ||
      normalized === "tray" ||
      normalized === "minimize" ||
      normalized === "close"
    ) {
      return "alt";
    }
  }
  return "cancel";
}

function resolveCloseFlowOptions(
  behaviorOrOptions: string | TauriCloseFlowOptions | undefined,
  trayActiveOrOptions: boolean | TauriCloseFlowOptions | undefined,
  onAsk: (() => void | Promise<void>) | undefined,
  extra: TauriCloseFlowOptions | undefined
): TauriCloseFlowOptions {
  if (
    typeof behaviorOrOptions === "object" &&
    behaviorOrOptions !== null
  ) {
    return {
      ...behaviorOrOptions,
      ...(typeof trayActiveOrOptions === "object" && trayActiveOrOptions !== null
        ? trayActiveOrOptions
        : {}),
      ...(extra ?? {}),
    };
  }
  const options: TauriCloseFlowOptions = {
    ...(typeof trayActiveOrOptions === "object" && trayActiveOrOptions !== null
      ? trayActiveOrOptions
      : {}),
    ...(extra ?? {}),
    behavior: behaviorOrOptions,
  };
  if (typeof trayActiveOrOptions === "boolean") {
    options.trayRunning = trayActiveOrOptions;
    options.trayActive = trayActiveOrOptions;
  }
  if (onAsk) options.onAsk = onAsk;
  return options;
}

function resolveActiveTasks(options: TauriCloseFlowOptions): boolean {
  if (options.hasActiveTasks !== undefined) return options.hasActiveTasks;
  return hasActiveBackgroundTasks(options.runningTools, options.queueRunning);
}

async function runCloseWindow(options: TauriCloseFlowOptions): Promise<void> {
  if (options.onClose) {
    await options.onClose();
    return;
  }
  await closeTauriWindow();
}

async function runExitGab(
  stopRunningTools: boolean,
  options: TauriCloseFlowOptions
): Promise<void> {
  try {
    if (options.onExit) {
      await options.onExit(stopRunningTools);
    } else {
      await exitGab(stopRunningTools);
    }
  } catch {
    // Backend may close before responding; still close the desktop window.
  }
}

async function runNotifyTrayMinimized(
  options: TauriCloseFlowOptions
): Promise<void> {
  try {
    if (options.onNotifyTray) {
      await options.onNotifyTray("minimized_to_tray");
    } else {
      await notifyTray("minimized_to_tray");
    }
  } catch {
    // Tray notification is best-effort.
  }
}

/**
 * Mirrors the legacy `settings_modals.js` close flow:
 * - `minimize_to_tray` with an active tray -> notify tray + close window
 * - `exit` with active tasks -> confirm warning, then exit with `stop_running_tools=true`
 * - `ask` (or tray unavailable fallback) -> prompt with legacy labels, then exit/minimize/close
 */
export async function executeTauriCloseFlow(
  behaviorOrOptions: string | TauriCloseFlowOptions | undefined,
  trayActiveOrOptions?: boolean | TauriCloseFlowOptions,
  onAsk?: () => void | Promise<void>,
  extra?: TauriCloseFlowOptions
): Promise<void> {
  const options = resolveCloseFlowOptions(
    behaviorOrOptions,
    trayActiveOrOptions,
    onAsk,
    extra
  );
  const behavior = normalizeCloseBehavior(options.behavior);
  const trayRunning = Boolean(options.trayRunning ?? options.trayActive ?? false);

  if (behavior === "minimize_to_tray" && trayRunning) {
    await runNotifyTrayMinimized(options);
    await runCloseWindow(options);
    return;
  }

  if (behavior === "exit") {
    let stopTools = false;
    if (resolveActiveTasks(options)) {
      if (options.onPrompt) {
        const choice = normalizePromptChoice(
          await options.onPrompt(buildExitActiveTasksPrompt())
        );
        if (choice !== "confirm") return;
        stopTools = true;
      } else if (options.onAsk) {
        await options.onAsk();
        return;
      } else {
        stopTools = true;
      }
    }
    await runExitGab(stopTools, options);
    await runCloseWindow(options);
    return;
  }

  // Ask mode (also used when minimize_to_tray is configured but tray is unavailable).
  if (options.onPrompt) {
    const choice = normalizePromptChoice(
      await options.onPrompt(buildCloseWindowPrompt(trayRunning))
    );
    if (choice === "cancel") return;
    if (choice === "confirm") {
      await runExitGab(false, options);
      await runCloseWindow(options);
      return;
    }
    if (trayRunning) {
      await runNotifyTrayMinimized(options);
    }
    await runCloseWindow(options);
    return;
  }

  if (options.onAsk) {
    await options.onAsk();
    return;
  }

  if (trayRunning) {
    await runNotifyTrayMinimized(options);
  }
  await runCloseWindow(options);
}

/** Mirrors legacy `exitGabCompletelyFromUI()` including active-task copy. */
export async function exitGabCompletelyFromUI(
  options: ExitGabCompletelyOptions = {}
): Promise<boolean> {
  const busy = resolveActiveTasks(options);
  if (options.onPrompt) {
    const choice = normalizePromptChoice(
      await options.onPrompt(buildExitCompletelyPrompt(busy))
    );
    if (choice !== "confirm") return false;
  } else if (options.onAsk) {
    await options.onAsk();
    return false;
  } else {
    return false;
  }
  await runExitGab(busy, options);
  await runCloseWindow(options);
  return true;
}

/** Mirrors legacy `restartGabBackendFromSettings()` confirmation + backend restart. */
export async function restartGabBackendFromSettings(
  options: RestartBackendOptions = {}
): Promise<boolean> {
  const busy = resolveActiveTasks(options);
  if (busy) {
    if (options.onPrompt) {
      const choice = normalizePromptChoice(
        await options.onPrompt(buildRestartBackendPrompt())
      );
      if (choice !== "confirm") return false;
    } else if (options.onAsk) {
      await options.onAsk();
      return false;
    } else {
      return false;
    }
  }
  await (options.onRestart ? options.onRestart() : restartGabBackend());
  return true;
}

export interface ChildWebviewRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

type TauriInvokeFn = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;

function getTauriInvoke(): TauriInvokeFn | null {
  if (typeof window === "undefined") return null;
  const coreInvoke = window.__TAURI__?.core?.invoke;
  if (typeof coreInvoke === "function") return coreInvoke;
  const internalsInvoke = window.__TAURI_INTERNALS__?.invoke;
  if (typeof internalsInvoke === "function") return internalsInvoke;
  return null;
}

/** Returns true when native child webview commands can be invoked in this environment. */
export function canUseNativeChildWebview(): boolean {
  return isTauriShell() && getTauriInvoke() !== null;
}

async function invokeChildWebviewCommand(
  command: string,
  args: Record<string, unknown>
): Promise<boolean> {
  const invoke = getTauriInvoke();
  if (!invoke) return false;
  try {
    await invoke(command, args);
    return true;
  } catch (error) {
    console.warn(`Tauri command "${command}" failed`, error);
    return false;
  }
}

export async function mountChildWebview(
  params: ChildWebviewRect & { url: string; forceReload?: boolean }
): Promise<boolean> {
  const { url, x, y, width, height, forceReload } = params;
  return invokeChildWebviewCommand("mount_child_webview", {
    url,
    x,
    y,
    width,
    height,
    forceReload,
  });
}

export async function resizeChildWebview(rect: ChildWebviewRect): Promise<boolean> {
  const { x, y, width, height } = rect;
  return invokeChildWebviewCommand("resize_child_webview", { x, y, width, height });
}

export async function setChildWebviewVisible(visible: boolean): Promise<boolean> {
  return invokeChildWebviewCommand("set_child_webview_visible", { visible });
}

export async function closeChildWebview(): Promise<boolean> {
  return invokeChildWebviewCommand("close_child_webview", {});
}
