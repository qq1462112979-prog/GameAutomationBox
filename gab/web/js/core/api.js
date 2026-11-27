// GameAutomationBox (GAB) - API 请求与 WebSocket / 轮询通道管理
import { appState } from "./state.js";

let ws = null;
let wsFailCount = 0;
let wsReconnectTimer = null;
let pollFallbackTimer = null;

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

export async function apiCall(url, method = "GET", body = null) {
    const opts = { method, headers: { "Content-Type": "application/json" } };
    if (body !== null) opts.body = JSON.stringify(body);
    const resp = await fetch(url, opts);
    if (resp.status === 401) {
        if (window.location.pathname !== "/m") {
            window.location.href = "/m";
        }
        throw new Error("需要访问口令认证");
    }
    if (!resp.ok) {
        const err = await resp.json().catch(() => ({ detail: resp.statusText }));
        const rawDetail = err.detail ?? err.error ?? err.message;
        let msg = "请求失败";
        if (typeof rawDetail === "string" && rawDetail.trim()) {
            msg = rawDetail;
        } else if (Array.isArray(rawDetail) && rawDetail.length > 0) {
            msg = rawDetail
                .map((item) => (typeof item === "string" ? item : item?.msg || JSON.stringify(item)))
                .join("; ");
        } else if (rawDetail && typeof rawDetail === "object") {
            msg = rawDetail.msg || rawDetail.message || JSON.stringify(rawDetail);
        }
        throw new Error(msg);
    }
    return await resp.json();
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

export function startHttpPollFallback() {
    if (pollFallbackTimer) return;
    pollFallbackTimer = setInterval(async () => {
        try {
            const data = await apiCall("/api/events/poll");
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
            const badge = document.getElementById("wsBadge");
            const txt = document.getElementById("wsStatusText");
            if (badge) badge.className = "ws-badge";
            if (txt) txt.textContent = "服务在线 (轮询)";
            handlers.onRenderLiveCockpit();
            handlers.onRenderPipeline();
            handlers.onSyncScheduleRunningStates();
            handlers.onRenderHeaderAndBadges();
            handlers.onSyncToolRunningStates();
        } catch (e) {
            const badge = document.getElementById("wsBadge");
            const txt = document.getElementById("wsStatusText");
            if (badge) badge.className = "ws-badge offline";
            if (txt) txt.textContent = "已断开";
        }
    }, 3000);
}

export function connectWebSocket() {
    if (wsReconnectTimer) {
        clearTimeout(wsReconnectTimer);
        wsReconnectTimer = null;
    }
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
        return;
    }
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    const url = `${proto}//${location.host}/ws`;
    ws = new WebSocket(url);

    ws.onopen = () => {
        wsFailCount = 0;
        if (pollFallbackTimer) {
            clearInterval(pollFallbackTimer);
            pollFallbackTimer = null;
        }
        const badge = document.getElementById("wsBadge");
        const txt = document.getElementById("wsStatusText");
        if (badge) badge.className = "ws-badge";
        if (txt) txt.textContent = "服务在线";
        refreshState();
    };

    ws.onclose = () => {
        ws = null;
        wsFailCount++;
        const badge = document.getElementById("wsBadge");
        const txt = document.getElementById("wsStatusText");
        if (wsFailCount >= 2) {
            startHttpPollFallback();
        } else {
            if (badge) badge.className = "ws-badge offline";
            if (txt) txt.textContent = "重连中...";
        }
        if (!wsReconnectTimer) {
            wsReconnectTimer = setTimeout(() => {
                wsReconnectTimer = null;
                connectWebSocket();
            }, 2500);
        }
    };

    ws.onmessage = (event) => {
        try {
            const msg = JSON.parse(event.data);
            handleWsMessage(msg);
        } catch (e) { }
    };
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

