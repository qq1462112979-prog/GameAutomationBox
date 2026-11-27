// GameAutomationBox (GAB) - 移动控制台共享状态与轻量工具（避免视图/面板间循环依赖）
import { escapeHtml, fmtSecClock, POST_ACTION_LABELS } from "./shared/formatters.js";
import { requestJson } from "./shared/api_client.js";

export { escapeHtml, fmtSecClock, POST_ACTION_LABELS };

export const TOKEN_STORAGE_KEY = "gab_remote_token";
export const BOOKMARK_STORAGE_KEY = "gab_mobile_bookmarks";

export let mState = {
    config: { games: [], tools: [], queues: [], schedules: [], settings: {}, remote: {} },
    running_tools: {},
    queue_state: { running: false, step_results: [] },
    schedule_states: {},
    shutdown_remaining_seconds: 0,
    history: [],
    anomalies: [],
    logs: [],
};

export const mSession = {
    authStatus: { is_local: false, auth_required: false, authenticated: true },
    processData: null,
    activePage: "overview",
    activeTermSubtab: "logs",
    termFilter: "all",
    stdinTargetId: "",
    stepEditorOpen: false,
    confirmResolver: null,
    shutdownTickTimer: null,
};

export const mobileHooks = {
    showAuthOverlay: () => {},
    manualRefreshAll: async () => {},
    mobileRefreshProcesses: async () => {},
};

export function registerMobileHooks(hooks) {
    Object.assign(mobileHooks, hooks);
}

export function replaceMobileState(data) {
    mState = data;
}

export function showMobileToast(msg, color = "var(--c-primary)") {
    const wrap = document.getElementById("mToastContainer");
    if (!wrap) return;
    const el = document.createElement("div");
    el.className = "m-toast";
    el.style.borderLeftColor = color;
    el.textContent = msg;
    wrap.appendChild(el);
    setTimeout(() => el.remove(), 3000);
}

export function getStoredToken() {
    try {
        return localStorage.getItem(TOKEN_STORAGE_KEY) || "";
    } catch (e) {
        return "";
    }
}

export function setStoredToken(tok) {
    try {
        if (tok) localStorage.setItem(TOKEN_STORAGE_KEY, tok);
        else localStorage.removeItem(TOKEN_STORAGE_KEY);
    } catch (e) {}
}

export async function mApiCall(url, method = "GET", body = null) {
    return await requestJson(url, {
        method,
        body,
        token: getStoredToken(),
        credentials: "same-origin",
        onUnauthorized: () => mobileHooks.showAuthOverlay("登录凭证已失效或需要访问口令"),
        fallbackError: "请求失败",
    });
}
