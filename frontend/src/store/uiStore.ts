import { useCallback, useRef, useSyncExternalStore } from "react";
import type { NavView } from "../api/types.js";
import {
  readStorageBool,
  readStorageString,
  STORAGE_ACTIVE_GAME,
  STORAGE_RIGHT_COLLAPSED,
  STORAGE_RIGHT_TAB,
  STORAGE_RIGHT_WIDE,
  STORAGE_RIGHT_WIDTH,
  STORAGE_SIDEBAR_COLLAPSED,
  STORAGE_TOOLS_VIEW_MODE,
  writeStorageBool,
  writeStorageString,
  type ToolsViewMode,
} from "../lib/uiMemory.js";
import {
  shallowEqual,
  type EqualityFn,
  type StoreListener,
} from "./configStore.js";

export type SettingsSubTab = "general" | "remote" | "adapters";
export type RightRailTab =
  | "all"
  | "cockpit"
  | "processes"
  | "terminal"
  | "diagnostics";
export type UiDensityMode = "compact" | "standard" | "comfortable";

export interface OpticalSyncMetadata {
  theme: string | null;
  uiDensity: UiDensityMode;
  terminalFontSize: number;
  lastSyncedAt: number | null;
}

export interface UiStoreState {
  activeTab: NavView;
  selectedGameId: string | null;
  selectedManagedToolKey: string | null;
  selectedProcessId: string | null;
  toolsViewMode: ToolsViewMode;
  sidebarCollapsed: boolean;
  rightRailOpen: boolean;
  rightRailWide: boolean;
  rightRailWidth: number;
  rightRailTab: RightRailTab;
  /** Monotonic nonce incremented on every `focusRightRail` call (repeated jumps always fire). */
  focusRailSeq: number;
  /** Most recent programmatic rail focus target. */
  focusRailTarget: RightRailTab | null;
  settingsSubTab: SettingsSubTab;
  activeWebuiToolId: string | null;
  opticalSync: OpticalSyncMetadata;
}

const ACTIVE_TAB_STORAGE_KEY = "gab_next_active_view";
export const DEFAULT_RIGHT_RAIL_WIDTH = 420;
export const MIN_RIGHT_RAIL_WIDTH = 280;
export const MAX_RIGHT_RAIL_WIDTH = 680;
const DEFAULT_TERMINAL_FONT_SIZE = 13;
const MIN_TERMINAL_FONT_SIZE = 10;
const MAX_TERMINAL_FONT_SIZE = 20;

function isNavView(value: string | null): value is NavView {
  return (
    value === "dashboard" ||
    value === "tools" ||
    value === "webui" ||
    value === "settings"
  );
}

function isRightRailTab(value: string | null): value is RightRailTab {
  return (
    value === "all" ||
    value === "cockpit" ||
    value === "processes" ||
    value === "terminal" ||
    value === "diagnostics"
  );
}

function normalizeRightRailTab(value: string | null): RightRailTab {
  if (value === "procs") return "processes";
  if (value === "monitor") return "terminal";
  return isRightRailTab(value) ? value : "all";
}

function normalizeToolsViewMode(value: string | null): ToolsViewMode {
  return value === "list" ? "list" : "grid";
}

function normalizeUiDensity(value: unknown): UiDensityMode {
  const raw = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (raw === "compact") return "compact";
  if (raw === "standard") return "standard";
  return "comfortable";
}

function normalizeTerminalFontSize(value: unknown): number {
  const parsed =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim()
        ? Number(value)
        : Number.NaN;
  if (!Number.isFinite(parsed)) return DEFAULT_TERMINAL_FONT_SIZE;
  return Math.min(
    MAX_TERMINAL_FONT_SIZE,
    Math.max(MIN_TERMINAL_FONT_SIZE, Math.round(parsed)),
  );
}

function normalizeRightRailWidth(value: unknown, legacyWide: boolean): number {
  const parsed =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim()
        ? Number(value)
        : Number.NaN;
  if (!Number.isFinite(parsed)) {
    return legacyWide ? 560 : DEFAULT_RIGHT_RAIL_WIDTH;
  }
  return Math.min(
    MAX_RIGHT_RAIL_WIDTH,
    Math.max(MIN_RIGHT_RAIL_WIDTH, Math.round(parsed)),
  );
}

