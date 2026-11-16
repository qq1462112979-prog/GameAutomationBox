// GameAutomationBox (GAB) - API 请求与 WebSocket / 轮询通道管理
import { appState } from "./state.js";

let ws = null;
let wsFailCount = 0;
let pollFallbackTimer = null;

// 由 main.js 注入回调，避免循环依赖
const handlers = {
    onApplyGlobalSettings: () => {},
    onRenderAll: () => {},
    onRenderLiveCockpit: () => {},
    onRenderHeaderAndBadges: () => {},
    onRenderToolsGrid: () => {},
    onRenderAnomaliesOnly: () => {},
    onAppendLogLine: () => {},
    onRefreshProcessStatus: () => {}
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
            if (data.anomalies !== undefined) appState.anomalies = data.anomalies;
            if (data.logs && data.logs.length > 0) {
                appState.logs = data.logs;
            }
            const badge = document.getElementById("wsBadge");
            const txt = document.getElementById("wsStatusText");
            if (badge) badge.className = "ws-badge";
            if (txt) txt.textContent = "服务在线 (轮询)";
            handlers.onRenderAll();
        } catch (e) {
            const badge = document.getElementById("wsBadge");
            const txt = document.getElementById("wsStatusText");
            if (badge) badge.className = "ws-badge disconnected";
            if (txt) txt.textContent = "已断开";
        }
    }, 3000);
}

export function connectWebSocket() {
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
        wsFailCount++;
        const badge = document.getElementById("wsBadge");
        const txt = document.getElementById("wsStatusText");
        if (wsFailCount >= 2) {
            startHttpPollFallback();
        } else {
            if (badge) badge.className = "ws-badge disconnected";
            if (txt) txt.textContent = "重连中...";
        }
        setTimeout(connectWebSocket, 2500);
    };

    ws.onmessage = (event) => {
        try {
            const msg = JSON.parse(event.data);
            handleWsMessage(msg);
        } catch (e) {}
    };
}

export function handleWsMessage(msg) {
    if (msg.type === "init_state") {
        Object.assign(appState, msg.data);
        handlers.onApplyGlobalSettings();
        handlers.onRenderAll();
    } else if (msg.type === "log") {
        appState.logs.push(msg.data);
        if (appState.logs.length > 500) appState.logs.shift();
        handlers.onAppendLogLine(msg.data);
    } else if (msg.type === "logs_cleared") {
        appState.logs = [];
        handlers.onRenderAll();
    } else if (msg.type === "running_tools") {
        appState.running_tools = msg.data;
        handlers.onRenderLiveCockpit();
        handlers.onRenderHeaderAndBadges();
        handlers.onRenderToolsGrid();
        handlers.onRefreshProcessStatus();
    } else if (msg.type === "queue_state") {
        appState.queue_state = msg.data;
        handlers.onRenderLiveCockpit();
        handlers.onRenderHeaderAndBadges();
    } else if (msg.type === "anomalies_updated") {
        appState.anomalies = msg.data;
        handlers.onRenderAnomaliesOnly();
        handlers.onRenderHeaderAndBadges();
    } else if (msg.type === "history_updated") {
        appState.history = msg.data;
        handlers.onRenderAll();
    } else if (msg.type === "config_updated") {
        appState.config = msg.data;
        handlers.onApplyGlobalSettings();
        handlers.onRenderAll();
    }
}

