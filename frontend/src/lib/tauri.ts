import { exitGab, notifyTray } from "../api/client.js";

interface TauriCurrentWindow {
  minimize: () => Promise<void>;
  toggleMaximize: () => Promise<void>;
  close: () => Promise<void>;
}

interface TauriWindowModule {
  getCurrentWindow?: () => TauriCurrentWindow;
}

interface TauriGlobal {
  window?: TauriWindowModule;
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
 * Mirrors the legacy `settings_modals.js` close flow:
 * - `minimize_to_tray` with an active tray -> notify tray + close window
 * - `exit` -> stop running tools + exit backend + close window
 * - otherwise delegate to the caller (`onAsk`) so the React UI can show ConfirmDialog.
 */
export async function executeTauriCloseFlow(
  behavior: string | undefined,
  trayActive: boolean,
  onAsk: () => void | Promise<void>
): Promise<void> {
  if (behavior === "minimize_to_tray" && trayActive) {
    try {
      await notifyTray("minimized_to_tray");
    } catch {
      // Tray notification is best-effort.
    }
    await closeTauriWindow();
    return;
  }

  if (behavior === "exit") {
    try {
      await exitGab(true);
    } catch {
      // Backend may close before responding; still close the desktop window.
    }
    await closeTauriWindow();
    return;
  }

  await onAsk();
}