function readInitialUiState(): UiStoreState {
  const savedTab = readStorageString(ACTIVE_TAB_STORAGE_KEY);
  const savedGame = readStorageString(STORAGE_ACTIVE_GAME);
  const savedViewMode = readStorageString(STORAGE_TOOLS_VIEW_MODE);
  const savedRightTab = readStorageString(STORAGE_RIGHT_TAB);
  const rightCollapsed = readStorageBool(STORAGE_RIGHT_COLLAPSED, false);
  const rightWide = readStorageBool(STORAGE_RIGHT_WIDE, false);
  const savedRightWidth = readStorageString(STORAGE_RIGHT_WIDTH);

  return {
    activeTab: isNavView(savedTab) ? savedTab : "dashboard",
    selectedGameId: savedGame && savedGame.trim() ? savedGame.trim() : null,
    selectedManagedToolKey: null,
    selectedProcessId: null,
    toolsViewMode: normalizeToolsViewMode(savedViewMode),
    sidebarCollapsed: readStorageBool(STORAGE_SIDEBAR_COLLAPSED, false),
    rightRailOpen: !rightCollapsed,
    rightRailWide: rightWide,
    rightRailWidth: normalizeRightRailWidth(savedRightWidth, rightWide),
    rightRailTab: normalizeRightRailTab(savedRightTab),
    focusRailSeq: 0,
    focusRailTarget: null,
    settingsSubTab: "general",
    activeWebuiToolId: null,
    opticalSync: {
      theme: null,
      uiDensity: "comfortable",
      terminalFontSize: DEFAULT_TERMINAL_FONT_SIZE,
      lastSyncedAt: null,
    },
  };
}

let state: UiStoreState = readInitialUiState();
const listeners = new Set<StoreListener>();

function emit(): void {
  for (const listener of Array.from(listeners)) {
    listener();
  }
}

function setState(updater: (prev: UiStoreState) => UiStoreState): void {
  const next = updater(state);
  if (Object.is(next, state)) return;
  state = next;
  emit();
}

export function getUiSnapshot(): UiStoreState {
  return state;
}

