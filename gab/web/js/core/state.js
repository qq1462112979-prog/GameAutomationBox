// GameAutomationBox (GAB) - 全局共享状态与 UI 折叠记忆管理器
import { animateCollapsibleToggle } from "../ui/motion.js";

export const appState = {
    config: { games: [], tools: [], queues: [], schedules: [], settings: {} },
    adapters: [],
    running_tools: {},
    queue_state: { running: false, step_results: [] },
    schedule_states: {},
    shutdown_remaining_seconds: 0,
    history: [],
    anomalies: [],
    logs: [],
    tray_status: { supported: false, active: false, state: "idle", tooltip: "" }
};

function _readStoredJsonArray(key) {
    try {
        const parsed = JSON.parse(localStorage.getItem(key) || "[]");
        return Array.isArray(parsed) ? parsed.map(x => String(x || "")).filter(Boolean) : [];
    } catch (_) {
        return [];
    }
}

// 跨模块共享的 UI 临时状态容器
export const uiState = {
    currentAdapterToolId: null,
    currentActiveGameId: localStorage.getItem("gab_active_game_id") || "",
    openWebuiToolIds: _readStoredJsonArray("gab_open_webui_tool_ids"),
    activeWebuiToolId: localStorage.getItem("gab_active_webui_tool_id") || "",
    webuiSessionUrls: {},
    webuiStatusByTool: {},
    monitors: [],
    monitorsLoaded: false,
    lastProcessList: null,
    toolPresence: {},
    activeContextMenuToolId: null,
    currentViewingRunId: "",
    currentViewingLogContent: "",
    currentAdapters: [],
    activeAdapterId: null,
    draftAdapter: null,
    currentAdapterTab: "preview",
    currentRemoteInfo: null,
    currentQrTargetUrl: "",
    toolIconRevisions: {},
    globalToolIconRevision: 0,
    gameIconRevision: 0
};

export function bumpToolIconRevision(toolId = "") {
    if (toolId) {
        uiState.toolIconRevisions[toolId] = (uiState.toolIconRevisions[toolId] || 0) + 1;
        return;
    }
    uiState.globalToolIconRevision = (uiState.globalToolIconRevision || 0) + 1;
}

export function bumpGameIconRevision() {
    uiState.gameIconRevision = (uiState.gameIconRevision || 0) + 1;
}

export const cliInspectionCache = new Map();

export function getCliInspectionFromStorage(cacheKey) {
    if (cliInspectionCache.has(cacheKey)) {
        return cliInspectionCache.get(cacheKey);
    }
    try {
        const raw = localStorage.getItem(`gab_cli_cache_${cacheKey}`);
        if (raw) {
            const parsed = JSON.parse(raw);
            cliInspectionCache.set(cacheKey, parsed);
            return parsed;
        }
    } catch (_) {}
    return null;
}

export function saveCliInspectionToStorage(cacheKey, data) {
    cliInspectionCache.set(cacheKey, data);
    try {
        localStorage.setItem(`gab_cli_cache_${cacheKey}`, JSON.stringify(data));
    } catch (_) {}
}

export function clearCliInspectionCacheForAdapter(adapterId = "") {
    const aid = String(adapterId || "").trim();
    const matchToken = aid ? `_${aid}_` : "";
    for (const key of Array.from(cliInspectionCache.keys())) {
        if (!matchToken || key.includes(matchToken)) {
            cliInspectionCache.delete(key);
        }
    }
    try {
        const toRemove = [];
        for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            if (!k || !k.startsWith("gab_cli_cache_")) continue;
            if (!matchToken || k.slice("gab_cli_cache_".length).includes(matchToken)) {
                toRemove.push(k);
            }
        }
        toRemove.forEach(k => localStorage.removeItem(k));
    } catch (_) {}
}

export const GAB_STORAGE_KEYS = {
    COLLAPSE: "gab_ui_collapse_memory",
    RIGHT_TAB: "gab_ui_right_tab_mode",
    RIGHT_SIDEBAR_COLLAPSED: "gab_ui_right_sidebar_collapsed",
    RIGHT_SIDEBAR_WIDE: "gab_ui_right_sidebar_wide"
};

export let collapseMemory = {};

export function initCollapseMemory() {
    try {
        const raw = localStorage.getItem(GAB_STORAGE_KEYS.COLLAPSE);
        if (raw) {
            collapseMemory = JSON.parse(raw) || {};
        }
    } catch (e) {
        console.warn("[GAB UI] 读取折叠状态记忆失败，使用空记忆", e);
        collapseMemory = {};
    }
}
initCollapseMemory();

export function saveCollapseMemory() {
    try {
        localStorage.setItem(GAB_STORAGE_KEYS.COLLAPSE, JSON.stringify(collapseMemory));
    } catch (e) {
        console.warn("[GAB UI] 保存折叠状态记忆失败", e);
    }
}

export function isCollapsed(key, defaultCollapsed = false) {
    if (collapseMemory[key] === undefined) {
        collapseMemory[key] = defaultCollapsed;
    }
    return Boolean(collapseMemory[key]);
}

export function toggleCollapsible(domId, onExpandCallback = null) {
    const el = document.getElementById(domId);
    if (!el) return;
    const nextCollapsed = !el.classList.contains("is-collapsed");
    collapseMemory[domId] = nextCollapsed;
    saveCollapseMemory();
    animateCollapsibleToggle(el, nextCollapsed);
    if (!nextCollapsed && typeof onExpandCallback === "function") {
        onExpandCallback();
    }
}

export function setCollapsibleState(domId, collapsed) {
    const el = document.getElementById(domId);
    const nextCollapsed = Boolean(collapsed);
    collapseMemory[domId] = nextCollapsed;
    saveCollapseMemory();
    if (el) {
        const alreadyCollapsed = el.classList.contains("is-collapsed") && !el.classList.contains("is-collapsing");
        if (alreadyCollapsed !== nextCollapsed) {
            animateCollapsibleToggle(el, nextCollapsed);
        }
    }
}

export function restoreStaticCollapsibleStates() {
    document.querySelectorAll(".collapsible-card[id]").forEach(card => {
        const domId = card.id;
        if (!domId) return;
        if (collapseMemory[domId] !== undefined) {
            card.classList.toggle("is-collapsed", Boolean(collapseMemory[domId]));
        } else {
            collapseMemory[domId] = card.classList.contains("is-collapsed");
        }
    });
}

