// GameAutomationBox (GAB) - API 请求与 WebSocket / 轮询通道管理
import { appState, bumpToolIconRevision, bumpGameIconRevision, clearCliInspectionCacheForAdapter } from "./state.js";
import { requestJson } from "../shared/api_client.js";
import { createRealtimeSync } from "../shared/realtime_sync.js";

// 由 main.js 注入回调，避免循环依赖
const handlers = {
    onApplyGlobalSettings: () => { },
    onRenderAll: () => { },
    onRenderLiveCockpit: () => { },
    onRenderPipeline: () => { },
    onRenderSchedules: () => { },
    onRenderHistoryTable: () => { },
    onRenderHeaderAndBadges: () => { },
    onRenderToolsGrid: () => { },
    onSyncToolRunningStates: () => { },
    onSyncScheduleRunningStates: () => { },
    onRenderAnomaliesOnly: () => { },
    onRenderTerminalLogs: () => { },
    onAppendLogLine: () => { },
    onRefreshProcessStatus: () => { }
};

export function registerApiHandlers(customHandlers) {
    Object.assign(handlers, customHandlers);
}

function _syncCachesAfterMutation(url, method, body, res) {
    const upperMethod = String(method || "GET").toUpperCase();
    if (upperMethod === "GET") return;
    const cleanPath = String(url || "").split("?")[0];

    if (cleanPath === "/api/tools" && upperMethod === "POST") {
        bumpToolIconRevision(res?.tool?.id || body?.id || "");
        return;
    }
    if ((cleanPath === "/api/games" && upperMethod === "POST")
        || (cleanPath === "/api/emulators/extract-icon" && upperMethod === "POST" && res?.success)) {
        bumpGameIconRevision();
        bumpToolIconRevision();
        return;
    }
    if (cleanPath.startsWith("/api/adapters/") && (upperMethod === "POST" || upperMethod === "DELETE")) {
        const seg = cleanPath.slice("/api/adapters/".length);
        if (seg && !seg.includes("/") && seg !== "create") {
            clearCliInspectionCacheForAdapter(decodeURIComponent(seg));
        }
    }
}

export async function apiCall(url, method = "GET", body = null) {
    const res = await requestJson(url, {
        method,
        body,
        onUnauthorized: () => {
            if (window.location.pathname !== "/m") {
                window.location.href = "/m";
            }
        },
    });
    _syncCachesAfterMutation(url, method, body, res);
    return res;
}

export async function refreshState() {
    try {
        const data = await apiCall("/api/state");
        Object.assign(appState, data);
        handlers.onApplyGlobalSettings();
        handlers.onRenderAll();
    } catch (e) {
        console.error("Failed to fetch state", e);
    }
}

function setWsBadgeState(online, text) {
    const badge = document.getElementById("wsBadge");
    const txt = document.getElementById("wsStatusText");
    if (badge) badge.className = online ? "ws-badge" : "ws-badge offline";
    if (txt) txt.textContent = text;
}

const pcRealtimeSync = createRealtimeSync({
    pollMs: 3000,
    keepPollWhenConnected: false,
    stopReconnectWhenPolling: false,
    fetchPollData: () => apiCall("/api/events/poll"),
    onOpen: () => {
        setWsBadgeState(true, "服务在线");
        refreshState();
    },
    onReconnecting: () => {
        setWsBadgeState(false, "重连中...");
    },
    onMessage: (msg) => {
        handleWsMessage(msg);
    },
    onPollData: (data) => {
        if (data.running_tools !== undefined) appState.running_tools = data.running_tools;
        if (data.queue_state !== undefined) appState.queue_state = data.queue_state;
        if (data.schedule_states !== undefined) appState.schedule_states = data.schedule_states;
        if (data.shutdown_remaining_seconds !== undefined) appState.shutdown_remaining_seconds = data.shutdown_remaining_seconds;
        if (Array.isArray(data.logs)) {
            const prevLogs = appState.logs || [];
            const nextLogs = data.logs;
            const logsChanged = nextLogs.length !== prevLogs.length
                || nextLogs[nextLogs.length - 1] !== prevLogs[prevLogs.length - 1];
            if (logsChanged) {
                appState.logs = nextLogs;
                handlers.onRenderTerminalLogs();
            }
        }
        setWsBadgeState(true, "服务在线 (轮询)");
        handlers.onRenderLiveCockpit();
        handlers.onRenderPipeline();
        handlers.onSyncScheduleRunningStates();
        handlers.onRenderHeaderAndBadges();
        handlers.onSyncToolRunningStates();
    },
    onPollError: () => {
        setWsBadgeState(false, "已断开");
    },
});