export function subscribeUi(listener: StoreListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

export function setActiveTab(tab: NavView): void {
  writeStorageString(ACTIVE_TAB_STORAGE_KEY, tab);
  setState((prev) => (prev.activeTab === tab ? prev : { ...prev, activeTab: tab }));
}

export function setSelectedGameId(gameId: string | null): void {
  const normalized = gameId && gameId.trim() ? gameId.trim() : null;
  writeStorageString(STORAGE_ACTIVE_GAME, normalized ?? "");
  setState((prev) => {
    if (prev.selectedGameId === normalized) return prev;
    return {
      ...prev,
      selectedGameId: normalized,
      selectedManagedToolKey: null,
      selectedProcessId: null,
    };
  });
}

export function setSelectedManagedToolKey(toolKey: string | null): void {
  const normalized = toolKey && toolKey.trim() ? toolKey.trim() : null;
  setState((prev) => {
    if (prev.selectedManagedToolKey === normalized) return prev;
    return {
      ...prev,
      selectedManagedToolKey: normalized,
      selectedProcessId: null,
    };
  });
}

export function setSelectedProcessId(processId: string | null): void {
  const normalized = processId && processId.trim() ? processId.trim() : null;
  setState((prev) =>
    prev.selectedProcessId === normalized
      ? prev
      : { ...prev, selectedProcessId: normalized },
  );
}

export function selectToolHierarchy(selection: {
  gameId?: string | null;
  managedToolKey?: string | null;
  processId?: string | null;
}): void {
  if (selection.gameId !== undefined) {
    const normalized =
      selection.gameId && selection.gameId.trim()
        ? selection.gameId.trim()
        : null;
    writeStorageString(STORAGE_ACTIVE_GAME, normalized ?? "");
  }
  setState((prev) => {
    const nextGameId =
      selection.gameId !== undefined
        ? selection.gameId && selection.gameId.trim()
          ? selection.gameId.trim()
          : null
        : prev.selectedGameId;
    const nextManagedToolKey =
      selection.managedToolKey !== undefined
        ? selection.managedToolKey && selection.managedToolKey.trim()
          ? selection.managedToolKey.trim()
          : null
        : prev.selectedManagedToolKey;
    const nextProcessId =
      selection.processId !== undefined
        ? selection.processId && selection.processId.trim()
          ? selection.processId.trim()
          : null
        : prev.selectedProcessId;

    if (
      prev.selectedGameId === nextGameId &&
      prev.selectedManagedToolKey === nextManagedToolKey &&
      prev.selectedProcessId === nextProcessId
    ) {
      return prev;
    }

    return {
      ...prev,
      selectedGameId: nextGameId,
      selectedManagedToolKey: nextManagedToolKey,
      selectedProcessId: nextProcessId,
    };
  });
}

export function setToolsViewMode(mode: ToolsViewMode): void {
  const normalized = normalizeToolsViewMode(mode);
  writeStorageString(STORAGE_TOOLS_VIEW_MODE, normalized);
  setState((prev) =>
    prev.toolsViewMode === normalized
      ? prev
      : { ...prev, toolsViewMode: normalized },
  );
}

export function setSidebarCollapsed(collapsed: boolean): void {
  const nextVal = Boolean(collapsed);
  writeStorageBool(STORAGE_SIDEBAR_COLLAPSED, nextVal);
  setState((prev) =>
    prev.sidebarCollapsed === nextVal
      ? prev
      : { ...prev, sidebarCollapsed: nextVal },
  );
}

export function setRightRailOpen(open: boolean): void {
  const nextVal = Boolean(open);
  writeStorageBool(STORAGE_RIGHT_COLLAPSED, !nextVal);
  setState((prev) =>
    prev.rightRailOpen === nextVal ? prev : { ...prev, rightRailOpen: nextVal },
  );
}

export function toggleRightRail(): void {
  setRightRailOpen(!state.rightRailOpen);
}

export function setRightRailWide(wide: boolean): void {
  const nextVal = Boolean(wide);
  writeStorageBool(STORAGE_RIGHT_WIDE, nextVal);
  setState((prev) =>
    prev.rightRailWide === nextVal ? prev : { ...prev, rightRailWide: nextVal },
  );
}

export function setRightRailWidth(width: number): void {
  const clamped = normalizeRightRailWidth(width, false);
  writeStorageString(STORAGE_RIGHT_WIDTH, String(clamped));
  setState((prev) =>
    prev.rightRailWidth === clamped
      ? prev
      : { ...prev, rightRailWidth: clamped },
  );
}

export function setRightRailTab(tab: RightRailTab): void {
  const normalized = normalizeRightRailTab(tab);
  writeStorageString(STORAGE_RIGHT_TAB, normalized);
  setState((prev) =>
    prev.rightRailTab === normalized
      ? prev
      : { ...prev, rightRailTab: normalized },
  );
}

export function focusRightRail(tab: RightRailTab): void {
  const normalized = normalizeRightRailTab(tab);
  writeStorageString(STORAGE_RIGHT_TAB, normalized);
  writeStorageBool(STORAGE_RIGHT_COLLAPSED, false);
  setState((prev) => ({
    ...prev,
    rightRailTab: normalized,
    rightRailOpen: true,
    focusRailTarget: normalized,
    focusRailSeq: prev.focusRailSeq + 1,
  }));
}

export function setSettingsSubTab(tab: SettingsSubTab): void {
  setState((prev) =>
    prev.settingsSubTab === tab ? prev : { ...prev, settingsSubTab: tab },
  );
}

export function openSettingsTab(tab: SettingsSubTab): void {
  writeStorageString(ACTIVE_TAB_STORAGE_KEY, "settings");
  setState((prev) => {
    if (prev.activeTab === "settings" && prev.settingsSubTab === tab) {
      return prev;
    }
    return {
      ...prev,
      activeTab: "settings",
      settingsSubTab: tab,
    };
  });
}

export function setActiveWebuiToolId(toolId: string | null): void {
  const normalized = toolId && toolId.trim() ? toolId.trim() : null;
  setState((prev) =>
    prev.activeWebuiToolId === normalized
      ? prev
      : { ...prev, activeWebuiToolId: normalized },
  );
}

export function openWebuiForTool(toolId: string): void {
  const normalized = toolId && toolId.trim() ? toolId.trim() : null;
  writeStorageString(ACTIVE_TAB_STORAGE_KEY, "webui");
  setState((prev) => {
    if (prev.activeTab === "webui" && prev.activeWebuiToolId === normalized) {
      return prev;
    }
    return {
      ...prev,
      activeTab: "webui",
      activeWebuiToolId: normalized,
    };
  });
}

export function updateOpticalSync(
  patch: Partial<{
    theme: string | null;
    uiDensity: string;
    terminalFontSize: number | string;
    lastSyncedAt: number | null;
  }>,
): void {
  setState((prev) => {
    const nextOptical: OpticalSyncMetadata = {
      theme: patch.theme !== undefined ? patch.theme : prev.opticalSync.theme,
      uiDensity:
        patch.uiDensity !== undefined
          ? normalizeUiDensity(patch.uiDensity)
          : prev.opticalSync.uiDensity,
      terminalFontSize:
        patch.terminalFontSize !== undefined
          ? normalizeTerminalFontSize(patch.terminalFontSize)
          : prev.opticalSync.terminalFontSize,
      lastSyncedAt:
        patch.lastSyncedAt !== undefined ? patch.lastSyncedAt : Date.now(),
    };
    if (shallowEqual(prev.opticalSync, nextOptical)) return prev;
    return { ...prev, opticalSync: nextOptical };
  });
}

export function hydrateUiFromStorage(): void {
  state = readInitialUiState();
  emit();
}

export function resetUiStore(): void {
  state = {
    activeTab: "dashboard",
    selectedGameId: null,
    selectedManagedToolKey: null,
    selectedProcessId: null,
    toolsViewMode: "grid",
    sidebarCollapsed: false,
    rightRailOpen: true,
    rightRailWide: false,
    rightRailWidth: DEFAULT_RIGHT_RAIL_WIDTH,
    rightRailTab: "all",
    focusRailSeq: 0,
    focusRailTarget: null,
    settingsSubTab: "general",
    activeWebuiToolId: null,
    opticalSync: {
      theme: null,
      uiDensity: "comfortable",
      terminalFontSize: DEFAULT_TERMINAL_FONT_SIZE,
      lastSyncedAt: null,
    },
  };
  emit();
}

// ---------------------------------------------------------------------------
// React 19 useSyncExternalStore Selector Hooks
// ---------------------------------------------------------------------------

export function useUiSelector<T>(
  selector: (snapshot: UiStoreState) => T,
  isEqual: EqualityFn<T> = Object.is,
): T {
  const lastSnapshotRef = useRef<UiStoreState | null>(null);
  const lastSelectorRef = useRef<((snapshot: UiStoreState) => T) | null>(null);
  const lastSelectedRef = useRef<T>(undefined as unknown as T);
  const hasSelectedRef = useRef(false);

  const getSelectedSnapshot = useCallback((): T => {
    const nextSnapshot = getUiSnapshot();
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
    subscribeUi,
    getSelectedSnapshot,
    getSelectedSnapshot,
  );
}

export function useActiveTab(): NavView {
  return useUiSelector((s) => s.activeTab);
}

export function useSettingsSubTab(): SettingsSubTab {
  return useUiSelector((s) => s.settingsSubTab);
}

export function useActiveWebuiToolId(): string | null {
  return useUiSelector((s) => s.activeWebuiToolId);
}

export function useRightRailState(): {
  open: boolean;
  wide: boolean;
  width: number;
  tab: RightRailTab;
} {
  return useUiSelector(
    (s) => ({
      open: s.rightRailOpen,
      wide: s.rightRailWide,
      width: s.rightRailWidth,
      tab: s.rightRailTab,
    }),
    shallowEqual,
  );
}

export function useToolsNavigation(): {
  selectedGameId: string | null;
  selectedManagedToolKey: string | null;
  selectedProcessId: string | null;
  toolsViewMode: ToolsViewMode;
} {
  return useUiSelector(
    (s) => ({
      selectedGameId: s.selectedGameId,
      selectedManagedToolKey: s.selectedManagedToolKey,
      selectedProcessId: s.selectedProcessId,
      toolsViewMode: s.toolsViewMode,
    }),
    shallowEqual,
  );
}

export const uiStore = {
  getSnapshot: getUiSnapshot,
  subscribe: subscribeUi,
  setActiveTab,
  setSelectedGameId,
  setSelectedManagedToolKey,
  setSelectedProcessId,
  selectToolHierarchy,
  setToolsViewMode,
  setSidebarCollapsed,
  setRightRailOpen,
  toggleRightRail,
  setRightRailWide,
  setRightRailWidth,
  setRightRailTab,
  focusRightRail,
  setSettingsSubTab,
  openSettingsTab,
  setActiveWebuiToolId,
  openWebuiForTool,
  updateOpticalSync,
  hydrateFromStorage: hydrateUiFromStorage,
  reset: resetUiStore,
};