export function startHttpPollFallback() {
    pcRealtimeSync.startPollFallback();
}

export function connectWebSocket() {
    pcRealtimeSync.connect();
}

export function handleWsMessage(msg) {
    const data = msg?.data;
    if (msg.type === "init_logs") {
        if (data && typeof data === "object") {
            if (Array.isArray(data.logs)) appState.logs = data.logs;
            if (data.running_tools !== undefined) appState.running_tools = data.running_tools;
            if (data.queue_state !== undefined) appState.queue_state = data.queue_state;
            if (data.schedule_states !== undefined) appState.schedule_states = data.schedule_states;
            if (data.shutdown_remaining_seconds !== undefined) {
                appState.shutdown_remaining_seconds = data.shutdown_remaining_seconds;
            }
        }
        handlers.onRenderAll();
    } else if (msg.type === "log") {
        const line = typeof data === "string" ? data : (data?.line || "");
        if (!line) return;
        appState.logs.push(line);
        if (appState.logs.length > 500) appState.logs.shift();
        handlers.onAppendLogLine(line);
    } else if (msg.type === "logs_cleared") {
        appState.logs = [];
        handlers.onRenderAll();
    } else if (msg.type === "monitor_tick") {
        appState.running_tools = data || {};
        handlers.onRenderLiveCockpit();
        handlers.onRenderHeaderAndBadges();
        handlers.onSyncToolRunningStates();
    } else if (msg.type === "status_change") {
        if (data && data.tool_id) {
            const tools = appState.config?.tools || [];
            const matched = tools.find(t => t.id === data.tool_id);
            if (matched) {
                if (data.status !== undefined) matched.last_status = data.status;
                if (data.web_ui_url !== undefined) matched.web_ui_url = data.web_ui_url;
            }
            if (data.record && data.record.run_id) {
                const hist = appState.history || [];
                const idx = hist.findIndex(r => r.run_id === data.record.run_id);
                if (idx >= 0) hist[idx] = data.record;
                else hist.unshift(data.record);
                appState.history = hist.slice(0, 40);
            }
            handlers.onRenderHistoryTable();
            handlers.onRenderLiveCockpit();
            handlers.onRenderHeaderAndBadges();
            handlers.onSyncToolRunningStates();
        } else {
            refreshState();
        }
    } else if (msg.type === "queue_update") {
        appState.queue_state = data || {};
        handlers.onRenderLiveCockpit();
        handlers.onRenderPipeline();
        handlers.onSyncScheduleRunningStates();
        handlers.onRenderHeaderAndBadges();
    } else if (msg.type === "schedule_update") {
        appState.schedule_states = data || {};
        handlers.onSyncScheduleRunningStates();
        handlers.onRenderLiveCockpit();
        handlers.onRenderHeaderAndBadges();
    } else if (msg.type === "anomaly") {
        if (data) {
            appState.anomalies = [data, ...(appState.anomalies || [])].slice(0, 30);
        }
        handlers.onRenderAnomaliesOnly();
        handlers.onRenderHeaderAndBadges();
    } else if (msg.type === "process_refresh") {
        handlers.onRefreshProcessStatus();
    } else if (msg.type === "shutdown_countdown") {
        appState.shutdown_remaining_seconds = Number(data?.remaining_seconds || 0);
        handlers.onRenderHeaderAndBadges();
    }
}

