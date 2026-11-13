// GameAutomationBox (GAB) 前端交互控制器
// 特性：三栏式工作台 (含可展开/收起的右侧监控与异常诊断栏) + 智能分级折叠系统 + 极简轮廓 SVG 图标库 + 4 色受控语义
let appState = {
    config: { tools: [], queues: [], schedules: [], settings: {} },
    running_tools: {},
    queue_state: { running: false, step_results: [] },
    history: [],
    anomalies: [],
    logs: []
};

let ws = null;
let currentAdapterToolId = null;
let currentMaaEditorData = null;

// 记忆各个动态可折叠控件的收起状态 (true = 收起 is-collapsed, false = 展开)
const collapseMemory = {};

function isCollapsed(key, defaultCollapsed = false) {
    if (collapseMemory[key] === undefined) {
        collapseMemory[key] = defaultCollapsed;
    }
    return collapseMemory[key];
}

function toggleCollapsible(domId, onExpandCallback = null) {
    const el = document.getElementById(domId);
    if (!el) return;
    const nowCollapsed = el.classList.toggle("is-collapsed");
    collapseMemory[domId] = nowCollapsed;
    if (!nowCollapsed && typeof onExpandCallback === "function") {
        onExpandCallback();
    }
}

function setCollapsibleState(domId, collapsed) {
    const el = document.getElementById(domId);
    collapseMemory[domId] = collapsed;
    if (el) {
        el.classList.toggle("is-collapsed", collapsed);
    }
}

// -------------------------------------------------------------------------
// 极简轮廓化 SVG 图标库 (统一 stroke-width=1.85, 零 emoji)
// -------------------------------------------------------------------------
const ICONS = {
    chevron: `<svg class="icon chevron-icon" viewBox="0 0 24 24"><polyline points="6 9 12 15 18 9"></polyline></svg>`,
    play: `<svg class="icon" viewBox="0 0 24 24"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>`,
    stop: `<svg class="icon" viewBox="0 0 24 24"><rect x="6" y="6" width="12" height="12" rx="1"></rect></svg>`,
    plus: `<svg class="icon" viewBox="0 0 24 24"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>`,
    up: `<svg class="icon" viewBox="0 0 24 24"><polyline points="18 15 12 9 6 15"></polyline></svg>`,
    down: `<svg class="icon" viewBox="0 0 24 24"><polyline points="6 9 12 15 18 9"></polyline></svg>`,
    trash: `<svg class="icon" viewBox="0 0 24 24"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>`,
    close: `<svg class="icon" viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>`,
    settings: `<svg class="icon" viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"></path></svg>`,
    sliders: `<svg class="icon" viewBox="0 0 24 24"><line x1="4" y1="21" x2="4" y2="14"></line><line x1="4" y1="10" x2="4" y2="3"></line><line x1="12" y1="21" x2="12" y2="12"></line><line x1="12" y1="8" x2="12" y2="3"></line><line x1="20" y1="21" x2="20" y2="16"></line><line x1="20" y1="12" x2="20" y2="3"></line><line x1="1" y1="14" x2="7" y2="14"></line><line x1="9" y1="8" x2="15" y2="8"></line><line x1="17" y1="16" x2="23" y2="16"></line></svg>`,
    refresh: `<svg class="icon" viewBox="0 0 24 24"><polyline points="23 4 23 10 17 10"></polyline><polyline points="1 20 1 14 7 14"></polyline><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"></path></svg>`,
    terminal: `<svg class="icon" viewBox="0 0 24 24"><polyline points="4 17 10 11 4 5"></polyline><line x1="12" y1="19" x2="20" y2="19"></line></svg>`,
    window: `<svg class="icon" viewBox="0 0 24 24"><rect x="2" y="3" width="20" height="14" rx="2" ry="2"></rect><line x1="8" y1="21" x2="16" y2="21"></line><line x1="12" y1="17" x2="12" y2="21"></line></svg>`,
    eye: `<svg class="icon" viewBox="0 0 24 24"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path><circle cx="12" cy="12" r="3"></circle></svg>`,
    dock: `<svg class="icon" viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect><line x1="15" y1="3" x2="15" y2="21"></line></svg>`,
    pin: `<svg class="icon" viewBox="0 0 24 24"><polyline points="15 3 21 3 21 9"></polyline><polyline points="9 21 3 21 3 15"></polyline><line x1="21" y1="3" x2="14" y2="10"></line><line x1="3" y1="21" x2="10" y2="14"></line></svg>`,
    save: `<svg class="icon" viewBox="0 0 24 24"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"></path><polyline points="17 21 17 13 7 13 7 21"></polyline><polyline points="7 3 7 8 15 8"></polyline></svg>`,
    phone: `<svg class="icon" viewBox="0 0 24 24"><rect x="5" y="2" width="14" height="20" rx="2" ry="2"></rect><line x1="12" y1="18" x2="12.01" y2="18"></line></svg>`,
    zap: `<svg class="icon" viewBox="0 0 24 24"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"></polygon></svg>`,
    download: `<svg class="icon" viewBox="0 0 24 24"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>`,
    flask: `<svg class="icon" viewBox="0 0 24 24"><path d="M10 2v7.31"></path><path d="M14 9.3V1.99"></path><path d="M8.5 2h7"></path><path d="M14 9.3a6.5 6.5 0 1 1-4 0"></path></svg>`,
    folder: `<svg class="icon" viewBox="0 0 24 24"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path></svg>`,
    drag: `<svg class="icon drag-handle-icon" viewBox="0 0 24 24"><circle cx="9" cy="5" r="1.5"></circle><circle cx="9" cy="12" r="1.5"></circle><circle cx="9" cy="19" r="1.5"></circle><circle cx="15" cy="5" r="1.5"></circle><circle cx="15" cy="12" r="1.5"></circle><circle cx="15" cy="19" r="1.5"></circle></svg>`
};

function getToolAvatarHtml(tool) {
    if (tool.tool_type === "maafgo") {
        return `<img class="game-avatar" src="/static/assets/fgo.ico" alt="FGO" onerror="this.style.display='none'">`;
    }
    if (tool.tool_type === "zzzauto") {
        return `<img class="game-avatar" src="/static/assets/zzz.ico" alt="ZZZ" onerror="this.style.display='none'">`;
    }
    return `<div class="stat-icon-box" style="width:28px; height:28px;">${ICONS.window}</div>`;
}

// -------------------------------------------------------------------------
// 初始化与 WebSocket / HTTP 实时通道
// -------------------------------------------------------------------------
window.addEventListener("DOMContentLoaded", () => {
    try {
        window.resizeTo(1920, 1080);
    } catch (e) {}

    if (localStorage.getItem("gab_sidebar_collapsed") === "1") {
        document.getElementById("leftAppSidebar")?.classList.add("is-collapsed");
    }

    initToolsViewMode();
    refreshState();
    connectWebSocket();
});

function initToolsViewMode() {
    const mode = localStorage.getItem("gab_tools_view_mode") || "masonry";
    applyToolsViewMode(mode);
}

function toggleToolsViewMode() {
    const cur = localStorage.getItem("gab_tools_view_mode") || "masonry";
    const next = cur === "masonry" ? "single" : "masonry";
    localStorage.setItem("gab_tools_view_mode", next);
    applyToolsViewMode(next);
}

function applyToolsViewMode(mode) {
    const container = document.getElementById("toolsGridContainer");
    const txt = document.getElementById("toolsViewModeText");
    if (!container) return;
    if (mode === "single") {
        container.classList.add("view-single-col");
        if (txt) txt.textContent = "单列整宽";
    } else {
        container.classList.remove("view-single-col");
        if (txt) txt.textContent = "双列紧凑";
    }
}

function toggleSidebarCollapse() {
    const sb = document.getElementById("leftAppSidebar");
    if (!sb) return;
    const isCollapsed = sb.classList.toggle("is-collapsed");
    localStorage.setItem("gab_sidebar_collapsed", isCollapsed ? "1" : "0");
}

function showToast(msg, color = "#3b82f6") {
    const container = document.getElementById("toastContainer");
    const el = document.createElement("div");
    el.className = "toast";
    el.style.borderLeftColor = color;
    el.textContent = msg;
    container.appendChild(el);
    setTimeout(() => el.remove(), 3200);
}

// -------------------------------------------------------------------------
// 高质感操作确认弹窗 (替代丑陋的浏览器原生 confirm)
// -------------------------------------------------------------------------
let confirmDialogResolver = null;

function showConfirmDialog({
    title = "请确认操作",
    message = "确定要执行此操作吗？",
    confirmText = "确认",
    cancelText = "取消",
    isDanger = true
} = {}) {
    return new Promise((resolve) => {
        confirmDialogResolver = resolve;
        const modal = document.getElementById("confirmModal");
        const titleEl = document.getElementById("confirmModalTitle");
        const msgEl = document.getElementById("confirmModalMessage");
        const okBtn = document.getElementById("confirmModalOkBtn");
        const cancelBtn = document.getElementById("confirmModalCancelBtn");
        const iconEl = document.getElementById("confirmModalIcon");

        if (titleEl) titleEl.textContent = title;
        if (msgEl) msgEl.textContent = message;
        if (okBtn) {
            okBtn.textContent = confirmText;
            okBtn.className = isDanger ? "btn btn-danger" : "btn btn-primary";
        }
        if (cancelBtn) cancelBtn.textContent = cancelText;
        if (iconEl) {
            iconEl.className = isDanger ? "confirm-modal-icon" : "confirm-modal-icon info";
        }

        if (modal) {
            modal.classList.add("open");
            setTimeout(() => (isDanger ? cancelBtn : okBtn)?.focus(), 50);
        }
    });
}

function resolveConfirmDialog(result) {
    const modal = document.getElementById("confirmModal");
    if (modal) modal.classList.remove("open");
    if (confirmDialogResolver) {
        const fn = confirmDialogResolver;
        confirmDialogResolver = null;
        fn(Boolean(result));
    }
}

window.addEventListener("keydown", (e) => {
    const confirmModal = document.getElementById("confirmModal");
    if (confirmModal && confirmModal.classList.contains("open")) {
        if (e.key === "Escape") {
            e.preventDefault();
            resolveConfirmDialog(false);
        } else if (e.key === "Enter" && document.activeElement !== document.getElementById("confirmModalCancelBtn")) {
            e.preventDefault();
            resolveConfirmDialog(true);
        }
    }
});

async function apiCall(url, method = "GET", body = null) {
    const opts = { method, headers: { "Content-Type": "application/json" } };
    if (body !== null) opts.body = JSON.stringify(body);
    const resp = await fetch(url, opts);
    if (!resp.ok) {
        const err = await resp.json().catch(() => ({ detail: resp.statusText }));
        throw new Error(err.detail || err.error || "请求失败");
    }
    return await resp.json();
}

async function refreshState() {
    try {
        const data = await apiCall("/api/state");
        appState = data;
        applyGlobalSettingsToDOM();
        renderAll();
    } catch (e) {
        showToast("获取全局状态失败: " + e.message, "#ef4444");
    }
}

let wsFailCount = 0;
let pollFallbackTimer = null;

function connectWebSocket() {
    if (pollFallbackTimer) return;
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    ws = new WebSocket(`${proto}//${location.host}/ws`);

    ws.onopen = () => {
        wsFailCount = 0;
        const badge = document.getElementById("wsBadge");
        badge.classList.remove("offline");
        document.getElementById("wsStatusText").textContent = "实时监控在线 (WS)";
    };

    ws.onclose = () => {
        wsFailCount += 1;
        if (wsFailCount >= 2) {
            startHttpPollFallback();
            return;
        }
        const badge = document.getElementById("wsBadge");
        badge.classList.add("offline");
        document.getElementById("wsStatusText").textContent = "连接重连中...";
        setTimeout(connectWebSocket, 2500);
    };

    ws.onmessage = (evt) => {
        try {
            const msg = JSON.parse(evt.data);
            handleWsMessage(msg);
        } catch (e) {}
    };
}

function startHttpPollFallback() {
    if (pollFallbackTimer) return;
    const badge = document.getElementById("wsBadge");
    badge.classList.remove("offline");
    document.getElementById("wsStatusText").textContent = "实时监控在线 (HTTP)";
    pollFallbackTimer = setInterval(async () => {
        try {
            const data = await apiCall("/api/events/poll");
            const newLogs = data.logs || [];
            if (newLogs.length !== (appState.logs || []).length ||
                newLogs[newLogs.length - 1] !== (appState.logs || [])[(appState.logs || []).length - 1]) {
                appState.logs = newLogs;
                renderTerminalLogs();
            }
            appState.running_tools = data.running_tools || {};
            appState.queue_state = data.queue_state || { running: false };
            renderHeaderAndBadges();
            renderPipeline();
        } catch (e) {}
    }, 1500);
}

function handleWsMessage(msg) {
    const maxLines = (appState.config.settings && appState.config.settings.max_log_lines) || 1500;
    if (msg.type === "init_logs") {
        appState.logs = msg.data.logs || [];
        appState.running_tools = msg.data.running_tools || {};
        appState.queue_state = msg.data.queue_state || { running: false };
        renderTerminalLogs();
        renderHeaderAndBadges();
        renderPipeline();
    } else if (msg.type === "log") {
        const line = msg.data.line;
        appState.logs.push(line);
        if (appState.logs.length > maxLines) appState.logs.shift();
        appendSingleLogLine(line);
    } else if (msg.type === "status_change") {
        refreshState();
    } else if (msg.type === "queue_update") {
        appState.queue_state = msg.data;
        renderHeaderAndBadges();
        renderPipeline();
    } else if (msg.type === "anomaly") {
        showToast(`[Watchdog 告警] ${msg.data.tool_name}: ${msg.data.summary}`, "#ef4444");
        // 当发生异常时，自动展开右侧栏及异常诊断报告卡片
        setCollapsibleState("rcard_anomalies", false);
        refreshState();
    }
}

// -------------------------------------------------------------------------
// 右侧【实时监控与异常诊断】可展开/收起边栏控制
// -------------------------------------------------------------------------
function toggleRightSidebar() {
    const sb = document.getElementById("rightMonitorSidebar");
    if (!sb) return;
    sb.classList.toggle("collapsed");
}

function toggleRightSidebarWidth() {
    const sb = document.getElementById("rightMonitorSidebar");
    if (!sb) return;
    sb.classList.toggle("wide-mode");
}

function switchRightFilter(mode) {
    ["all", "procs", "monitor", "diagnostics"].forEach(m => {
        const btn = document.getElementById(`rtab_${m}`);
        if (btn) btn.classList.toggle("active", m === mode);
    });
    document.querySelectorAll("#rightMonitorSidebar [data-rgroup]").forEach(card => {
        const g = card.getAttribute("data-rgroup");
        if (mode === "all" || g === mode) {
            card.style.display = "block";
        } else {
            card.style.display = "none";
        }
    });
    if (mode === "procs") {
        setCollapsibleState("rcard_processes", false);
        refreshProcessStatus();
    } else if (mode === "monitor") {
        setCollapsibleState("rcard_terminal", false);
    } else if (mode === "diagnostics") {
        setCollapsibleState("rcard_watchdog", false);
        setCollapsibleState("rcard_anomalies", false);
    }
}

function focusRightSection(target) {
    const sb = document.getElementById("rightMonitorSidebar");
    if (sb && sb.classList.contains("collapsed")) {
        sb.classList.remove("collapsed");
    }
    if (target === "terminal") {
        switchRightFilter("all");
        setCollapsibleState("rcard_terminal", false);
        document.getElementById("rcard_terminal")?.scrollIntoView({ behavior: "smooth", block: "start" });
    } else if (target === "diagnostics") {
        switchRightFilter("all");
        setCollapsibleState("rcard_watchdog", false);
        setCollapsibleState("rcard_anomalies", false);
        document.getElementById("rcard_anomalies")?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
}

// -------------------------------------------------------------------------
// 视图切换与全局渲染
// -------------------------------------------------------------------------
function switchView(viewName) {
    document.querySelectorAll(".nav-item").forEach(el => {
        el.classList.toggle("active", el.getAttribute("data-view") === viewName);
    });
    document.querySelectorAll(".view-panel").forEach(el => {
        el.classList.toggle("active", el.id === `view-${viewName}`);
    });
}

function renderAll() {
    renderHeaderAndBadges();
    renderPipeline();
    renderSchedules();
    renderHistoryTable();
    renderToolsGrid();
    renderTerminalSelectors();
    renderTerminalLogs();
    renderWatchdogsAndAnomalies();
    renderGlobalSettingsForm();
    refreshProcessStatus();
}

function renderHeaderAndBadges() {
    const tools = appState.config.tools || [];
    const runningCount = Object.keys(appState.running_tools || {}).length;
    const activeScheds = (appState.config.schedules || []).filter(s => s.enabled).length;
    const anomalyCount = (appState.anomalies || []).length;

    const runBadge = document.getElementById("badgeRunningCount");
    if (runBadge) {
        runBadge.textContent = runningCount;
        runBadge.className = runningCount > 0 ? "nav-badge active-state" : "nav-badge";
    }

    const toolBadge = document.getElementById("badgeToolCount");
    if (toolBadge) toolBadge.textContent = tools.length;

    ["badgeAnomalyCount", "topAnomalyBadge", "railAnomalyBadge"].forEach(id => {
        const el = document.getElementById(id);
        if (el) {
            el.textContent = anomalyCount;
            el.className = anomalyCount > 0 ? "nav-badge danger" : "nav-badge";
        }
    });

    document.getElementById("statTotalTools").textContent = tools.length;
    const statRun = document.getElementById("statRunningTools");
    statRun.textContent = runningCount;
    statRun.style.color = runningCount > 0 ? "var(--c-active)" : "var(--text-primary)";

    document.getElementById("statActiveSchedules").textContent = `${activeScheds} 启用`;
    const statAnom = document.getElementById("statAnomalies");
    statAnom.textContent = anomalyCount;
    statAnom.style.color = anomalyCount > 0 ? "var(--c-danger)" : "var(--text-primary)";

    const qRunning = appState.queue_state && appState.queue_state.running;
    document.getElementById("btnQuickQueue").style.display = qRunning ? "none" : "inline-flex";
    document.getElementById("btnStopQueue").style.display = qRunning ? "inline-flex" : "none";

    const btnPipelineRun = document.getElementById("btnPipelineRun");
    const btnPipelineStop = document.getElementById("btnPipelineStop");
    if (btnPipelineRun) btnPipelineRun.style.display = qRunning ? "none" : "inline-flex";
    if (btnPipelineStop) btnPipelineStop.style.display = qRunning ? "inline-flex" : "none";

    const anyRunning = runningCount > 0 || qRunning;
    const btnStopMonitor = document.getElementById("btnStopMonitorTask");
    if (btnStopMonitor) {
        btnStopMonitor.style.display = anyRunning ? "inline-flex" : "none";
    }

    const qTag = document.getElementById("queueStateTag");
    if (qRunning) {
        qTag.className = "tag tag-active";
        qTag.textContent = `执行中 (${appState.queue_state.current_step_index + 1}/${appState.queue_state.total_steps}): ${appState.queue_state.current_tool_name}`;
    } else {
        qTag.className = "tag";
        qTag.textContent = "空闲待命";
    }
}

// -------------------------------------------------------------------------
// 模块 1：集中执行序列 (支持单步高级参数抽屉折叠) + 定时规则 + 历史表 (默认收起)
// -------------------------------------------------------------------------
function getMainQueue() {
    if (!appState.config.queues || appState.config.queues.length === 0) {
        appState.config.queues = [{
            id: "queue_daily_main",
            name: "日常集中执行序列 (Pipeline)",
            steps: [],
            post_action: "none"
        }];
    }
    const q = appState.config.queues[0];
    if (q && (q.name === "FGO + 绝区零 每日日常一条龙序列" || !q.name)) {
        q.name = "日常集中执行序列 (Pipeline)";
    }
    return q;
}

function renderPipeline() {
    const container = document.getElementById("pipelineContainer");
    if (!container) return;
    const queue = getMainQueue();
    const tools = appState.config.tools || [];
    const toolsMap = {};
    tools.forEach(t => toolsMap[t.id] = t);

    const stepResults = (appState.queue_state && appState.queue_state.step_results) || [];
    const resultsByStepId = {};
    stepResults.forEach(r => resultsByStepId[r.step_id] = r.status);

    const addStepFooterHtml = `
    <div style="margin-top:10px;">
        <button class="btn btn-block" style="border:1px dashed var(--border-color); background:rgba(255,255,255,0.02); height:34px; font-size:12.5px; color:var(--text-secondary); display:flex; align-items:center; justify-content:center; gap:6px;" onclick="openAddStepModal()" title="添加执行步骤">
            <svg class="icon icon-sm" viewBox="0 0 24 24"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>
            <span>添加步骤</span>
        </button>
    </div>`;

    if (!queue.steps || queue.steps.length === 0) {
        container.innerHTML = `
        <div style="color:var(--text-secondary); font-size:12.5px; padding:18px; text-align:center; background:rgba(255,255,255,0.01); border:1px dashed var(--border-color); border-radius:8px;">
            当前任务序列为空，请点击【添加步骤】加入自动化工具。
        </div>` + addStepFooterHtml;
        return;
    }

    const stepsHtml = queue.steps.map((step, idx) => {
        const tool = toolsMap[step.tool_id] || { name: `未知工具(${step.tool_id})`, game_name: "", tool_type: "custom" };
        const st = resultsByStepId[step.step_id] || "pending";
        let statusBadge = `<span class="tag">待执行</span>`;
        if (st === "running") statusBadge = `<span class="tag tag-active">运行中</span>`;
        else if (st === "completed") statusBadge = `<span class="tag tag-active">已完成</span>`;
        else if (st === "stuck" || st === "failed") statusBadge = `<span class="tag tag-danger">异常</span>`;

        const drawerKey = `step_drawer_${step.step_id || idx}`;
        const drawerCollapsed = isCollapsed(drawerKey, true); // 单步高级参数默认收起

        return `
        <div class="pipeline-step-box ${st}"
             id="step_box_${idx}"
             draggable="true"
             ondragstart="onStepDragStart(event, ${idx})"
             ondragover="onStepDragOver(event, ${idx})"
             ondragenter="onStepDragEnter(event, ${idx})"
             ondragleave="onStepDragLeave(event, ${idx})"
             ondrop="onStepDrop(event, ${idx})"
             ondragend="onStepDragEnd(event)">
            <div class="pipeline-step">
                <div style="display:flex; align-items:center; gap:8px; min-width:0; flex:1;">
                    <span class="step-drag-handle" title="拖拽调整执行顺序">
                        ${ICONS.drag}
                    </span>
                    <span class="step-index">${idx + 1}</span>
                    <input type="checkbox" ${step.enabled ? "checked" : ""} onchange="toggleStepEnabled(${idx}, this.checked)" title="启用或跳过此步骤">
                    ${getToolAvatarHtml(tool)}
                    <div style="min-width:0; flex:1;">
                        <div style="display:flex; align-items:center;">
                            <select class="step-title-select" onchange="changeStepTool(${idx}, this.value)" title="切换当前步骤的目标工具">
                                ${tools.map(t => `<option value="${t.id}" ${t.id === step.tool_id ? "selected" : ""}>${escapeHtml(t.name)}</option>`).join("")}
                            </select>
                        </div>
                        <div style="font-size:11px; color:var(--text-secondary); margin-top:3px; margin-left:3px;">
                            ${escapeHtml(tool.game_name || "未指定游戏")} · 等待 ${step.wait_after_seconds || 0}s
                        </div>
                    </div>
                </div>
                <div style="display:flex; align-items:center; gap:6px; flex-shrink:0;">
                    ${statusBadge}
                    <button class="btn-icon" onclick="toggleStepDrawer('${drawerKey}')" title="配置覆盖参数与等待时间">${ICONS.sliders}</button>
                    <button class="btn-icon danger" onclick="removeStep(${idx})" title="移除此步骤">${ICONS.trash}</button>
                </div>
            </div>
            <div id="${drawerKey}" class="pipeline-step-drawer" style="display:${drawerCollapsed ? 'none' : 'flex'}; flex-wrap:wrap; gap:10px;">
                <div style="display:flex; align-items:center; gap:6px; flex:1; min-width:220px;">
                    <span style="font-size:12px; color:var(--text-secondary);">覆盖参数:</span>
                    <input class="input" style="flex:1; height:27px; font-size:12px;" value="${escapeHtml(step.override_args || "")}" onchange="updateStepField(${idx}, 'override_args', this.value)" placeholder="留空使用默认启动参数">
                </div>
                <div style="display:flex; align-items:center; gap:6px;">
                    <span style="font-size:12px; color:var(--text-secondary);">等待时间(秒):</span>
                    <input type="number" class="input" style="width:65px; height:27px; font-size:12px;" value="${step.wait_after_seconds}" onchange="updateStepField(${idx}, 'wait_after_seconds', parseInt(this.value||0))">
                </div>
            </div>
        </div>`;
    }).join("");

    container.innerHTML = stepsHtml + addStepFooterHtml;
}

// -------------------------------------------------------------------------
// 序列步骤拖拽排序 (Drag & Drop) 与标题工具即时切换
// -------------------------------------------------------------------------
let draggedStepIdx = null;

function onStepDragStart(e, idx) {
    const targetTag = (e.target.tagName || "").toLowerCase();
    if (targetTag === "select" || targetTag === "input" || targetTag === "button" || targetTag === "option") {
        e.preventDefault();
        return;
    }
    draggedStepIdx = idx;
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", idx);
    const box = document.getElementById(`step_box_${idx}`);
    if (box) box.classList.add("is-dragging");
}

function onStepDragOver(e, idx) {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
}

function onStepDragEnter(e, idx) {
    e.preventDefault();
    if (draggedStepIdx !== null && draggedStepIdx !== idx) {
        const box = document.getElementById(`step_box_${idx}`);
        if (box) box.classList.add("drag-over");
    }
}

function onStepDragLeave(e, idx) {
    const box = document.getElementById(`step_box_${idx}`);
    if (box) box.classList.remove("drag-over");
}

async function onStepDrop(e, targetIdx) {
    e.preventDefault();
    e.stopPropagation();
    const box = document.getElementById(`step_box_${targetIdx}`);
    if (box) box.classList.remove("drag-over");

    if (draggedStepIdx !== null && draggedStepIdx !== targetIdx) {
        const steps = getMainQueue().steps;
        const [movedStep] = steps.splice(draggedStepIdx, 1);
        steps.splice(targetIdx, 0, movedStep);
        await saveQueueChanges();
        renderPipeline();
        showToast("已更新步骤顺序", "#10b981");
    }
    draggedStepIdx = null;
}

function onStepDragEnd(e) {
    draggedStepIdx = null;
    document.querySelectorAll(".pipeline-step-box").forEach(el => {
        el.classList.remove("is-dragging");
        el.classList.remove("drag-over");
    });
}

async function changeStepTool(idx, newToolId) {
    const queue = getMainQueue();
    const step = queue.steps[idx];
    if (!step) return;
    step.tool_id = newToolId;

    // 联动同步新工具默认启动参数
    const tools = appState.config.tools || [];
    const newTool = tools.find(t => t.id === newToolId);
    if (newTool && newTool.cli_args) {
        step.override_args = newTool.cli_args;
    }

    await saveQueueChanges();
    renderPipeline();
    showToast(`步骤 ${idx + 1} 已切换为: ${newTool ? newTool.name : newToolId}`, "#10b981");
}

function toggleStepDrawer(drawerKey) {
    const el = document.getElementById(drawerKey);
    if (!el) return;
    const isHidden = el.style.display === "none";
    const openDisplay = el.dataset.display || "flex";
    el.style.display = isHidden ? openDisplay : "none";
    collapseMemory[drawerKey] = !isHidden;
}

function toggleStepEnabled(idx, val) {
    getMainQueue().steps[idx].enabled = val;
}

function updateStepField(idx, field, val) {
    getMainQueue().steps[idx][field] = val;
    if (field === "wait_after_seconds" || field === "tool_id") renderPipeline();
}

function moveStep(idx, dir) {
    const steps = getMainQueue().steps;
    const target = idx + dir;
    if (target < 0 || target >= steps.length) return;
    const tmp = steps[idx];
    steps[idx] = steps[target];
    steps[target] = tmp;
    renderPipeline();
}

async function removeStep(idx) {
    const confirmDel = appState.config.settings?.confirm_before_delete !== false;
    if (confirmDel) {
        const ok = await showConfirmDialog({
            title: "移除步骤",
            message: "确定要从任务序列中移除该步骤吗？",
            confirmText: "移除步骤",
            isDanger: true
        });
        if (!ok) return;
    }
    getMainQueue().steps.splice(idx, 1);
    await saveQueueChanges();
    renderPipeline();
}

function openModal(id) {
    const el = document.getElementById(id);
    if (el) el.classList.add("open");
}

function openAddStepModal() {
    const tools = appState.config.tools || [];
    if (tools.length === 0) {
        showToast("暂无可添加的工具，请先在脚本库中纳管或导入", "#ef4444");
        return;
    }

    const select = document.getElementById("addStepToolSelect");
    if (!select) return;

    select.innerHTML = tools.map((t) => {
        return `<option value="${t.id}">${escapeHtml(t.name)} · ${escapeHtml(t.game_name || t.tool_type)}</option>`;
    }).join("");

    select.selectedIndex = 0;
    onAddStepToolChange();

    const waitInput = document.getElementById("addStepWaitSeconds");
    if (waitInput) waitInput.value = 10;
    const enabledInput = document.getElementById("addStepEnabled");
    if (enabledInput) enabledInput.checked = true;

    openModal("addStepModal");
}

async function onAddStepToolChange() {
    const select = document.getElementById("addStepToolSelect");
    if (!select) return;
    const toolId = select.value;
    const tools = appState.config.tools || [];
    const tool = tools.find(t => t.id === toolId);
    if (!tool) return;

    // 联动自动填入该工具的默认启动参数
    const argsInput = document.getElementById("addStepOverrideArgs");
    if (argsInput) {
        argsInput.value = tool.cli_args || "";
    }

    // 预览选中的第三方工具
    const preview = document.getElementById("addStepToolPreview");
    if (preview) {
        preview.innerHTML = `
            ${getToolAvatarHtml(tool)}
            <div style="flex:1; min-width:0;">
                <div style="font-weight:700; font-size:13px; color:var(--text-primary);">${escapeHtml(tool.name)}</div>
                <div style="font-size:11.5px; color:var(--text-secondary); margin-top:2px;">
                    游戏：${escapeHtml(tool.game_name || "未指定")} · 类型：${escapeHtml(tool.tool_type)} · 路径：${escapeHtml(tool.cli_exec_path ? '已配置' : '未配置')}
                </div>
            </div>
        `;
    }

    // 动态探测与渲染该工具的官方启动参数对照表与快捷预设
    try {
        const res = await apiCall("/api/tools/inspect-cli", "POST", {
            exec_path: tool.cli_exec_path || "",
            tool_type: tool.tool_type || "",
            root_dir: tool.root_dir || ""
        });
        renderCliOptionsHelper("addStepPresetsBox", "addStepOptionsBox", "addStepOverrideArgs", res);
    } catch (e) {
        // 静默
    }
}

async function confirmAddStep() {
    const select = document.getElementById("addStepToolSelect");
    if (!select || !select.value) {
        showToast("请选择要添加的脚本工具", "#ef4444");
        return;
    }

    const toolId = select.value;
    const tools = appState.config.tools || [];
    const tool = tools.find(t => t.id === toolId);
    const toolName = tool ? tool.name : toolId;

    const overrideArgs = document.getElementById("addStepOverrideArgs")?.value || "";
    const waitSeconds = parseInt(document.getElementById("addStepWaitSeconds")?.value || "10", 10);
    const enabled = document.getElementById("addStepEnabled") ? document.getElementById("addStepEnabled").checked : true;

    const newStep = {
        step_id: "step_" + Math.random().toString(36).substring(2, 8),
        tool_id: toolId,
        enabled: enabled,
        override_args: overrideArgs,
        use_gui_mode: false,
        wait_after_seconds: isNaN(waitSeconds) ? 10 : waitSeconds
    };

    getMainQueue().steps.push(newStep);
    await saveQueueChanges();
    renderPipeline();
    closeModal("addStepModal");
    showToast(`已添加步骤: ${toolName}`, "#10b981");
}

async function saveQueueChanges() {
    try {
        const q = getMainQueue();
        await apiCall("/api/queues", "POST", q);
        showToast("已保存任务序列", "#10b981");
    } catch (e) {
        showToast("保存序列失败: " + e.message, "#ef4444");
    }
}

async function startMainQueue(dryRun = false) {
    try {
        if (appState.config.settings?.auto_clear_logs_on_run) {
            await clearTerminalLogs();
        }
        const q = getMainQueue();
        await apiCall("/api/queues", "POST", q);
        const res = await apiCall(`/api/queues/${q.id}/start?dry_run=${dryRun}`, "POST");
        if (res.success) {
            showToast(dryRun ? "已启动沙盒演练序列" : res.message, "#10b981");
            focusRightSection("terminal");
        } else {
            showToast(res.error || "启动失败", "#ef4444");
        }
    } catch (e) {
        showToast("启动序列失败: " + e.message, "#ef4444");
    }
}

async function stopActiveQueue() {
    try {
        const res = await apiCall("/api/queues/stop", "POST");
        showToast(res.message || "已发送停止信号", "#ef4444");
    } catch (e) {
        showToast(e.message, "#ef4444");
    }
}

async function stopCurrentActiveTask() {
    const qRunning = appState.queue_state && appState.queue_state.running;
    if (qRunning) {
        await stopActiveQueue();
        return;
    }

    const runningToolIds = Object.keys(appState.running_tools || {});
    const currentFilter = document.getElementById("terminalFilterSelect")?.value;
    if (currentFilter && currentFilter !== "all" && runningToolIds.includes(currentFilter)) {
        await stopSingleTool(currentFilter);
        return;
    }

    if (runningToolIds.length > 0) {
        for (const tid of runningToolIds) {
            await stopSingleTool(tid);
        }
    } else {
        showToast("当前没有正在运行的自动化任务", "#3b82f6");
    }
}

function setDashboardGridMode(mode) {
    const grid = document.getElementById("pipelineScheduleGrid");
    const btnCols = document.getElementById("btnDashLayoutCols");
    const btnStack = document.getElementById("btnDashLayoutStack");
    if (!grid) return;
    const isStack = mode === "stack";
    grid.classList.toggle("stacked-mode", isStack);
    if (btnCols && btnStack) {
        btnCols.className = !isStack ? "btn btn-sm btn-primary" : "btn btn-sm";
        btnCols.style.background = !isStack ? "" : "transparent";
        btnStack.className = isStack ? "btn btn-sm btn-primary" : "btn btn-sm";
        btnStack.style.background = isStack ? "" : "transparent";
    }
}

// 定时与周期规则 (与左列任务序列保持一致的紧凑主行 + 可折叠参数抽屉结构)
function renderSchedules() {
    const schedContainer = document.getElementById("schedulesContainer");
    if (!schedContainer) return;
    const schedules = appState.config.schedules || [];
    const queues = appState.config.queues || [];
    const tools = appState.config.tools || [];

    const countTag = document.getElementById("scheduleCountTag");
    if (countTag) countTag.textContent = `${schedules.length} 项`;

    if (schedules.length === 0) {
        schedContainer.innerHTML = `<div style="color:var(--text-secondary); font-size:12.5px; padding:8px;">暂无计划，点击右上角【新增计划】创建。</div>`;
        return;
    }

    schedContainer.innerHTML = schedules.map((s, idx) => {
        const sDrawerKey = `sched_drawer_${s.id || idx}`;
        const sDrawerCollapsed = isCollapsed(sDrawerKey, false);
        const modeSummary = s.schedule_mode === "daily" ? `每日 ${escapeHtml(s.daily_time)}` : `每 ${s.interval_minutes} 分钟`;
        const statusTag = s.enabled ? `<span class="tag tag-active">已启用</span>` : `<span class="tag">未启用</span>`;

        // 计算当前选中的触发执行目标
        const currentTargetKey = `${s.target_type || "queue"}:${s.target_id || "queue_daily_main"}`;
        let targetDisplayName = "日常任务序列";

        if (s.target_type === "tool") {
            const matchedTool = tools.find(t => t.id === s.target_id);
            targetDisplayName = matchedTool ? matchedTool.name : "单个脚本工具";
        } else {
            const matchedQueue = queues.find(q => q.id === s.target_id);
            if (matchedQueue) {
                targetDisplayName = (matchedQueue.name === "FGO + 绝区零 每日日常一条龙序列" || !matchedQueue.name)
                    ? "日常任务序列"
                    : matchedQueue.name;
            }
        }

        // 动态构建包含 selected 态的目标下拉选项
        const targetOptionsHtml = [
            ...queues.map(q => {
                const qKey = `queue:${q.id}`;
                const qName = (q.name === "FGO + 绝区零 每日日常一条龙序列" || !q.name)
                    ? "日常任务序列"
                    : q.name;
                const isSel = qKey === currentTargetKey ? "selected" : "";
                return `<option value="${qKey}" ${isSel}>[任务序列] ${escapeHtml(qName)}</option>`;
            }),
            ...tools.map(t => {
                const tKey = `tool:${t.id}`;
                const isSel = tKey === currentTargetKey ? "selected" : "";
                return `<option value="${tKey}" ${isSel}>[单工具] ${escapeHtml(t.name)}</option>`;
            })
        ].join("");

        return `
        <div class="pipeline-step-box ${s.enabled ? 'completed' : ''}">
            <div class="pipeline-step">
                <div style="display:flex; align-items:center; gap:9px; min-width:0;">
                    <input type="checkbox" ${s.enabled ? "checked" : ""} onchange="updateScheduleField(${idx}, 'enabled', this.checked); saveScheduleIdx(${idx});" title="启用/禁用计划">
                    <div style="min-width:0;">
                        <div style="font-weight:700; font-size:13px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">
                            ${escapeHtml(s.name)}
                        </div>
                        <div style="font-size:11px; color:var(--text-secondary);">
                            触发：<b>${modeSummary}</b> · 目标：<b>${escapeHtml(targetDisplayName)}</b>
                        </div>
                    </div>
                </div>
                <div style="display:flex; align-items:center; gap:5px; flex-shrink:0;">
                    ${statusTag}
                    <button class="btn-icon" onclick="toggleStepDrawer('${sDrawerKey}')" title="参数设置">${ICONS.sliders}</button>
                    <button class="btn-icon primary" onclick="saveScheduleIdx(${idx})" title="保存计划">${ICONS.save}</button>
                    <button class="btn-icon danger" onclick="deleteSchedule('${s.id}')" title="删除计划">${ICONS.trash}</button>
                </div>
            </div>
            <div id="${sDrawerKey}" data-display="grid" class="pipeline-step-drawer" style="padding-left:12px; display:${sDrawerCollapsed ? 'none' : 'grid'}; grid-template-columns: 1fr 1fr; gap:8px;">
                <div>
                    <div style="font-size:11px; color:var(--text-secondary); margin-bottom:2px;">计划名称</div>
                    <input class="input" style="height:27px; font-size:12px;" value="${escapeHtml(s.name)}" onchange="updateScheduleField(${idx}, 'name', this.value)">
                </div>
                <div>
                    <div style="font-size:11px; color:var(--text-secondary); margin-bottom:2px;">执行目标</div>
                    <select class="input" style="height:27px; font-size:12px;" onchange="updateScheduleTarget(${idx}, this.value); renderSchedules();">
                        ${targetOptionsHtml}
                    </select>
                </div>
                <div>
                    <div style="font-size:11px; color:var(--text-secondary); margin-bottom:2px;">触发模式</div>
                    <select class="input" style="height:27px; font-size:12px;" onchange="updateScheduleField(${idx}, 'schedule_mode', this.value)">
                        <option value="daily" ${s.schedule_mode === "daily" ? "selected" : ""}>每日定时</option>
                        <option value="interval" ${s.schedule_mode === "interval" ? "selected" : ""}>周期循环 (分钟)</option>
                    </select>
                </div>
                <div>
                    <div style="font-size:11px; color:var(--text-secondary); margin-bottom:2px;">${s.schedule_mode === "daily" ? "触发时间 (HH:MM)" : "循环间隔 (分钟)"}</div>
                    ${s.schedule_mode === "daily" ? `
                        <input type="time" class="input" style="height:27px; font-size:12px;" value="${escapeHtml(s.daily_time)}" onchange="updateScheduleField(${idx}, 'daily_time', this.value)">
                    ` : `
                        <input type="number" class="input" style="height:27px; font-size:12px;" value="${s.interval_minutes}" onchange="updateScheduleField(${idx}, 'interval_minutes', parseInt(this.value||60))">
                    `}
                </div>
            </div>
        </div>`;
    }).join("");

    schedules.forEach((s, idx) => {
        const selects = schedContainer.querySelectorAll(".pipeline-step-box")[idx]?.querySelectorAll("select");
        if (selects && selects[0]) selects[0].value = `${s.target_type}:${s.target_id}`;
    });
}

function updateScheduleField(idx, field, val) {
    appState.config.schedules[idx][field] = val;
    if (field === "schedule_mode") renderSchedules();
}

function updateScheduleTarget(idx, combined) {
    const [ttype, tid] = combined.split(":");
    appState.config.schedules[idx].target_type = ttype;
    appState.config.schedules[idx].target_id = tid;
}

async function saveScheduleIdx(idx) {
    const item = appState.config.schedules[idx];
    await apiCall("/api/schedules", "POST", item);
    showToast(`已保存定时规则: ${item.name}`, "#10b981");
    refreshState();
}

async function addNewSchedule() {
    const q = getMainQueue();
    const newItem = {
        id: "sched_" + Math.random().toString(36).substring(2, 8),
        name: "每日定时清理",
        enabled: true,
        target_type: "queue",
        target_id: q.id,
        schedule_mode: "daily",
        daily_time: "20:00",
        interval_minutes: 240,
        weekdays: [0, 1, 2, 3, 4, 5, 6]
    };
    await apiCall("/api/schedules", "POST", newItem);
    showToast("已新增定时规则", "#10b981");
    refreshState();
}

async function deleteSchedule(id) {
    const confirmDel = appState.config.settings?.confirm_before_delete !== false;
    if (confirmDel) {
        const ok = await showConfirmDialog({
            title: "删除定时计划",
            message: "确定要删除该定时触发规则吗？删除后该计划将停止自动执行。",
            confirmText: "删除规则",
            isDanger: true
        });
        if (!ok) return;
    }
    await apiCall(`/api/schedules/${id}`, "DELETE");
    showToast("已删除定时规则", "#10b981");
    refreshState();
}

function renderHistoryTable() {
    const tbody = document.getElementById("historyTableBody");
    if (!tbody) return;
    const list = appState.history || [];
    const histTag = document.getElementById("historyCountTag");
    if (histTag) histTag.textContent = `${list.length} 条记录`;

    if (list.length === 0) {
        tbody.innerHTML = `<tr><td colspan="7" style="color:var(--text-secondary); text-align:center; padding:14px;">暂无运行记录，可点击顶部【沙盒演练】或【一键启动日常序列】。</td></tr>`;
        return;
    }
    tbody.innerHTML = list.slice(0, 15).map(item => {
        let badge = `<span class="tag">${escapeHtml(item.status)}</span>`;
        if (item.status === "completed") badge = `<span class="tag tag-active">正常完成 (0)</span>`;
        else if (item.status === "running") badge = `<span class="tag tag-primary">运行中</span>`;
        else if (item.status === "stuck") badge = `<span class="tag tag-danger">卡死拦截</span>`;
        else if (item.status === "failed") badge = `<span class="tag tag-danger">异常 (${item.exit_code})</span>`;
        else if (item.status === "terminated") badge = `<span class="tag">手动终止</span>`;

        return `
        <tr>
            <td style="font-weight:600;">${escapeHtml(item.tool_name)}</td>
            <td>${escapeHtml(item.start_time)}</td>
            <td>${escapeHtml(item.end_time || "-")}</td>
            <td>${item.duration_seconds ? item.duration_seconds + "s" : "-"}</td>
            <td><code style="font-size:11.5px; color:var(--text-secondary);">${escapeHtml(item.command_line)}</code></td>
            <td>${badge}</td>
            <td>
                <button class="btn-icon" onclick="focusRightSection('terminal')" title="在右侧栏查看终端输出">${ICONS.terminal}</button>
            </td>
        </tr>`;
    }).join("");
}

// -------------------------------------------------------------------------
// 模块 2：脚本库管理 (支持单游戏一级卡片折叠 + 内部快捷面板折叠 + 路径/版本详情默认折叠)
// -------------------------------------------------------------------------

// -------------------------------------------------------------------------
// 模块 2：脚本库分级管理 (一级游戏卡片 + 醒目策略预设 + 二级脚本条目)
// -------------------------------------------------------------------------

function toggleAllGameCards(expand) {
    const games = appState.config.games || [];
    games.forEach(g => {
        setCollapsibleState(`game_card_${g.id}`, !expand);
    });
    setCollapsibleState("game_card_uncategorized", !expand);
}

function toggleAllToolCards(expand) {
    const tools = appState.config.tools || [];
    const currentTools = currentActiveGameId === "uncategorized"
        ? tools.filter(t => !(appState.config.games || []).some(g => g.id === t.game_id))
        : (currentActiveGameId ? tools.filter(t => t.game_id === currentActiveGameId) : tools);
    currentTools.forEach(tool => {
        setCollapsibleState(`tool_card_${tool.id}`, !expand);
    });
}

let currentActiveGameId = localStorage.getItem("gab_active_game_id") || "";

function selectGameTab(gameId) {
    currentActiveGameId = gameId;
    localStorage.setItem("gab_active_game_id", gameId);
    renderToolsGrid();
}

function getGameIconHtml(game, isTab = false) {
    const iconKey = (game?.icon_key || "").toLowerCase();
    const name = (game?.name || "").toLowerCase();
    const imgClass = isTab ? "game-tab-icon" : "game-active-avatar";
    const size = isTab ? "18px" : "34px";

    if (iconKey === "fgo" || name.includes("fgo") || name.includes("冠位指定")) {
        return `<img class="${imgClass}" style="width:${size}; height:${size}; object-fit:contain; border-radius:${isTab ? '3px' : '8px'}; flex-shrink:0;" src="/static/assets/fgo.ico" alt="FGO" onerror="this.outerHTML=getToolDefaultIconSvg()">`;
    }
    if (iconKey === "zzz" || name.includes("zzz") || name.includes("绝区零")) {
        return `<img class="${imgClass}" style="width:${size}; height:${size}; object-fit:contain; border-radius:${isTab ? '3px' : '8px'}; flex-shrink:0;" src="/static/assets/zzz.ico" alt="ZZZ" onerror="this.outerHTML=getToolDefaultIconSvg()">`;
    }
    if (iconKey === "bb" || name.includes("bbchannel") || name.includes("bb")) {
        return `<img class="${imgClass}" style="width:${size}; height:${size}; object-fit:contain; border-radius:${isTab ? '3px' : '8px'}; flex-shrink:0;" src="/static/assets/bb.png" alt="BB" onerror="this.outerHTML=getToolDefaultIconSvg()">`;
    }
    return `<div class="${imgClass}" style="width:${size}; height:${size}; display:flex; align-items:center; justify-content:center; color:var(--text-secondary); background:rgba(255,255,255,0.04); border:1px solid var(--border-subtle); border-radius:${isTab ? '3px' : '8px'}; flex-shrink:0;">${ICONS.sliders}</div>`;
}

const POLICY_PRESET_ITEMS = [
    {
        key: "standard",
        name: "标准全自动",
        tag: "闭环推荐",
        color: "var(--c-primary)",
        desc: "启动自动拉起模拟器/客户端，任务完成后全关释放内存"
    },
    {
        key: "pipeline",
        name: "流水线串联",
        tag: "常驻待命",
        color: "var(--c-active)",
        desc: "按需拉起模拟器，完成后仅关游戏客户端保持模拟器待命"
    },
    {
        key: "keep_alive",
        name: "前台保活调试",
        tag: "人工观察",
        color: "var(--c-warning)",
        desc: "不自动关闭，保持前台运行以便观察战斗画面与调试"
    },
    {
        key: "night_idle",
        name: "夜间无人值守",
        tag: "节能挂机",
        color: "#a855f7",
        desc: "全自动闭环，完成后全关模拟器并联动系统休眠/关机"
    },
    {
        key: "custom",
        name: "自定义触发条件",
        tag: "自由定制",
        color: "#ec4899",
        desc: "由您自由配置启动前与任务完成后的进程起停与超时条件"
    }
];

let triggerPanelOpenMap = {}; // 记录每个游戏的触发条件控制舱展开状态

function toggleTriggerRulesPanel(gameId) {
    triggerPanelOpenMap[gameId] = !triggerPanelOpenMap[gameId];
    renderToolsGrid();
}

function togglePolicyDropdown(gameId, event) {
    if (event) event.stopPropagation();
    const dropdown = document.getElementById(`policyDropdown_${gameId}`);
    if (!dropdown) return;
    const wasOpen = dropdown.classList.contains("open");
    document.querySelectorAll(".custom-policy-dropdown.open").forEach(el => el.classList.remove("open"));
    if (!wasOpen) {
        dropdown.classList.add("open");
    }
}

async function selectPolicyFromDropdown(gameId, policyKey) {
    document.querySelectorAll(".custom-policy-dropdown.open").forEach(el => el.classList.remove("open"));
    if (policyKey === "custom") {
        triggerPanelOpenMap[gameId] = true;
    }
    await switchGamePolicy(gameId, policyKey);
}

// 点击页面空白处自动关闭自定义下拉菜单
document.addEventListener("click", (e) => {
    if (!e.target.closest(".custom-policy-dropdown")) {
        document.querySelectorAll(".custom-policy-dropdown.open").forEach(el => el.classList.remove("open"));
    }
});

// 渲染美观的自定义下拉菜单与自定义触发条件舱
function renderPolicySelectorHtml(game) {
    const curPolicy = game.process_policy || "standard";
    const activePreset = POLICY_PRESET_ITEMS.find(p => p.key === curPolicy) || POLICY_PRESET_ITEMS[0];
    const isTriggerOpen = Boolean(triggerPanelOpenMap[game.id]);

    return `
    <div class="policy-control-bar">
        <div class="policy-bar-left">
            <span class="policy-bar-label">进程管控策略:</span>
            <!-- 自定义美观下拉菜单 (非原生 HTML select) -->
            <div class="custom-policy-dropdown" id="policyDropdown_${game.id}">
                <div class="custom-dropdown-trigger" onclick="togglePolicyDropdown('${game.id}', event)" title="点击展开预设策略菜单">
                    <div class="dropdown-trigger-content">
                        <span class="policy-dot" style="background:${activePreset.color};"></span>
                        <span>${escapeHtml(activePreset.name)}</span>
                        <span class="tag" style="font-size:10px; padding:0 4px; border-color:${activePreset.color}; color:${activePreset.color};">${escapeHtml(activePreset.tag)}</span>
                    </div>
                    <svg class="icon icon-sm dropdown-chevron" viewBox="0 0 24 24"><polyline points="6 9 12 15 18 9"></polyline></svg>
                </div>
                <div class="custom-dropdown-menu">
                    ${POLICY_PRESET_ITEMS.map(p => `
                    <div class="dropdown-menu-item ${p.key === curPolicy ? 'active' : ''}" onclick="selectPolicyFromDropdown('${game.id}', '${p.key}')">
                        <div class="dropdown-menu-item-top">
                            <div style="display:flex; align-items:center; gap:6px;">
                                <span class="policy-dot" style="background:${p.color};"></span>
                                <span class="dropdown-menu-item-name">${escapeHtml(p.name)}</span>
                            </div>
                            <span class="tag" style="font-size:10px; padding:0 4px; border-color:${p.color}; color:${p.color};">${escapeHtml(p.tag)}</span>
                        </div>
                        <div class="dropdown-menu-item-desc">${escapeHtml(p.desc)}</div>
                    </div>`).join("")}
                </div>
            </div>
            <span style="font-size:12px; color:var(--text-secondary); margin-left:4px;">${escapeHtml(activePreset.desc)}</span>
        </div>
        <div class="policy-bar-right">
            <button class="btn btn-sm ${isTriggerOpen ? 'btn-primary' : ''}" style="height:30px; font-size:12px;" onclick="toggleTriggerRulesPanel('${game.id}')" title="自定义进程启动与终止的判定条件与动作">
                ${ICONS.sliders}
                <span>${isTriggerOpen ? '收起触发条件' : '自定义触发条件'}</span>
            </button>
        </div>
    </div>
    ${isTriggerOpen ? renderTriggerRulesPanelHtml(game) : ''}`;
}

// 渲染自定义起停触发条件控制舱
function renderTriggerRulesPanelHtml(game) {
    const custom = game.policy_custom_config || {};
    const preStart = custom.pre_start_emulator !== undefined ? custom.pre_start_emulator : (game.process_policy !== "keep_alive");
    const preKill = custom.pre_kill_stale !== undefined ? custom.pre_kill_stale : false;
    const preWait = custom.pre_wait_sec !== undefined ? custom.pre_wait_sec : 15;
    const preCmd = custom.pre_launch_cmd || "";

    const postSuccess = custom.post_action_success || (game.process_policy === "pipeline" ? "close_game" : (game.process_policy === "keep_alive" ? "keep_alive" : "close_emulator"));
    const postFail = custom.post_action_failure || "terminate_all";
    const postSys = custom.post_system_action || (game.process_policy === "night_idle" ? "hibernate" : "none");
    const postDelay = custom.post_delay_sec !== undefined ? custom.post_delay_sec : 3;
    const procs = (custom.extra_kill_processes && custom.extra_kill_processes.length > 0)
        ? custom.extra_kill_processes.join(", ")
        : (game.game_process_names || []).join(", ");

    return `
    <div class="trigger-rules-panel">
        <div style="display:flex; align-items:center; justify-content:space-between; border-bottom:1px solid rgba(255,255,255,0.06); padding-bottom:6px;">
            <div style="font-size:12.5px; font-weight:700; color:var(--text-primary); display:flex; align-items:center; gap:6px;">
                ${ICONS.sliders}
                <span>自定义进程启动与终止触发条件 (所属游戏级全局生效)</span>
            </div>
            <div style="font-size:11px; color:var(--text-secondary);">修改后点击下方保存，将自动更新名下所有脚本的联动起停策略</div>
        </div>

        <div class="trigger-rules-grid">
            <!-- 启动前触发条件 -->
            <div class="trigger-rule-box">
                <div class="trigger-rule-box-title">
                    <svg class="icon icon-sm" viewBox="0 0 24 24"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>
                    <span>启动触发条件 (Pre-Execution)</span>
                </div>
                <div class="trigger-rule-item">
                    <label style="display:flex; align-items:center; gap:6px; cursor:pointer; color:var(--text-primary); font-size:12px;">
                        <input type="checkbox" id="chk_pre_start_${game.id}" ${preStart ? 'checked' : ''}>
                        <span>任务执行前自动拉起模拟器与游戏客户端</span>
                    </label>
                </div>
                <div class="trigger-rule-item">
                    <label style="display:flex; align-items:center; gap:6px; cursor:pointer; color:var(--text-primary); font-size:12px;">
                        <input type="checkbox" id="chk_pre_kill_${game.id}" ${preKill ? 'checked' : ''}>
                        <span>启动前强行查杀残留卡死进程 (防多开与端口冲突)</span>
                    </label>
                </div>
                <div class="trigger-rule-item" style="display:grid; grid-template-columns: 140px 1fr; align-items:center; gap:8px;">
                    <label>就绪等待超时时间(秒):</label>
                    <input type="number" id="input_pre_wait_${game.id}" class="input" style="height:26px; font-size:11.5px;" value="${preWait}" min="3" max="180">
                </div>
                <div class="trigger-rule-item">
                    <label>伴随启动命令/脚本路径 (可选):</label>
                    <input id="input_pre_cmd_${game.id}" class="input" style="height:26px; font-size:11.5px;" value="${escapeHtml(preCmd)}" placeholder="如伴随拉起加速器或前置初始化脚本">
                </div>
            </div>

            <!-- 任务完成后终止触发条件 -->
            <div class="trigger-rule-box">
                <div class="trigger-rule-box-title">
                    <svg class="icon icon-sm" viewBox="0 0 24 24"><rect x="6" y="6" width="12" height="12" rx="1"></rect></svg>
                    <span>终止触发条件 (Post-Execution)</span>
                </div>
                <div class="trigger-rule-item" style="display:grid; grid-template-columns: 140px 1fr; align-items:center; gap:8px;">
                    <label>任务成功完成触发动作:</label>
                    <select id="sel_post_success_${game.id}" class="input" style="height:26px; font-size:11.5px;">
                        <option value="close_emulator" ${postSuccess === 'close_emulator' ? 'selected' : ''}>关闭模拟器与游戏 (全释放)</option>
                        <option value="close_game" ${postSuccess === 'close_game' ? 'selected' : ''}>仅关闭游戏客户端 (保持模拟器待命)</option>
                        <option value="keep_alive" ${postSuccess === 'keep_alive' ? 'selected' : ''}>保持全部运行 (不自动关闭)</option>
                    </select>
                </div>
                <div class="trigger-rule-item" style="display:grid; grid-template-columns: 140px 1fr; align-items:center; gap:8px;">
                    <label>任务异常卡死触发动作:</label>
                    <select id="sel_post_fail_${game.id}" class="input" style="height:26px; font-size:11.5px;">
                        <option value="terminate_all" ${postFail === 'terminate_all' ? 'selected' : ''}>强杀全部关联进程 (释放内存)</option>
                        <option value="keep_alive" ${postFail === 'keep_alive' ? 'selected' : ''}>保持现场前台运行 (方便排查)</option>
                    </select>
                </div>
                <div class="trigger-rule-item" style="display:grid; grid-template-columns: 140px 1fr; align-items:center; gap:8px;">
                    <label>任务完成后系统联动:</label>
                    <select id="sel_post_sys_${game.id}" class="input" style="height:26px; font-size:11.5px;">
                        <option value="none" ${postSys === 'none' ? 'selected' : ''}>无动作 (保持电脑运行)</option>
                        <option value="hibernate" ${postSys === 'hibernate' ? 'selected' : ''}>系统休眠 (Hibernate)</option>
                        <option value="shutdown" ${postSys === 'shutdown' ? 'selected' : ''}>自动关机 (Shutdown)</option>
                    </select>
                </div>
                <div class="trigger-rule-item" style="display:grid; grid-template-columns: 140px 1fr; align-items:center; gap:8px;">
                    <label>终止前缓冲等待(秒):</label>
                    <input type="number" id="input_post_delay_${game.id}" class="input" style="height:26px; font-size:11.5px;" value="${postDelay}" min="0" max="60">
                </div>
                <div class="trigger-rule-item">
                    <label>受控目标进程名 (逗号分隔):</label>
                    <input id="input_post_procs_${game.id}" class="input" style="height:26px; font-size:11.5px;" value="${escapeHtml(procs)}" placeholder="如 dnplayer.exe, ZenlessZoneZero.exe">
                </div>
            </div>
        </div>

        <div style="display:flex; justify-content:flex-end; gap:8px; padding-top:6px; border-top:1px solid rgba(255,255,255,0.06);">
            <button class="btn btn-sm" onclick="toggleTriggerRulesPanel('${game.id}')">收起</button>
            <button class="btn btn-sm btn-primary" onclick="saveCustomTriggerRules('${game.id}')">
                ${ICONS.save}
                <span>保存并应用到脚本</span>
            </button>
        </div>
    </div>`;
}

// 保存自定义触发条件并同步联动该游戏下的全部脚本
async function saveCustomTriggerRules(gameId) {
    const game = (appState.config.games || []).find(g => g.id === gameId);
    if (!game) return;

    const preStart = document.getElementById(`chk_pre_start_${gameId}`)?.checked ?? true;
    const preKill = document.getElementById(`chk_pre_kill_${gameId}`)?.checked ?? false;
    const preWait = parseInt(document.getElementById(`input_pre_wait_${gameId}`)?.value || "15", 10);
    const preCmd = document.getElementById(`input_pre_cmd_${gameId}`)?.value.trim() || "";

    const postSuccess = document.getElementById(`sel_post_success_${gameId}`)?.value || "close_emulator";
    const postFail = document.getElementById(`sel_post_fail_${gameId}`)?.value || "terminate_all";
    const postSys = document.getElementById(`sel_post_sys_${gameId}`)?.value || "none";
    const postDelay = parseInt(document.getElementById(`input_post_delay_${gameId}`)?.value || "3", 10);
    const procsRaw = document.getElementById(`input_post_procs_${gameId}`)?.value.trim() || "";
    const procsList = procsRaw ? procsRaw.split(/[,，\s]+/).filter(Boolean) : [];

    game.process_policy = "custom";
    game.policy_custom_config = {
        pre_start_emulator: preStart,
        pre_kill_stale: preKill,
        pre_wait_sec: preWait,
        pre_launch_cmd: preCmd,
        post_action_success: postSuccess,
        post_action_failure: postFail,
        post_system_action: postSys,
        post_delay_sec: postDelay,
        extra_kill_processes: procsList
    };
    if (procsList.length > 0) {
        game.game_process_names = procsList;
    }

    try {
        await apiCall("/api/games", "POST", game);

        // 同步联动该游戏下的所有脚本
        const tools = (appState.config.tools || []).filter(t => t.game_id === gameId);
        for (const tool of tools) {
            tool.process_policy = "custom";
            tool.auto_start_emulator = preStart;
            tool.close_emulator_after = (postSuccess === "close_emulator");
            await apiCall("/api/tools", "POST", tool);
        }

        showToast("已保存自定义触发条件并同步联动名下脚本", "#10b981");
        await refreshState();
    } catch (e) {
        showToast("保存触发条件失败: " + e.message, "#ef4444");
    }
}

// 切换游戏管控策略预设并智能联动脚本
async function switchGamePolicy(gameId, policyKey) {
    const games = appState.config.games || [];
    const game = games.find(g => g.id === gameId);
    if (!game) return;

    game.process_policy = policyKey;

    try {
        await apiCall("/api/games", "POST", game);

        // 联动属于该游戏名下的全部脚本
        const tools = (appState.config.tools || []).filter(t => t.game_id === gameId);
        for (const tool of tools) {
            tool.process_policy = policyKey;
            if (policyKey === "standard") {
                tool.auto_start_emulator = true;
                tool.close_emulator_after = true;
            } else if (policyKey === "pipeline") {
                tool.auto_start_emulator = true;
                tool.close_emulator_after = false;
            } else if (policyKey === "keep_alive") {
                tool.auto_start_emulator = false;
                tool.close_emulator_after = false;
            } else if (policyKey === "night_idle") {
                tool.auto_start_emulator = true;
                tool.close_emulator_after = true;
            } else if (policyKey === "custom" && game.policy_custom_config) {
                const cfg = game.policy_custom_config;
                if (cfg.pre_start_emulator !== undefined) tool.auto_start_emulator = cfg.pre_start_emulator;
                if (cfg.post_action_success !== undefined) tool.close_emulator_after = (cfg.post_action_success === "close_emulator");
            }
            await apiCall("/api/tools", "POST", tool);
        }

        const preset = POLICY_PRESET_ITEMS.find(p => p.key === policyKey);
        showToast(`已切换为【${preset ? preset.name : policyKey}】策略，已同步联动名下脚本`, "#10b981");
        await refreshState();
    } catch (e) {
        showToast("切换策略预设失败: " + e.message, "#ef4444");
    }
}

// 渲染单个脚本卡片（二级条目）
function renderSingleToolCardHtml(tool) {
    const runningMap = appState.running_tools || {};
    const globalSettings = appState.config.settings || {};
    const defServer = globalSettings.default_fgo_server || "B服";
    const defPreset = globalSettings.default_maafgo_preset || "default";

    const isRunning = Boolean(runningMap[tool.id]);
    const up = tool.update || {};
    const cardId = `tool_card_${tool.id}`;
    const cardCollapsed = isCollapsed(cardId, false);

    // 四大同级板块
    const paramsSubId = `sub_tool_params_${tool.id}`;
    const paramsCollapsed = isCollapsed(paramsSubId, false);

    const pathsSubId = `sub_tool_paths_${tool.id}`;
    const pathsCollapsed = isCollapsed(pathsSubId, true);

    const metaSubId = `sub_tool_meta_${tool.id}`;
    const metaCollapsed = isCollapsed(metaSubId, true);

    const updateSubId = `sub_tool_update_${tool.id}`;
    const updateCollapsed = isCollapsed(updateSubId, true);

    let toolPresets = [];
    if (tool.tool_type === "zzzauto") {
        toolPresets = [
            { name: "推荐一条龙 (-o -c)", args: "-o -c" },
            { name: "仅一条龙 (-o)", args: "-o" },
            { name: "完成后关机 (-o -c -s)", args: "-o -c -s" }
        ];
    } else if (tool.tool_type === "maafgo") {
        toolPresets = [
            { name: "日常全自动 (--quit-after-run)", args: '--autostart -i "默认设置" --quit-after-run' },
            { name: "仅触发运行 (不退出)", args: '--autostart -i "默认设置"' }
        ];
    } else {
        toolPresets = [
            { name: "默认日常 (-d)", args: "-d" }
        ];
    }

    const maafgoSubId = `sub_maafgo_quick_${tool.id}`;
    const maafgoQuickCollapsed = isCollapsed(maafgoSubId, false);

    const typeLabelMap = {
        maafgo: `<span class="tag tag-primary">MaaFgo 专向适配</span>`,
        zzzauto: `<span class="tag tag-primary">ZZZAuto 一条龙适配</span>`,
        maa_generic: `<span class="tag">通用 MAA</span>`,
        custom: `<span class="tag">自定义</span>`
    };

    const fgoServers = ["B服", "日服", "迁移服", "应用宝服", "小米服", "9游服", "4399服", "vivo服"];
    const fgoPresets = [
        { val: "default", label: "预设: 日常戴冠战 (default)" },
        { val: "daily_event", label: "预设: 日常活动 (daily_event)" },
        { val: "battle_only", label: "预设: 纯战斗 (battle_only)" },
        { val: "story", label: "预设: 清主线 (story)" },
        { val: "daily_training", label: "预设: 日常养成 (daily_training)" },
        { val: "current", label: "保持当前实例已勾选序列" }
    ];

    const maafgoSpecialBox = tool.tool_type === "maafgo" ? `
    <div id="${maafgoSubId}" class="quick-launch-panel collapsible-sub ${maafgoQuickCollapsed ? 'is-collapsed' : ''}">
        <div class="collapsible-sub-header" onclick="toggleCollapsible('${maafgoSubId}')">
            <div style="display:flex; align-items:center; gap:6px; color:var(--text-primary); font-weight:700;">
                ${ICONS.chevron}
                ${ICONS.zap}
                <span>FGO 快捷启动</span>
            </div>
            <span class="tag">12701 API + F10</span>
        </div>
        <div class="collapsible-sub-body">
            <div style="display:grid; grid-template-columns: 0.9fr 1.1fr; gap:8px; margin-bottom:10px;">
                <div>
                    <div style="font-size:11px; color:var(--text-secondary); margin-bottom:3px;">区服版本</div>
                    <select id="fgoServerSelect_${tool.id}" class="input">
                        ${fgoServers.map(s => `<option value="${s}" ${s === defServer ? "selected" : ""}>${s}</option>`).join("")}
                    </select>
                </div>
                <div>
                    <div style="font-size:11px; color:var(--text-secondary); margin-bottom:3px;">任务方案</div>
                    <select id="fgoPresetSelect_${tool.id}" class="input">
                        ${fgoPresets.map(p => `<option value="${p.val}" ${p.val === defPreset ? "selected" : ""}>${p.label}</option>`).join("")}
                    </select>
                </div>
            </div>
            <div style="display:flex; flex-wrap:wrap; gap:6px; align-items:center;">
                <button class="btn btn-primary" onclick="oneClickStartMaaFgo('${tool.id}')" title="拉起模拟器与游戏并执行任务">
                    ${ICONS.play}
                    <span>启动并执行</span>
                </button>
                <button class="btn" onclick="launchFgoOnly('${tool.id}')" title="仅启动模拟器并打开客户端">
                    ${ICONS.phone}
                    <span>仅拉模拟器</span>
                </button>
                <button class="btn" onclick="triggerMaaFgoStartInterface('${tool.id}')" title="触发已打开的 MaaFgo 开始任务 (F10)">
                    ${ICONS.zap}
                    <span>触发开始 (F10)</span>
                </button>
                <button class="btn-icon danger" onclick="stopMaaFgoTasksInterface('${tool.id}')" title="停止 MaaFgo 当前任务 (12701 API / F11)">
                    ${ICONS.stop}
                </button>
            </div>
        </div>
    </div>` : "";

    const isZzz = tool.tool_type === "zzzauto";
    const docLink = isZzz
        ? `<a href="https://one-dragon.com/zzz/zh/home.html" target="_blank" class="tag" style="text-decoration:none; color:var(--c-primary); font-weight:600;" onclick="event.stopPropagation()">官网文档</a>`
        : "";

    return `
    <div id="${cardId}" class="collapsible-card ${cardCollapsed ? 'is-collapsed' : ''}" style="border-color:${isRunning ? 'var(--c-active)' : 'var(--border-subtle)'}; background:var(--bg-surface); margin-bottom:12px;">
        <!-- 二级脚本卡片头部 -->
        <div class="collapsible-header" onclick="toggleCollapsible('${cardId}')">
            <div class="collapsible-title">
                ${ICONS.chevron}
                ${getToolAvatarHtml(tool)}
                <div style="min-width:0;">
                    <div style="display:flex; align-items:center; gap:7px; flex-wrap:wrap;">
                        <span style="font-size:13.5px; font-weight:700;">${escapeHtml(tool.name)}</span>
                        ${typeLabelMap[tool.tool_type] || ""}
                        ${docLink}
                        ${isRunning ? `<span class="tag tag-active">运行中</span>` : ""}
                    </div>
                    <div style="font-size:11.5px; color:var(--text-secondary); font-weight:400; margin-top:2px;">
                        版本 <code>${escapeHtml(up.current_version || "未知")}</code> · 路径 <code>${escapeHtml(tool.root_dir ? "已绑定" : "未绑定")}</code>
                    </div>
                </div>
            </div>
            <div class="collapsible-actions" onclick="event.stopPropagation()">
                ${!isRunning ? `
                    <button class="btn-icon primary" onclick="runSingleTool('${tool.id}', false, false)" title="快捷运行">${ICONS.play}</button>
                ` : `
                    <button class="btn btn-sm btn-danger" style="height:26px; font-size:11.5px; padding:2px 8px;" onclick="stopSingleTool('${tool.id}')" title="终止任务">
                        ${ICONS.stop}
                        <span>终止</span>
                    </button>
                `}
                <button class="btn-icon danger" onclick="deleteTool('${tool.id}')" title="移除脚本工具">${ICONS.trash}</button>
            </div>
        </div>

        <!-- 二级脚本卡片主体：四大同级板块 -->
        <div class="collapsible-body" style="display:flex; flex-direction:column; gap:10px;">
            ${maafgoSpecialBox}

            <!-- 同级板块 1：启动参数 -->
            <div id="${paramsSubId}" class="collapsible-sub ${paramsCollapsed ? 'is-collapsed' : ''}">
                <div class="collapsible-sub-header" onclick="toggleCollapsible('${paramsSubId}')">
                    <div style="display:flex; align-items:center; gap:6px;">
                        ${ICONS.chevron}
                        ${ICONS.sliders}
                        <span>启动参数</span>
                    </div>
                    <div style="display:flex; align-items:center; gap:6px;" onclick="event.stopPropagation()">
                        <span class="tag tag-primary">已配置</span>
                    </div>
                </div>
                <div class="collapsible-sub-body" style="display:flex; flex-direction:column; gap:11px;">
                    <div>
                        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:4px; flex-wrap:wrap; gap:4px;">
                            <label style="font-size:12px; font-weight:700; color:var(--text-primary); margin-bottom:0;">启动参数 (CLI)</label>
                            <div style="display:flex; gap:4px;">
                                ${toolPresets.map(p => `
                                    <button type="button" class="btn btn-sm" style="font-size:10.5px; padding:1px 7px; height:22px; background:var(--bg-card); border:1px solid var(--border-subtle);" onclick="applyPresetToInput('tool_cli_args_${tool.id}', '${escapeHtml(p.args)}', '${escapeHtml(p.name)}'); syncCheckboxesFromInput('${tool.id}');">
                                        <span style="color:var(--accent-color); font-weight:700;">+</span> <span>${escapeHtml(p.name)}</span>
                                    </button>
                                `).join("")}
                            </div>
                        </div>
                        <input id="tool_cli_args_${tool.id}" class="input" style="height:30px; font-size:12.5px; font-family:monospace;" value="${escapeHtml(tool.cli_args || '')}" oninput="syncCheckboxesFromInput('${tool.id}')" placeholder="如 -o -c 或 --autostart -i &quot;默认设置&quot; --quit-after-run">
                    </div>

                    <!-- 参数对照表 -->
                    <div>
                        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:5px;">
                            <div style="font-size:11.5px; font-weight:600; color:var(--text-secondary);">参数对照表 (勾选自动同步)</div>
                            <button type="button" class="btn btn-sm" style="font-size:11px; padding:1px 6px; height:21px;" onclick="refreshCliOptionsForTool('${tool.id}')" title="刷新参数对照表">
                                <span>刷新参数</span>
                            </button>
                        </div>
                        <div id="tool_cli_checklist_${tool.id}" class="cli-options-checklist">
                            <div style="color:var(--text-secondary); font-size:11px; padding:6px;">正在载入参数对照表...</div>
                        </div>
                    </div>
                </div>
            </div>

            <!-- 同级板块 2：路径设置 -->
            <div id="${pathsSubId}" class="collapsible-sub ${pathsCollapsed ? 'is-collapsed' : ''}">
                <div class="collapsible-sub-header" onclick="toggleCollapsible('${pathsSubId}')">
                    <div style="display:flex; align-items:center; gap:6px;">
                        ${ICONS.chevron}
                        ${ICONS.folder}
                        <span>路径设置</span>
                    </div>
                    <div style="display:flex; align-items:center; gap:6px;">
                        <span class="tag">${tool.root_dir ? "已绑定" : "未绑定"}</span>
                    </div>
                </div>
                <div class="collapsible-sub-body" style="display:flex; flex-direction:column; gap:10px;">
                    <div>
                        <label style="font-size:11.5px; color:var(--text-secondary); margin-bottom:3px; display:block;">安装根目录 (Root)</label>
                        <div class="input-group">
                            <input id="tool_root_dir_${tool.id}" class="input" style="height:28px; font-size:12px;" value="${escapeHtml(tool.root_dir || '')}" placeholder="如 J:\\leidian\\MaaFgo 或 Z:\\zzzauto">
                            <button class="btn-icon" style="height:28px; width:28px;" onclick="pickFolderForField('tool_root_dir_${tool.id}')" title="浏览根目录">${ICONS.folder}</button>
                            <button class="btn btn-sm" style="height:28px; font-size:11.5px;" onclick="autoInspectCardRootDir('${tool.id}')" title="探测该目录下的程序与参数">智能探测</button>
                        </div>
                    </div>

                    <div style="display:grid; grid-template-columns: 1fr 1fr; gap:10px;">
                        <div>
                            <label style="font-size:11.5px; color:var(--text-secondary); margin-bottom:3px; display:block;">执行程序 (CLI)</label>
                            <div class="input-group">
                                <input id="tool_cli_path_${tool.id}" class="input" style="height:28px; font-size:12px;" value="${escapeHtml(tool.cli_exec_path || '')}" placeholder="如 MaaFgo.exe 或 OneDragon-Launcher.exe">
                                <button class="btn-icon" style="height:28px; width:28px;" onclick="pickFileForField('tool_cli_path_${tool.id}', '${escapeHtml(tool.root_dir || '')}')" title="浏览文件">${ICONS.folder}</button>
                            </div>
                        </div>
                        <div>
                            <label style="font-size:11.5px; color:var(--text-secondary); margin-bottom:3px; display:block;">前端客户端 (GUI)</label>
                            <div class="input-group">
                                <input id="tool_gui_path_${tool.id}" class="input" style="height:28px; font-size:12px;" value="${escapeHtml(tool.gui_exec_path || '')}" placeholder="如 MaaFgo.exe 或 OneDragon-Launcher.exe">
                                <button class="btn-icon" style="height:28px; width:28px;" onclick="pickFileForField('tool_gui_path_${tool.id}', '${escapeHtml(tool.root_dir || '')}')" title="浏览文件">${ICONS.folder}</button>
                            </div>
                        </div>
                    </div>

                    <div style="display:grid; grid-template-columns: 1fr 1fr; gap:10px;">
                        <div>
                            <label style="font-size:11.5px; color:var(--text-secondary); margin-bottom:3px; display:block;">关联模拟器目录</label>
                            <div class="input-group">
                                <input id="tool_emu_dir_${tool.id}" class="input" style="height:28px; font-size:12px;" value="${escapeHtml(tool.emulator_dir || '')}" placeholder="如 J:\\leidian\\LDPlayer14">
                                <button class="btn-icon" style="height:28px; width:28px;" onclick="pickFolderForField('tool_emu_dir_${tool.id}', '${escapeHtml(tool.emulator_dir || tool.root_dir || '')}')" title="浏览模拟器目录">${ICONS.folder}</button>
                            </div>
                        </div>
                        <div>
                            <label style="font-size:11.5px; color:var(--text-secondary); margin-bottom:3px; display:block;">日志文件相对路径</label>
                            <div class="input-group">
                                <input id="tool_ext_log_${tool.id}" class="input" style="height:28px; font-size:12px;" value="${escapeHtml(tool.external_log_path || '')}" placeholder="如 debug/mxu-tauri.log 或 .log/log.txt">
                                <button class="btn-icon" style="height:28px; width:28px;" onclick="pickFileForField('tool_ext_log_${tool.id}', '${escapeHtml(tool.root_dir || '')}')" title="浏览日志文件">${ICONS.folder}</button>
                            </div>
                        </div>
                    </div>
                </div>
            </div>

            <!-- 同级板块 3：基础属性 -->
            <div id="${metaSubId}" class="collapsible-sub ${metaCollapsed ? 'is-collapsed' : ''}">
                <div class="collapsible-sub-header" onclick="toggleCollapsible('${metaSubId}')">
                    <div style="display:flex; align-items:center; gap:6px;">
                        ${ICONS.chevron}
                        ${ICONS.settings}
                        <span>基础属性</span>
                    </div>
                    <div style="display:flex; align-items:center; gap:6px;">
                        <span class="tag">元数据</span>
                    </div>
                </div>
                <div class="collapsible-sub-body" style="display:grid; grid-template-columns: 1fr 1fr; gap:10px;">
                    <div>
                        <label style="font-size:11.5px; color:var(--text-secondary); margin-bottom:3px; display:block;">工具名称</label>
                        <input id="tool_name_${tool.id}" class="input" style="height:28px; font-size:12px;" value="${escapeHtml(tool.name || '')}">
                    </div>
                    <div>
                        <label style="font-size:11.5px; color:var(--text-secondary); margin-bottom:3px; display:block;">所属游戏</label>
                        <select id="tool_game_id_${tool.id}" class="input" style="height:28px; font-size:12px;">
                            ${(appState.config.games || []).map(g => `<option value="${g.id}" ${g.id === tool.game_id ? "selected" : ""}>${escapeHtml(g.name)}</option>`).join("")}
                        </select>
                    </div>
                    <div>
                        <label style="font-size:11.5px; color:var(--text-secondary); margin-bottom:3px; display:block;">适配器类型</label>
                        <select id="tool_type_${tool.id}" class="input" style="height:28px; font-size:12px;">
                            <option value="maafgo" ${tool.tool_type === 'maafgo' ? 'selected' : ''}>MaaFgo (FGO 专用适配)</option>
                            <option value="zzzauto" ${tool.tool_type === 'zzzauto' ? 'selected' : ''}>ZZZAuto (绝区零一条龙适配)</option>
                            <option value="maa_generic" ${tool.tool_type === 'maa_generic' ? 'selected' : ''}>通用 MaaFramework 二游项目</option>
                            <option value="custom" ${tool.tool_type === 'custom' ? 'selected' : ''}>自定义可执行程序 / Python 脚本</option>
                        </select>
                    </div>
                    <div>
                        <label style="font-size:11.5px; color:var(--text-secondary); margin-bottom:3px; display:block;">GitHub 仓库源</label>
                        <input id="tool_repo_${tool.id}" class="input" style="height:28px; font-size:12px;" value="${escapeHtml(up.github_repo || '')}" placeholder="如 xlxyvergil/MaaFgo">
                    </div>
                    <div style="grid-column: 1 / -1;">
                        <label style="font-size:11.5px; color:var(--text-secondary); margin-bottom:3px; display:block;">Web 服务地址 (可选)</label>
                        <input id="tool_web_url_${tool.id}" class="input" style="height:28px; font-size:12px;" value="${escapeHtml(tool.web_ui_url || '')}" placeholder="如 http://127.0.0.1:18765">
                    </div>
                </div>
            </div>

            <!-- 同级板块 4：版本更新 -->
            <div id="${updateSubId}" class="collapsible-sub ${updateCollapsed ? 'is-collapsed' : ''}">
                <div class="collapsible-sub-header" onclick="toggleCollapsible('${updateSubId}')">
                    <div style="display:flex; align-items:center; gap:6px;">
                        ${ICONS.chevron}
                        ${ICONS.download}
                        <span>版本更新</span>
                    </div>
                    <div style="display:flex; align-items:center; gap:6px;">
                        <span class="tag">本地: ${escapeHtml(up.current_version || "未知")}</span>
                        <span class="tag">最新: ${escapeHtml(up.latest_version || "未检测")}</span>
                    </div>
                </div>
                <div class="collapsible-sub-body" style="display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:10px;">
                    <div style="font-size:12px; color:var(--text-secondary); line-height:1.6;">
                        <div>本地版本：<b style="color:var(--text-primary);">${escapeHtml(up.current_version || "未知")}</b></div>
                        <div>云端版本：<b style="color:var(--c-active);">${escapeHtml(up.latest_version || "未检测")}</b></div>
                    </div>
                    <div style="display:flex; gap:6px;">
                        <button class="btn btn-sm" onclick="checkSingleToolUpdate('${tool.id}')">
                            ${ICONS.refresh}
                            <span>检测更新</span>
                        </button>
                        <button class="btn btn-sm btn-primary" onclick="executeSingleToolUpdate('${tool.id}')">
                            ${ICONS.download}
                            <span>在线更新</span>
                        </button>
                    </div>
                </div>
            </div>

            <!-- 底部统一操作栏 -->
            <div style="display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:8px; padding-top:6px; border-top:1px solid var(--border-subtle); margin-top:2px;">
                <div style="display:flex; flex-wrap:wrap; gap:6px;">
                    ${!isRunning ? `
                        <button class="btn btn-primary" onclick="runSingleTool('${tool.id}', false, false)" title="运行自动化">
                            ${ICONS.play}
                            <span>运行</span>
                        </button>
                        <button class="btn" onclick="launchToolGuiOnly('${tool.id}')" title="打开原生客户端">
                            ${ICONS.window}
                            <span>客户端</span>
                        </button>
                        <button class="btn-icon" onclick="runSingleTool('${tool.id}', false, true)" title="模拟演练">${ICONS.flask}</button>
                    ` : `
                        <button class="btn btn-danger" onclick="stopSingleTool('${tool.id}')" title="终止运行">
                            ${ICONS.stop}
                            <span>终止</span>
                        </button>
                    `}
                    <button class="btn" onclick="openAdapterSettings('${tool.id}')" title="配置内部任务">
                        ${ICONS.sliders}
                        <span>任务配置</span>
                    </button>
                </div>
                <div>
                    <button class="btn btn-primary" onclick="saveToolConfigFromCard('${tool.id}')" title="保存当前工具所有配置">
                        ${ICONS.save}
                        <span>保存配置</span>
                    </button>
                </div>
            </div>
        </div>
    </div>`;
}

function addToolToActiveGame() {
    if (currentActiveGameId && currentActiveGameId !== "uncategorized") {
        addToolToGame(currentActiveGameId);
    } else {
        openCreateGameModal();
    }
}

// 核心渲染：一体化浏览器标签页 + 游戏基础设置与进程策略舱 + 名下挂载脚本库
function renderToolsGrid() {
    const tabsContainer = document.getElementById("gameTabsContainer");
    const baseSettingsContainer = document.getElementById("gameActiveBaseSettingsContainer");
    const countTag = document.getElementById("currentMountedCountTag");
    const toolsContainer = document.getElementById("toolsGridContainer");
    if (!toolsContainer) return;

    const games = appState.config.games || [];
    const tools = appState.config.tools || [];

    const policyLabelMap = {
        standard: "标准全自动",
        pipeline: "流水线串联",
        keep_alive: "前台保活",
        night_idle: "夜间挂机"
    };

    if (games.length === 0 && tools.length === 0) {
        if (tabsContainer) tabsContainer.innerHTML = "";
        if (baseSettingsContainer) baseSettingsContainer.innerHTML = "";
        if (countTag) countTag.textContent = "0 个脚本";
        toolsContainer.innerHTML = `
        <div style="grid-column:1/-1; padding:40px 20px; text-align:center; background:var(--bg-card); border:1px dashed var(--border-subtle); border-radius:12px;">
            <div style="font-size:16px; font-weight:700; color:var(--text-primary); margin-bottom:8px;">暂无纳管的游戏与脚本</div>
            <div style="font-size:13px; color:var(--text-secondary); margin-bottom:16px;">请点击右上方的【新建游戏】创建您的第一款二游，并在游戏标签页下添加脚本程序。</div>
            <button class="btn btn-primary" onclick="openCreateGameModal()">${ICONS.play} <span>立即新建游戏</span></button>
        </div>`;
        return;
    }

    const uncatTools = tools.filter(t => !games.some(g => g.id === t.game_id));

    // 确保当前选中的游戏 ID 有效
    const hasActive = games.some(g => g.id === currentActiveGameId) || (currentActiveGameId === "uncategorized" && uncatTools.length > 0);
    if (!hasActive) {
        if (games.length > 0) {
            currentActiveGameId = games[0].id;
        } else if (uncatTools.length > 0) {
            currentActiveGameId = "uncategorized";
        } else {
            currentActiveGameId = "";
        }
        localStorage.setItem("gab_active_game_id", currentActiveGameId);
    }

    // 1. 渲染横向浏览器式游戏标签页 (Browser Tabs)
    if (tabsContainer) {
        let tabsHtml = games.map(game => {
            const count = tools.filter(t => t.game_id === game.id).length;
            const isActive = game.id === currentActiveGameId;
            return `
            <div class="game-tab-item ${isActive ? 'active' : ''}" onclick="selectGameTab('${game.id}')" title="${escapeHtml(game.name)}">
                ${getGameIconHtml(game, true)}
                <span class="game-tab-name">${escapeHtml(game.name)}</span>
                <span class="game-tab-badge">${count}</span>
            </div>`;
        }).join("");

        if (uncatTools.length > 0) {
            const isUncatActive = currentActiveGameId === "uncategorized";
            tabsHtml += `
            <div class="game-tab-item ${isUncatActive ? 'active' : ''}" onclick="selectGameTab('uncategorized')" title="未归类脚本">
                <div style="width:17px; height:17px; display:flex; align-items:center; justify-content:center; color:var(--text-secondary);">${ICONS.folder}</div>
                <span class="game-tab-name">未归类脚本</span>
                <span class="game-tab-badge">${uncatTools.length}</span>
            </div>`;
        }
        tabsContainer.innerHTML = tabsHtml;
    }

    // 2. 渲染当前游戏标签页的基础设置与进程管控策略 (去外框，直接排版)
    if (baseSettingsContainer) {
        if (currentActiveGameId === "uncategorized") {
            baseSettingsContainer.innerHTML = `
            <div class="game-env-header-row" style="padding-bottom:10px;">
                <div class="game-env-info-left">
                    <div class="game-env-avatar" style="display:flex; align-items:center; justify-content:center; color:var(--text-secondary);">${ICONS.folder}</div>
                    <div>
                        <div style="display:flex; align-items:center; gap:8px;">
                            <span class="game-env-title">未归类脚本</span>
                            <span class="tag">共 ${uncatTools.length} 个</span>
                        </div>
                    </div>
                </div>
                <div class="game-env-actions-right">
                    <button class="btn btn-primary btn-sm" onclick="openCreateGameModal()">
                        ${ICONS.play} <span>为这些脚本新建游戏</span>
                    </button>
                </div>
            </div>`;
        } else {
            const activeGame = games.find(g => g.id === currentActiveGameId);
            if (activeGame) {
                const count = tools.filter(t => t.game_id === activeGame.id).length;
                const platformBadge = activeGame.platform === "pc"
                    ? `<span class="tag">PC客户端</span>`
                    : `<span class="tag tag-primary">安卓模拟器</span>`;
                const emuPath = activeGame.platform === "emulator" && activeGame.emulator_dir
                    ? `<span style="font-size:11.5px; color:var(--text-secondary); margin-left:4px;">模拟器: <code>${escapeHtml(activeGame.emulator_dir)}</code></span>`
                    : "";

                baseSettingsContainer.innerHTML = `
                <div class="game-env-header-row">
                    <div class="game-env-info-left">
                        ${getGameIconHtml(activeGame, false)}
                        <div>
                            <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                                <span class="game-env-title">${escapeHtml(activeGame.name)}</span>
                                ${platformBadge}
                                ${emuPath}
                            </div>
                        </div>
                    </div>
                    <div class="game-env-actions-right">
                        <button class="btn btn-sm" onclick="openEditGameModal('${activeGame.id}')" title="编辑游戏属性与模拟器路径">
                            ${ICONS.settings}
                            <span>编辑游戏</span>
                        </button>
                        <button class="btn-icon danger" style="height:28px; width:28px;" onclick="deleteGame('${activeGame.id}')" title="删除游戏条目">
                            ${ICONS.trash}
                        </button>
                    </div>
                </div>

                <!-- 进程管控策略 (直接排版在标签页中，无多余外框) -->
                ${renderPolicySelectorHtml(activeGame)}`;
            } else {
                baseSettingsContainer.innerHTML = "";
            }
        }
    }

    // 3. 渲染当前游戏下属的各个脚本卡片
    const currentTools = currentActiveGameId === "uncategorized"
        ? uncatTools
        : tools.filter(t => t.game_id === currentActiveGameId);

    if (countTag) {
        countTag.textContent = `${currentTools.length}`;
    }

    if (currentTools.length === 0) {
        const activeGame = games.find(g => g.id === currentActiveGameId);
        const gName = activeGame ? activeGame.name : "当前游戏";
        toolsContainer.innerHTML = `
        <div style="grid-column:1/-1; padding:32px 20px; text-align:center; background:var(--bg-surface); border:1px dashed var(--border-subtle); border-radius:12px;">
            <div style="font-size:13.5px; font-weight:600; color:var(--text-secondary); margin-bottom:12px;">暂未添加脚本，点击下方按钮添加。</div>
            <button class="btn btn-primary" onclick="addToolToGame('${currentActiveGameId}')">+ 为【${escapeHtml(gName)}】添加脚本</button>
        </div>`;
    } else {
        toolsContainer.innerHTML = currentTools.map(t => renderSingleToolCardHtml(t)).join("");
    }

    // 4. 异步填充当前展示工具的 CLI checklist
    currentTools.forEach(tool => {
        initCliChecklistForTool(tool);
    });
}

// -------------------------------------------------------------------------
// 游戏条目模态框 CRUD 交互
// -------------------------------------------------------------------------

function openCreateGameModal() {
    document.getElementById("gameModalTitle").textContent = "新建游戏条目";
    document.getElementById("modalGameId").value = "";
    document.getElementById("modalGameName").value = "";
    document.getElementById("modalGamePlatform").value = "emulator";
    document.getElementById("modalGameIcon").value = "generic";
    document.getElementById("modalGameEmuDir").value = "";
    document.getElementById("modalGameProcesses").value = "";
        onGamePlatformChange();
    openModal("gameModal");
}

function openEditGameModal(gameId) {
    const game = (appState.config.games || []).find(g => g.id === gameId);
    if (!game) return;
    document.getElementById("gameModalTitle").textContent = "编辑游戏条目";
    document.getElementById("modalGameId").value = game.id;
    document.getElementById("modalGameName").value = game.name || "";
    document.getElementById("modalGamePlatform").value = game.platform || "emulator";
    document.getElementById("modalGameIcon").value = game.icon_key || "generic";
    document.getElementById("modalGameEmuDir").value = game.emulator_dir || "";
    document.getElementById("modalGameProcesses").value = (game.game_process_names || []).join(", ");
        onGamePlatformChange();
    openModal("gameModal");
}

function onGamePlatformChange() {
    const platform = document.getElementById("modalGamePlatform")?.value;
    const emuRow = document.getElementById("modalGameEmuRow");
    if (emuRow) {
        emuRow.style.display = platform === "emulator" ? "block" : "none";
    }
}

async function confirmSaveGameModal() {
    const id = document.getElementById("modalGameId").value.trim();
    const name = document.getElementById("modalGameName").value.trim();
    if (!name) {
        showToast("游戏名称不能为空", "#ef4444");
        return;
    }
    const platform = document.getElementById("modalGamePlatform").value;
    const icon_key = document.getElementById("modalGameIcon").value;
    const emulator_dir = document.getElementById("modalGameEmuDir").value.trim();
    const procRaw = document.getElementById("modalGameProcesses").value.trim();
    const game_process_names = procRaw ? procRaw.split(/[,，\s]+/).filter(Boolean) : [];
    const existingGame = id ? (appState.config.games || []).find(g => g.id === id) : null;
    const process_policy = existingGame ? existingGame.process_policy : "standard";
    const policy_custom_config = existingGame ? (existingGame.policy_custom_config || {}) : {};

    const payload = {
        id: id || undefined,
        name: name,
        platform: platform,
        icon_key: icon_key,
        emulator_dir: emulator_dir,
        game_process_names: game_process_names,
        process_policy: process_policy,
        policy_custom_config: policy_custom_config
    };

    try {
        const res = await apiCall("/api/games", "POST", payload);
        if (res.success) {
            showToast("游戏条目保存成功", "#10b981");
            closeModal("gameModal");
            await refreshState();
        } else {
            showToast(res.error || "保存游戏条目失败", "#ef4444");
        }
    } catch (e) {
        showToast("保存失败: " + e.message, "#ef4444");
    }
}

async function deleteGame(gameId) {
    const game = (appState.config.games || []).find(g => g.id === gameId);
    if (!game) return;
    const childTools = (appState.config.tools || []).filter(t => t.game_id === gameId);
    let msg = `确定要删除游戏【${game.name}】吗？`;
    if (childTools.length > 0) {
        msg += ` 此游戏下还关联了 ${childTools.length} 个脚本工具，删除后这些脚本将移至未归类分组。`;
    }

    showConfirmModal(
        "删除游戏条目",
        msg,
        async () => {
            try {
                const res = await apiCall(`/api/games/${gameId}`, "DELETE");
                if (res.success) {
                    showToast("已删除游戏条目", "#10b981");
                    await refreshState();
                } else {
                    showToast(res.error || "删除失败", "#ef4444");
                }
            } catch (e) {
                showToast("删除操作失败: " + e.message, "#ef4444");
            }
        },
        "确认删除",
        "#ef4444"
    );
}

async function addToolToGame(gameId) {
    const game = (appState.config.games || []).find(g => g.id === gameId);
    const gameName = game ? game.name : "";
    const newToolId = "tool_" + Math.random().toString(36).substring(2, 8);
    const newTool = {
        id: newToolId,
        name: `${gameName ? gameName.split(/[\s(]/)[0] : '游戏'}新脚本`,
        game_id: gameId,
        game_name: gameName,
        tool_type: "custom",
        root_dir: "",
        cli_exec_path: "",
        cli_args: "",
        auto_start_emulator: game ? (game.process_policy === "standard" || game.process_policy === "pipeline") : true,
        close_emulator_after: game ? (game.process_policy === "standard") : false,
        emulator_dir: game ? (game.emulator_dir || "") : "",
        process_policy: game ? (game.process_policy || "standard") : "standard"
    };

    try {
        const res = await apiCall("/api/tools", "POST", newTool);
        if (res.success) {
            showToast(`已在【${gameName || '该游戏'}】下添加新脚本`, "#10b981");
            await refreshState();
            setCollapsibleState(`tool_card_${newToolId}`, false);
            setCollapsibleState(`sub_tool_paths_${newToolId}`, false);
            document.getElementById(`tool_card_${newToolId}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
        } else {
            showToast(res.error || "添加脚本失败", "#ef4444");
        }
    } catch (e) {
        showToast("添加失败: " + e.message, "#ef4444");
    }
}

// -------------------------------------------------------------------------
// 模块 0：游戏与进程运行状态 (实时监控与残留清理)
// -------------------------------------------------------------------------

let lastProcessList = null;

async function refreshProcessStatus() {
    const container = document.getElementById("processListContainer");
    const summaryTag = document.getElementById("procSummaryTag");
    const badgeProcCount = document.getElementById("badgeProcCount");

    try {
        const res = await apiCall("/api/system/game-processes");
        lastProcessList = res;

        const data = res.data || res;
        const summary = data.summary || {};
        const activeCount = summary.total_running !== undefined ? summary.total_running : (res.active_count || 0);
        const totalMem = summary.total_memory_mb !== undefined ? summary.total_memory_mb : (res.total_memory_mb || 0);

        if (summaryTag) {
            summaryTag.textContent = `${activeCount} 运行 · ${totalMem} MB`;
            summaryTag.className = activeCount > 0 ? "tag tag-active" : "tag";
        }
        if (badgeProcCount) {
            badgeProcCount.textContent = activeCount;
            badgeProcCount.className = activeCount > 0 ? "nav-badge active-state" : "nav-badge";
        }

        if (!container) return;

        if (activeCount === 0) {
            container.innerHTML = `
            <div class="proc-empty-box">
                <div style="font-size:12.5px; font-weight:600; color:var(--text-secondary); margin-bottom:4px;">未检测到活跃的游戏或模拟器进程</div>
                <div style="font-size:11px; color:var(--text-secondary);">当模拟器（雷电/MuMu）、游戏客户端或脚本启动时，此处将实时展示 PID、内存及状态。</div>
            </div>`;
            return;
        }

        let html = "";

        const renderGroup = (title, list, typeClass, dotColor) => {
            if (!list || list.length === 0) return "";
            return `
            <div style="margin-bottom:10px;">
                <div style="font-size:11px; font-weight:700; color:var(--text-secondary); margin-bottom:5px; text-transform:uppercase; letter-spacing:0.5px;">
                    ${title} (${list.length})
                </div>
                <div style="display:flex; flex-direction:column; gap:5px;">
                    ${list.map(p => `
                    <div class="proc-row">
                        <div class="proc-info-left">
                            <span class="proc-dot" style="background:${dotColor || 'var(--c-active)'}; box-shadow:0 0 6px ${dotColor || 'var(--c-active)'};"></span>
                            <div>
                                <div class="proc-name">${escapeHtml(p.display_name || p.name)}</div>
                                <div class="proc-meta">PID: ${p.pid} · 运行时长 ${escapeHtml(p.uptime_str || p.running_duration || '0m')}</div>
                            </div>
                        </div>
                        <div class="proc-info-right">
                            <span class="proc-mem-badge">${p.memory_mb || 0} MB</span>
                            <button class="btn btn-sm btn-danger proc-kill-btn" onclick="killProcess(${p.pid}, '${escapeHtml(p.name)}')" title="强制终止此进程">终止</button>
                        </div>
                    </div>`).join("")}
                </div>
            </div>`;
        };

        html += renderGroup("模拟器核心进程", data.emulators, "emu", "var(--c-primary)");
        html += renderGroup("游戏客户端进程", data.games, "game", "#10b981");
        html += renderGroup("自动化脚本与引擎", data.tools || data.scripts, "script", "#f59e0b");
        if (data.others && data.others.length > 0) {
            html += renderGroup("相关联进程", data.others, "other", "var(--text-secondary)");
        }

        container.innerHTML = html;
    } catch (e) {
        if (container) {
            container.innerHTML = `<div style="font-size:11.5px; color:var(--c-danger); padding:8px;">获取进程状态失败: ${escapeHtml(e.message)}</div>`;
        }
    }
}

async function killProcess(pid, name) {
    showConfirmModal(
        "强制终止进程",
        `确定要强制结束进程 [${name}] (PID: ${pid}) 吗？若为游戏或模拟器，可能会导致当前运行中的任务中断。`,
        async () => {
            try {
                const res = await apiCall("/api/system/kill-process", "POST", { pid: pid, name: name });
                if (res.success) {
                    showToast(`已成功终止进程 [${name}] (PID: ${pid})`, "#10b981");
                    refreshProcessStatus();
                } else {
                    showToast(res.error || "终止进程失败", "#ef4444");
                }
            } catch (e) {
                showToast("终止操作失败: " + e.message, "#ef4444");
            }
        },
        "强制终止",
        "#ef4444"
    );
}

function killAllGamesDialog() {
    showConfirmModal(
        "清理全部游戏与模拟器进程",
        "确定要强制终止所有检测到的模拟器（雷电/MuMu等）、游戏客户端及脚本残留进程吗？此操作将立即释放系统内存，通常用于紧急清理卡死残留。",
        async () => {
            try {
                const res = await apiCall("/api/system/kill-all-games", "POST");
                if (res.success) {
                    showToast(res.message || "已清理残留进程", "#10b981");
                    refreshProcessStatus();
                    refreshState();
                } else {
                    showToast(res.error || "清理失败", "#ef4444");
                }
            } catch (e) {
                showToast("清理操作失败: " + e.message, "#ef4444");
            }
        },
        "一键清理",
        "#ef4444"
    );
}


async function launchToolGuiOnly(toolId) {
    try {
        const res = await apiCall(`/api/tools/${toolId}/launch-gui`, "POST");
        if (res.success) {
            showToast(res.message, "#10b981");
        } else {
            showToast(res.error || "启动客户端失败", "#ef4444");
        }
    } catch (e) {
        showToast("启动客户端异常: " + e.message, "#ef4444");
    }
}

async function launchFgoOnly(toolId) {
    const serverSel = document.getElementById(`fgoServerSelect_${toolId}`);
    const server = serverSel ? serverSel.value : "B服";
    const tool = (appState.config.tools || []).find(t => t.id === toolId);
    showToast(`正在启动雷电模拟器并拉起 FGO (${server})...`, "#3b82f6");
    focusRightSection("terminal");
    try {
        const res = await apiCall("/api/maafgo/launch-fgo", "POST", {
            emulator_dir: (tool && tool.emulator_dir) || "J:\\leidian\\LDPlayer14",
            index: (tool && tool.emulator_index) || 0,
            server_name: server
        });
        if (res.success) {
            showToast(res.message, "#10b981");
        } else {
            showToast(res.error || "启动 FGO 失败", "#ef4444");
        }
    } catch (e) {
        showToast("启动 FGO 异常: " + e.message, "#ef4444");
    }
}

async function oneClickStartMaaFgo(toolId) {
    const serverSel = document.getElementById(`fgoServerSelect_${toolId}`);
    const presetSel = document.getElementById(`fgoPresetSelect_${toolId}`);
    const server = serverSel ? serverSel.value : "B服";
    const preset = presetSel ? presetSel.value : "default";

    showToast(`正在执行一键全自动：启动模拟器与 FGO (${server}) + 载入预设 [${preset}] + 启动 MaaFgo...`, "#10b981");
    focusRightSection("terminal");
    try {
        const res = await apiCall("/api/maafgo/one-click-start", "POST", {
            preset_name: preset,
            server_name: server,
            launch_fgo_first: true,
            quit_after_run: false
        });
        if (res.success) {
            showToast(res.message, "#10b981");
            refreshState();
        } else {
            showToast(res.error || "一键启动失败", "#ef4444");
        }
    } catch (e) {
        showToast("一键启动异常: " + e.message, "#ef4444");
    }
}

async function triggerMaaFgoStartInterface(toolId) {
    showToast("正在调用 MaaFgo 开始任务接口 (12701 API + F10 信号)...", "#3b82f6");
    try {
        const res = await apiCall("/api/maafgo/trigger-start-only", "POST");
        if (res.success) {
            showToast(res.message, "#10b981");
        } else {
            showToast(res.message || "未检测到 MaaFgo 窗口，请先点击【一键全自动】或【打开原生 GUI】", "#ef4444");
        }
    } catch (e) {
        showToast("调用开始任务接口失败: " + e.message, "#ef4444");
    }
}

async function stopMaaFgoTasksInterface(toolId) {
    try {
        const res = await apiCall("/api/maafgo/stop-tasks", "POST");
        showToast(res.message || "已发送停止指令", "#ef4444");
    } catch (e) {
        showToast("停止任务失败: " + e.message, "#ef4444");
    }
}

async function runSingleTool(toolId, useGui = false, dryRun = false) {
    try {
        if (appState.config.settings?.auto_clear_logs_on_run) {
            await clearTerminalLogs();
        }
        const res = await apiCall(`/api/tools/${toolId}/run`, "POST", {
            override_args: "",
            use_gui: useGui,
            dry_run: dryRun
        });
        if (res.success) {
            showToast(res.message, "#10b981");
            focusRightSection("terminal");
            refreshState();
        } else {
            showToast(res.error || "启动失败", "#ef4444");
        }
    } catch (e) {
        showToast(e.message, "#ef4444");
    }
}

async function stopSingleTool(toolId) {
    try {
        const res = await apiCall(`/api/tools/${toolId}/stop`, "POST");
        showToast(res.message || "已停止", "#ef4444");
        refreshState();
    } catch (e) {
        showToast(e.message, "#ef4444");
    }
}

async function deleteTool(toolId) {
    const confirmDel = appState.config.settings?.confirm_before_delete !== false;
    const tool = (appState.config.tools || []).find(t => t.id === toolId);
    const toolName = tool ? tool.name : "该工具";
    if (confirmDel) {
        const ok = await showConfirmDialog({
            title: "移除工具",
            message: `确定要从控制台移除 [${toolName}] 吗？(不影响硬盘文件)`,
            confirmText: "确认移除",
            isDanger: true
        });
        if (!ok) return;
    }
    try {
        await apiCall(`/api/tools/${toolId}`, "DELETE");
        showToast(`已移除 [${toolName}]`, "#10b981");
        refreshState();
    } catch (e) {
        showToast(e.message, "#ef4444");
    }
}

// -------------------------------------------------------------------------
// 脚本库管理：导入、就地新建、整卡配置保存与路径探测
// -------------------------------------------------------------------------
async function quickImportByDialog() {
    try {
        showToast("请在弹出的窗口中选择工具根目录...", "#3b82f6");
        const pick = await apiCall("/api/dialog/pick", "POST", { mode: "folder", initial_dir: "" });
        if (!pick.success || !pick.path) return;

        const info = await apiCall("/api/tools/inspect", "POST", { path: pick.path });
        if (!info.valid) {
            showToast(info.error || "目录无效，未能识别自动化工具", "#ef4444");
            return;
        }

        const newId = "tool_" + Math.random().toString(36).substring(2, 8);
        const newTool = {
            id: newId,
            root_dir: info.root_dir || pick.path,
            name: info.name || "新脚本工具",
            game_name: info.game_name || "未知游戏",
            tool_type: info.tool_type || "custom",
            cli_exec_path: info.cli_exec_path || "",
            cli_args: info.cli_args || "",
            gui_exec_path: info.gui_exec_path || "",
            external_log_path: info.external_log_path || "",
            web_ui_url: info.web_ui_url || "",
            emulator_dir: info.emulator_dir || appState.config.settings?.default_emulator_dir || "",
            auto_start_emulator: true,
            close_emulator_after: true,
            update: {
                method: info.update_method || "github_release",
                github_repo: info.github_repo || "",
                current_version: info.current_version || "未知",
                latest_version: "未知",
                auto_check: true,
                auto_apply: false
            },
            watchdog: {
                enabled: true,
                max_duration_minutes: 45,
                log_idle_minutes: 10,
                min_runtime_seconds: 5,
                on_stuck_policy: "terminate_and_next",
                max_retries: 1,
                kill_game_on_stuck: true,
                game_process_names: []
            }
        };

        await apiCall("/api/tools", "POST", newTool);
        collapseMemory[`tool_card_${newId}`] = false; // 默认展开
        showToast(`已纳管工具: ${newTool.name}`, "#10b981");
        await refreshState();
    } catch (e) {
        showToast("目录导入异常: " + e.message, "#ef4444");
    }
}

async function addNewToolCard() {
    const newId = "tool_" + Math.random().toString(36).substring(2, 8);
    const newTool = {
        id: newId,
        name: "新建自定义工具",
        game_name: "",
        tool_type: "custom",
        root_dir: "",
        cli_exec_path: "",
        cli_args: "",
        gui_exec_path: "",
        emulator_dir: appState.config.settings?.default_emulator_dir || "",
        auto_start_emulator: true,
        close_emulator_after: true,
        external_log_path: "",
        web_ui_url: "",
        update: {
            method: "github_release",
            github_repo: "",
            current_version: "未知",
            latest_version: "未知",
            auto_check: true,
            auto_apply: false
        },
        watchdog: {
            enabled: true,
            max_duration_minutes: 45,
            log_idle_minutes: 10,
            min_runtime_seconds: 5,
            on_stuck_policy: "terminate_and_next",
            max_retries: 1,
            kill_game_on_stuck: true,
            game_process_names: []
        }
    };

    try {
        await apiCall("/api/tools", "POST", newTool);
        collapseMemory[`tool_card_${newId}`] = false; // 展开卡片
        showToast("已创建工具卡片，请配置路径与参数", "#10b981");
        await refreshState();
    } catch (e) {
        showToast("新增失败: " + e.message, "#ef4444");
    }
}

async function autoInspectCardRootDir(toolId) {
    const rootDir = document.getElementById(`tool_root_dir_${toolId}`)?.value.trim();
    if (!rootDir) {
        showToast("请先填写或浏览选择工具根目录", "#ef4444");
        return;
    }
    showToast("正在探测目录结构与可执行程序...", "#3b82f6");
    try {
        const info = await apiCall("/api/tools/inspect", "POST", { path: rootDir });
        if (!info.valid) {
            showToast(info.error || "未能识别有效工具结构", "#ef4444");
            return;
        }

        if (info.name && document.getElementById(`tool_name_${toolId}`)) {
            document.getElementById(`tool_name_${toolId}`).value = info.name;
        }
        if (info.game_name && document.getElementById(`tool_game_name_${toolId}`)) {
            document.getElementById(`tool_game_name_${toolId}`).value = info.game_name;
        }
        if (info.tool_type && document.getElementById(`tool_type_${toolId}`)) {
            document.getElementById(`tool_type_${toolId}`).value = info.tool_type;
        }
        if (info.cli_exec_path && document.getElementById(`tool_cli_path_${toolId}`)) {
            document.getElementById(`tool_cli_path_${toolId}`).value = info.cli_exec_path;
        }
        if (info.cli_args && document.getElementById(`tool_cli_args_${toolId}`)) {
            document.getElementById(`tool_cli_args_${toolId}`).value = info.cli_args;
        }
        if (info.gui_exec_path && document.getElementById(`tool_gui_path_${toolId}`)) {
            document.getElementById(`tool_gui_path_${toolId}`).value = info.gui_exec_path;
        }
        if (info.external_log_path && document.getElementById(`tool_ext_log_${toolId}`)) {
            document.getElementById(`tool_ext_log_${toolId}`).value = info.external_log_path;
        }
        if (info.web_ui_url && document.getElementById(`tool_web_url_${toolId}`)) {
            document.getElementById(`tool_web_url_${toolId}`).value = info.web_ui_url;
        }
        if (info.github_repo && document.getElementById(`tool_repo_${toolId}`)) {
            document.getElementById(`tool_repo_${toolId}`).value = info.github_repo;
        }
        if (info.emulator_dir && document.getElementById(`tool_emu_dir_${toolId}`)) {
            document.getElementById(`tool_emu_dir_${toolId}`).value = info.emulator_dir;
        }

        await refreshCliOptionsForTool(toolId);
        showToast("探测完成已回填，核对后请保存配置", "#10b981");
    } catch (e) {
        showToast("探测异常: " + e.message, "#ef4444");
    }
}

async function saveToolConfigFromCard(toolId) {
    const existing = (appState.config.tools || []).find(t => t.id === toolId);
    if (!existing) {
        showToast("未找到该工具配置项", "#ef4444");
        return;
    }

    const payload = JSON.parse(JSON.stringify(existing));

    // 1. 运行参数与启动配置 (起停生命周期已交由所属游戏标签页统一管控)
    const cliArgsEl = document.getElementById(`tool_cli_args_${toolId}`);
    if (cliArgsEl) payload.cli_args = cliArgsEl.value.trim();

    // 2. 程序与文件路径绑定
    const rootDirEl = document.getElementById(`tool_root_dir_${toolId}`);
    if (rootDirEl) payload.root_dir = rootDirEl.value.trim();

    const cliPathEl = document.getElementById(`tool_cli_path_${toolId}`);
    if (cliPathEl) payload.cli_exec_path = cliPathEl.value.trim();

    const guiPathEl = document.getElementById(`tool_gui_path_${toolId}`);
    if (guiPathEl) payload.gui_exec_path = guiPathEl.value.trim();

    const emuDirEl = document.getElementById(`tool_emu_dir_${toolId}`);
    if (emuDirEl) payload.emulator_dir = emuDirEl.value.trim();

    const extLogEl = document.getElementById(`tool_ext_log_${toolId}`);
    if (extLogEl) payload.external_log_path = extLogEl.value.trim();

    // 3. 高级属性与项目元数据
    const nameEl = document.getElementById(`tool_name_${toolId}`);
    if (nameEl) payload.name = nameEl.value.trim() || payload.name;

    const gameNameEl = document.getElementById(`tool_game_name_${toolId}`);
    if (gameNameEl) payload.game_name = gameNameEl.value.trim();

    const typeEl = document.getElementById(`tool_type_${toolId}`);
    if (typeEl) payload.tool_type = typeEl.value;

    const repoEl = document.getElementById(`tool_repo_${toolId}`);
    if (repoEl) {
        if (!payload.update) payload.update = {};
        payload.update.github_repo = repoEl.value.trim();
    }

    const webUrlEl = document.getElementById(`tool_web_url_${toolId}`);
    if (webUrlEl) payload.web_ui_url = webUrlEl.value.trim();

    try {
        await apiCall("/api/tools", "POST", payload);
        showToast(`已保存 [${payload.name}] 配置`, "#10b981");
        await refreshState();
    } catch (e) {
        showToast("保存失败: " + e.message, "#ef4444");
    }
}

// -------------------------------------------------------------------------
// CLI 启动参数智能探测与双向勾选列表联动
// -------------------------------------------------------------------------
function escapeRegex(str) {
    return (str || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isFlagPresentInArgs(argsStr, flagsInput) {
    if (!argsStr || !flagsInput) return false;
    const flags = (typeof flagsInput === "string")
        ? flagsInput.split(",").map(f => f.trim()).filter(Boolean)
        : [flagsInput];
    return flags.some(f => {
        const pattern = new RegExp("(?:^|\\s)" + escapeRegex(f) + "(?=\\s|$)", "i");
        return pattern.test(argsStr);
    });
}

function toggleArgFlag(toolId, flagsStr, defaultFlag, isChecked) {
    const input = document.getElementById(`tool_cli_args_${toolId}`);
    if (!input) return;
    let cur = input.value.trim();
    const flags = (flagsStr || "").split(",").map(f => f.trim()).filter(Boolean);

    if (isChecked) {
        if (!isFlagPresentInArgs(cur, flagsStr)) {
            const flagToAdd = defaultFlag || flags[0] || "";
            if (flagToAdd) {
                input.value = cur ? `${cur} ${flagToAdd}` : flagToAdd;
            }
        }
    } else {
        flags.forEach(f => {
            const pattern = new RegExp("(?:^|\\s)" + escapeRegex(f) + "(?=\\s|$)", "gi");
            cur = cur.replace(pattern, " ").trim().replace(/\s{2,}/g, " ");
        });
        input.value = cur;
    }
}

function syncCheckboxesFromInput(toolId) {
    const input = document.getElementById(`tool_cli_args_${toolId}`);
    if (!input) return;
    const val = input.value;
    const container = document.getElementById(`tool_cli_checklist_${toolId}`);
    if (!container) return;
    const checkboxes = container.querySelectorAll("input[type='checkbox'][data-flags]");
    checkboxes.forEach(cb => {
        const flagsStr = cb.getAttribute("data-flags");
        cb.checked = isFlagPresentInArgs(val, flagsStr);
    });
}

async function initCliChecklistForTool(tool) {
    const container = document.getElementById(`tool_cli_checklist_${tool.id}`);
    if (!container) return;
    try {
        const res = await apiCall("/api/tools/inspect-cli", "POST", {
            exec_path: tool.cli_exec_path || "",
            tool_type: tool.tool_type || "",
            root_dir: tool.root_dir || ""
        });
        const options = res.options || [];
        if (options.length === 0) {
            if (res.raw_help) {
                container.innerHTML = `<pre style="font-size:11px; color:var(--text-secondary); margin:0; white-space:pre-wrap; max-height:120px;">${escapeHtml(res.raw_help)}</pre>`;
            } else {
                container.innerHTML = `<div style="color:var(--text-secondary); font-size:11.5px; padding:4px 0;">该程序未返回命令行开关或无需额外参数。</div>`;
            }
            return;
        }

        const currentArgs = (document.getElementById(`tool_cli_args_${tool.id}`)?.value || tool.cli_args || "");
        container.innerHTML = options.map(opt => {
            const aliasList = [opt.flag, opt.short, opt.long].filter(Boolean);
            const flagsStr = aliasList.join(",");
            const defaultFlag = opt.long || opt.flag || opt.short || "";
            const isChecked = isFlagPresentInArgs(currentArgs, flagsStr);
            const recTag = opt.recommended ? `<span class="tag tag-active" style="padding:1px 4px; font-size:10px; margin-left:4px;">推荐</span>` : "";
            return `
            <label class="cli-option-check-item">
                <input type="checkbox" data-flags="${escapeHtml(flagsStr)}" data-default="${escapeHtml(defaultFlag)}" ${isChecked ? 'checked' : ''} onchange="toggleArgFlag('${tool.id}', '${escapeHtml(flagsStr)}', '${escapeHtml(defaultFlag)}', this.checked)">
                <span class="cli-option-code">${escapeHtml(opt.display || defaultFlag)}${recTag}</span>
                <span class="cli-option-desc">${escapeHtml(opt.desc || "")}</span>
            </label>`;
        }).join("");
    } catch (e) {
        container.innerHTML = `<div style="color:var(--text-secondary); font-size:11.5px; padding:4px 0;">获取参数对照表异常: ${escapeHtml(e.message)}</div>`;
    }
}

async function refreshCliOptionsForTool(toolId) {
    const tool = (appState.config.tools || []).find(t => t.id === toolId);
    const cliPath = document.getElementById(`tool_cli_path_${toolId}`)?.value || (tool && tool.cli_exec_path) || "";
    const toolType = document.getElementById(`tool_type_${toolId}`)?.value || (tool && tool.tool_type) || "";
    const rootDir = document.getElementById(`tool_root_dir_${toolId}`)?.value || (tool && tool.root_dir) || "";
    const container = document.getElementById(`tool_cli_checklist_${toolId}`);
    if (container) {
        container.innerHTML = `<div style="color:var(--text-secondary); font-size:11px; padding:6px;">正在重新探测可用参数...</div>`;
    }
    await initCliChecklistForTool({ id: toolId, cli_exec_path: cliPath, tool_type: toolType, root_dir: rootDir, cli_args: document.getElementById(`tool_cli_args_${toolId}`)?.value || "" });
    showToast("参数对照表已刷新", "#10b981");
}

function applyPresetToInput(inputId, argsVal, presetName) {
    const input = document.getElementById(inputId);
    if (!input) return;
    input.value = argsVal;
    showToast(`已应用参数预设: ${presetName}`, "#10b981");
}

async function pickFolderForField(fieldId, fallbackInitDir = "") {
    const curVal = document.getElementById(fieldId)?.value;
    const initDir = curVal || fallbackInitDir || "";
    const pick = await apiCall("/api/dialog/pick", "POST", { mode: "folder", initial_dir: initDir });
    if (pick.success && pick.path) {
        const el = document.getElementById(fieldId);
        if (el) el.value = pick.path;
    }
}

async function pickFileForField(fieldId, fallbackInitDir = "") {
    const curVal = document.getElementById(fieldId)?.value;
    let initDir = curVal ? curVal.substring(0, curVal.lastIndexOf("\\")) : fallbackInitDir;
    const pick = await apiCall("/api/dialog/pick", "POST", { mode: "file", initial_dir: initDir || "" });
    if (pick.success && pick.path) {
        const el = document.getElementById(fieldId);
        if (el) el.value = pick.path;
    }
}

function closeModal(id) {
    document.getElementById(id).classList.remove("open");
}

// -------------------------------------------------------------------------
// 内部任务序列与参数直调面板 (MaaFgo default.json & mxu-MaaFgo.json / ZZZAuto one_dragon_app.yml)
// -------------------------------------------------------------------------
async function openAdapterSettings(toolId) {
    currentAdapterToolId = toolId;
    const tool = (appState.config.tools || []).find(t => t.id === toolId);
    const modal = document.getElementById("adapterModal");
    const body = document.getElementById("adapterModalBody");
    document.getElementById("adapterModalTitle").textContent = `[${tool ? tool.name : toolId}] 任务配置`;
    body.innerHTML = `<div style="padding:20px; color:var(--text-secondary);">正在读取配置...</div>`;
    modal.classList.add("open");

    try {
        const res = await apiCall(`/api/tools/${toolId}/adapter-settings`);
        if (res.adapter === "maa") {
            renderMaaAdapterModal(tool, res.data);
        } else if (res.adapter === "zzzauto") {
            renderZzzAdapterModal(tool, res.data);
        } else {
            body.innerHTML = `<div style="padding:16px; color:var(--text-secondary);">当前工具为通用脚本，请在启动参数中直接调整命令行参数。</div>`;
        }
    } catch (e) {
        body.innerHTML = `<div style="padding:16px; color:var(--c-danger);">读取配置失败: ${escapeHtml(e.message)}</div>`;
    }
}

let currentMaaWorkingTasks = [];
let currentZzzWorkingSteps = [];

function renderMaaAdapterModal(tool, data) {
    const body = document.getElementById("adapterModalBody");
    if (!data.supported) {
        body.innerHTML = `
        <div class="card" style="background:var(--bg-surface);">
            <div style="color:var(--c-danger); font-weight:600; margin-bottom:8px;">未检测到 interface.json (${escapeHtml(data.reason)})</div>
            <div style="font-size:13px; color:var(--text-secondary); line-height:1.6;">
                请先在路径设置中绑定 <b>MaaFgo</b> 根目录。
            </div>
        </div>`;
        return;
    }

    currentMaaEditorData = data;
    const instances = data.mxu_instances || [];
    const activeInst = instances.find(i => i.id === data.active_instance_id) || instances[0] || { id: "default", name: "默认设置", tasks: [] };
    currentMaaWorkingTasks = JSON.parse(JSON.stringify(activeInst.tasks || []));

    const presets = data.presets || [];
    const allTasks = data.available_tasks || [];

    body.innerHTML = `
    <div style="font-size:12px; color:var(--text-secondary); margin-bottom:12px; line-height:1.6;">
        已连接 <b>${escapeHtml(data.project_name)} (${escapeHtml(data.version)})</b> ·
        实例：<code>${escapeHtml(activeInst.name)}</code>
    </div>

    <div class="card" style="background:var(--bg-surface); padding:12px 14px; margin-bottom:12px;">
        <div style="font-weight:700; font-size:13px; margin-bottom:8px;">预设方案 (点击载入)</div>
        <div style="display:flex; flex-wrap:wrap; gap:8px;">
            ${presets.map((p, pIdx) => `
                <button class="btn btn-sm" onclick="applyMaaPresetToWorking(${pIdx})" title="${escapeHtml(p.description || '')}">
                    应用: ${escapeHtml(p.label || p.name)} (${(p.task || []).length}项)
                </button>
            `).join("")}
        </div>
    </div>

    <div style="display:grid; grid-template-columns: 0.9fr 1.1fr; gap:14px; margin-bottom:12px;">
        <div class="card" style="background:var(--bg-surface); margin-bottom:0; padding:12px;">
            <div style="font-weight:700; margin-bottom:8px; font-size:13px;">可选任务 (${allTasks.length})</div>
            <div style="max-height:250px; overflow-y:auto; display:flex; flex-direction:column; gap:6px; padding-right:4px;">
                ${allTasks.map(t => `
                    <div style="display:flex; justify-content:space-between; align-items:center; padding:6px 10px; background:var(--bg-card); border:1px solid var(--border-subtle); border-radius:6px;">
                        <div>
                            <div style="font-weight:600; font-size:12.5px;">${escapeHtml(t.label || t.name)}</div>
                            <div style="font-size:11px; color:var(--text-secondary);">${escapeHtml(t.name)}</div>
                        </div>
                        <button class="btn-icon primary" onclick="appendTaskToMaaWorking('${escapeHtml(t.name)}')" title="添加到右侧">${ICONS.plus}</button>
                    </div>
                `).join("")}
            </div>
        </div>

        <div class="card" style="background:var(--bg-surface); margin-bottom:0; padding:12px;">
            <div style="font-weight:700; margin-bottom:8px; font-size:13px;">执行任务序列 (${escapeHtml(activeInst.name)})</div>
            <div id="maaWorkingTasksContainer" style="max-height:250px; overflow-y:auto; display:flex; flex-direction:column; gap:6px; padding-right:4px;"></div>
        </div>
    </div>

    <details style="margin-bottom:14px; font-size:12px;">
        <summary style="cursor:pointer; color:var(--c-primary); font-weight:600;">高级：源码编辑 (default.json)</summary>
        <textarea id="maaPresetJsonTextarea" class="input" style="height:170px; margin-top:8px; font-family:Consolas, monospace; font-size:12px;">${escapeHtml(JSON.stringify(data.raw_preset_data || {}, null, 4))}</textarea>
    </details>

    <div style="display:flex; justify-content:flex-end; gap:8px;">
        <button class="btn" onclick="closeModal('adapterModal')">取消</button>
        <button class="btn btn-primary" onclick="saveMaaConfigAll('${escapeHtml(activeInst.id || "")}')">${ICONS.save}<span>保存配置</span></button>
    </div>`;

    renderMaaWorkingTasksList();
}

function renderMaaWorkingTasksList() {
    const container = document.getElementById("maaWorkingTasksContainer");
    if (!container) return;
    if (currentMaaWorkingTasks.length === 0) {
        container.innerHTML = `<div style="color:var(--text-secondary); font-size:12px; padding:10px;">序列为空，请从左侧添加任务或点击上方预设方案。</div>`;
        return;
    }
    container.innerHTML = currentMaaWorkingTasks.map((t, idx) => {
        const tName = t.taskName || t.name || "";
        const enabled = t.enabled !== false;
        return `
        <div style="display:flex; align-items:center; justify-content:space-between; padding:6px 10px; background:var(--bg-card); border-radius:6px; border:1px solid ${enabled ? 'rgba(59,130,246,0.35)' : 'var(--border-subtle)'};">
            <label style="display:flex; align-items:center; gap:8px; font-size:12.5px; cursor:pointer;">
                <input type="checkbox" ${enabled ? "checked" : ""} onchange="toggleMaaWorkingTask(${idx}, this.checked)">
                <span style="font-weight:600; ${enabled ? '' : 'color:var(--text-secondary); text-decoration:line-through;'}">${idx + 1}. ${escapeHtml(tName)}</span>
            </label>
            <div style="display:flex; gap:4px;">
                <button class="btn-icon" onclick="moveMaaWorkingTask(${idx}, -1)" ${idx === 0 ? "disabled" : ""} title="上移">${ICONS.up}</button>
                <button class="btn-icon" onclick="moveMaaWorkingTask(${idx}, 1)" ${idx === currentMaaWorkingTasks.length - 1 ? "disabled" : ""} title="下移">${ICONS.down}</button>
                <button class="btn-icon danger" onclick="removeMaaWorkingTask(${idx})" title="移除">${ICONS.trash}</button>
            </div>
        </div>`;
    }).join("");
}

function applyMaaPresetToWorking(presetIdx) {
    const presets = (currentMaaEditorData && currentMaaEditorData.presets) || [];
    const p = presets[presetIdx];
    if (!p) return;
    currentMaaWorkingTasks = (p.task || []).map(item => ({
        taskName: item.name,
        enabled: item.enabled !== false,
        optionValues: {}
    }));
    renderMaaWorkingTasksList();
    showToast(`已将预设【${p.label || p.name}】载入到右侧执行序列，点击保存生效`, "#3b82f6");
}

function appendTaskToMaaWorking(taskName) {
    currentMaaWorkingTasks.push({
        taskName: taskName,
        enabled: true,
        optionValues: {}
    });
    renderMaaWorkingTasksList();
}

function toggleMaaWorkingTask(idx, val) {
    currentMaaWorkingTasks[idx].enabled = val;
    renderMaaWorkingTasksList();
}

function moveMaaWorkingTask(idx, dir) {
    const target = idx + dir;
    if (target < 0 || target >= currentMaaWorkingTasks.length) return;
    const tmp = currentMaaWorkingTasks[idx];
    currentMaaWorkingTasks[idx] = currentMaaWorkingTasks[target];
    currentMaaWorkingTasks[target] = tmp;
    renderMaaWorkingTasksList();
}

function removeMaaWorkingTask(idx) {
    currentMaaWorkingTasks.splice(idx, 1);
    renderMaaWorkingTasksList();
}

async function saveMaaConfigAll(instanceId) {
    try {
        const presetTa = document.getElementById("maaPresetJsonTextarea");
        let parsedPreset = null;
        if (presetTa && presetTa.value.trim()) {
            parsedPreset = JSON.parse(presetTa.value);
        }
        const res = await apiCall(`/api/tools/${currentAdapterToolId}/maa-config`, "POST", {
            preset_data: parsedPreset,
            instance_tasks: currentMaaWorkingTasks,
            instance_id: instanceId
        });
        if (res.success) {
            showToast("已成功保存 MaaFgo 任务序列配置", "#10b981");
            closeModal("adapterModal");
        } else {
            showToast(res.error || "保存失败", "#ef4444");
        }
    } catch (e) {
        showToast("保存失败 (请检查 JSON 格式): " + e.message, "#ef4444");
    }
}

let currentZzzInstanceName = "01";

function renderZzzAdapterModal(tool, data) {
    const body = document.getElementById("adapterModalBody");
    const currArgs = tool.cli_args || "";
    const hasO = currArgs.includes("-o") || currArgs.includes("--onedragon");
    const hasC = currArgs.includes("-c") || currArgs.includes("--close-game");

    currentZzzWorkingSteps = JSON.parse(JSON.stringify(data.structured_steps || []));
    currentZzzInstanceName = data.instance_name || "01";
    const afterDoneVal = (data.od_main_data && data.od_main_data.after_done) || "无";
    const instanceRunVal = (data.od_main_data && data.od_main_data.instance_run) || "全部实例";
    const enableNotifyVal = Boolean(data.enable_notify);

    body.innerHTML = `
    <div style="display:flex; justify-content:space-between; align-items:center; font-size:12px; color:var(--text-secondary); margin-bottom:12px;">
        <div>
            已连接 <b>绝区零 一条龙 (${escapeHtml(currentZzzInstanceName)})</b> ·
            文件：<code>${escapeHtml(data.group_yml_path || data.app_yml_path || "_group.yml")}</code>
        </div>
        <button class="btn btn-sm" onclick="openAdapterSettings('${tool.id}')" title="从配置文件重新读取最新状态">
            ${ICONS.refresh}
            <span>重新读取</span>
        </button>
    </div>

    <div class="card" style="background:var(--bg-surface); padding:12px 14px; margin-bottom:12px;">
        <div style="font-weight:700; margin-bottom:8px; font-size:13px;">运行设置</div>
        <div style="display:flex; flex-wrap:wrap; gap:14px; align-items:center; font-size:12.5px;">
            <label style="display:flex; align-items:center; gap:6px; cursor:pointer;">
                <input type="checkbox" id="zzzEnableNotify" ${enableNotifyVal ? "checked" : ""}>
                <b>应用通知</b>
            </label>
            <div style="display:flex; align-items:center; gap:6px;">
                <span>运行实例:</span>
                <select id="zzzInstanceRunSelect" class="input" style="width:115px;">
                    <option value="全部实例" ${instanceRunVal === "全部实例" ? "selected" : ""}>全部实例</option>
                    <option value="仅运行当前" ${instanceRunVal === "仅运行当前" ? "selected" : ""}>仅运行当前</option>
                </select>
            </div>
            <div style="display:flex; align-items:center; gap:6px;">
                <span>完成后:</span>
                <select id="zzzAfterDoneSelect" class="input" style="width:125px;">
                    <option value="无" ${afterDoneVal === "无" ? "selected" : ""}>无 (推荐)</option>
                    <option value="关闭游戏" ${afterDoneVal === "关闭游戏" ? "selected" : ""}>关闭游戏</option>
                    <option value="关机" ${afterDoneVal === "关机" ? "selected" : ""}>关机</option>
                    <option value="休眠" ${afterDoneVal === "休眠" ? "selected" : ""}>休眠</option>
                    <option value="睡眠" ${afterDoneVal === "睡眠" ? "selected" : ""}>睡眠</option>
                </select>
            </div>
            <label style="display:flex; align-items:center; gap:6px; cursor:pointer;">
                <input type="checkbox" id="zzzFlagO" ${hasO ? "checked" : ""} onchange="rebuildZzzArgs()">
                <span><code>-o</code> 一条龙</span>
            </label>
            <label style="display:flex; align-items:center; gap:6px; cursor:pointer;">
                <input type="checkbox" id="zzzFlagC" ${hasC ? "checked" : ""} onchange="rebuildZzzArgs()">
                <span><code>-c</code> 关游戏</span>
            </label>
            <input id="zzzFlagInstance" class="input" style="width:76px;" placeholder="-i 实例" oninput="rebuildZzzArgs()">
            <input id="zzzFinalArgsInput" class="input" style="width:110px;" value="${escapeHtml(currArgs)}">
        </div>
    </div>

    <div class="card" style="background:var(--bg-surface); padding:12px 14px; margin-bottom:14px;">
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
            <div style="font-weight:700; font-size:13px;">任务列表</div>
            <div style="font-size:11.5px; color:var(--text-secondary);">
                已启用 <b>${currentZzzWorkingSteps.filter(x => x.enabled).length}</b> / ${currentZzzWorkingSteps.length} 项
            </div>
        </div>
        <div id="zzzWorkingStepsContainer" style="max-height:330px; overflow-y:auto; display:flex; flex-direction:column; gap:6px; padding-right:4px;"></div>
    </div>

    <div style="display:flex; justify-content:flex-end; gap:8px;">
        <button class="btn" onclick="closeModal('adapterModal')">取消</button>
        <button class="btn btn-primary" onclick="saveZzzAllSettings('${tool.id}')">${ICONS.save}<span>保存配置</span></button>
    </div>`;

    renderZzzWorkingStepsList();
}

const ZZZ_OFFICIAL_LABELS = {
    daily_signin: "每日签到",
    random_play: "录像店营业",
    coffee: "咖啡店",
    charge_plan: "体力刷本",
    redemption_code: "兑换码",
    city_fund: "丽都城募",
    ridu_weekly: "丽都周纪 (领奖励)",
    engagement_reward: "活跃度奖励",
    email: "邮件",
    lost_void: "迷失之地",
    suibian_temple: "随便观",
    notorious_hunt: "恶名狩猎",
    shiyu_defense: "式舆防卫战",
    drive_disc_dismantle: "驱动盘拆解",
    life_on_line: "真·拿命验收[即将移除请转插件]",
    notify: "通知",
    world_patrol: "锄大地",
    withered_domain: "枯萎之都",
    intel_board: "情报板"
};

function renderZzzWorkingStepsList() {
    const container = document.getElementById("zzzWorkingStepsContainer");
    if (!container) return;
    if (currentZzzWorkingSteps.length === 0) {
        container.innerHTML = `<div style="color:var(--text-secondary); font-size:12px;">未读取到子任务列表，请确认目录绑定正确。</div>`;
        return;
    }
    container.innerHTML = currentZzzWorkingSteps.map((s, idx) => {
        const displayLabel = ZZZ_OFFICIAL_LABELS[s.id] || s.label || s.id;
        const isDoneToday = s.run_status === 1;
        const statusDot = isDoneToday
            ? `<span class="tag tag-active" style="padding:1px 6px;" title="上次运行已完成">✓</span>`
            : `<span class="tag" style="padding:1px 6px;" title="待运行或未完成">i</span>`;
        const lastRunText = s.last_run_time ? `上次运行 ${escapeHtml(s.last_run_time)}` : "上次运行 -";

        return `
        <div style="display:flex; align-items:center; justify-content:space-between; padding:7px 11px; background:var(--bg-card); border-radius:6px; border:1px solid ${s.enabled ? 'rgba(59,130,246,0.38)' : 'var(--border-subtle)'};">
            <label style="display:flex; align-items:center; gap:10px; cursor:pointer; min-width:0; flex:1;">
                <input type="checkbox" ${s.enabled ? "checked" : ""} onchange="toggleZzzStep(${idx}, this.checked)">
                ${statusDot}
                <div style="min-width:0;">
                    <div style="font-weight:700; font-size:13px; ${s.enabled ? 'color:var(--text-primary);' : 'color:var(--text-secondary);'}">
                        ${idx + 1}. ${escapeHtml(displayLabel)}
                        <span style="font-weight:400; font-size:11px; color:var(--text-muted); margin-left:4px;">(${escapeHtml(s.id)})</span>
                    </div>
                    <div style="font-size:11px; color:var(--text-secondary);">${lastRunText}</div>
                </div>
            </label>
            <div style="display:flex; gap:4px; flex-shrink:0;">
                <button class="btn-icon" onclick="moveZzzStep(${idx}, -1)" ${idx === 0 ? "disabled" : ""} title="上移一位">${ICONS.up}</button>
                <button class="btn-icon" onclick="moveZzzStep(${idx}, 1)" ${idx === currentZzzWorkingSteps.length - 1 ? "disabled" : ""} title="下移一位">${ICONS.down}</button>
            </div>
        </div>`;
    }).join("");
}

function toggleZzzStep(idx, val) {
    currentZzzWorkingSteps[idx].enabled = val;
    renderZzzWorkingStepsList();
}

function moveZzzStep(idx, dir) {
    const target = idx + dir;
    if (target < 0 || target >= currentZzzWorkingSteps.length) return;
    const tmp = currentZzzWorkingSteps[idx];
    currentZzzWorkingSteps[idx] = currentZzzWorkingSteps[target];
    currentZzzWorkingSteps[target] = tmp;
    renderZzzWorkingStepsList();
}

function rebuildZzzArgs() {
    const parts = [];
    if (document.getElementById("zzzFlagO").checked) parts.push("-o");
    if (document.getElementById("zzzFlagC").checked) parts.push("-c");
    const inst = document.getElementById("zzzFlagInstance").value.trim();
    if (inst) parts.push(`-i ${inst}`);
    document.getElementById("zzzFinalArgsInput").value = parts.join(" ");
}

async function saveZzzAllSettings(toolId) {
    try {
        const tool = (appState.config.tools || []).find(t => t.id === toolId);
        if (tool) {
            tool.cli_args = document.getElementById("zzzFinalArgsInput").value.trim();
            await apiCall("/api/tools", "POST", tool);
        }
        const afterDone = document.getElementById("zzzAfterDoneSelect").value;
        const instanceRun = document.getElementById("zzzInstanceRunSelect")?.value;
        const enableNotify = document.getElementById("zzzEnableNotify")?.checked;
        const res = await apiCall(`/api/tools/${toolId}/zzz-config`, "POST", {
            structured_steps: currentZzzWorkingSteps,
            after_done: afterDone,
            instance_run: instanceRun,
            enable_notify: enableNotify,
            instance_name: currentZzzInstanceName
        });
        if (res.success) {
            showToast("已成功保存绝区零一条龙任务配置 (已写回 _group.yml)", "#10b981");
            closeModal("adapterModal");
            refreshState();
        } else {
            showToast(res.error || "保存失败", "#ef4444");
        }
    } catch (e) {
        showToast("保存失败: " + e.message, "#ef4444");
    }
}

// -------------------------------------------------------------------------
// 右侧栏：实时终端、内嵌画面预览与防卡死/异常诊断渲染 (支持分级折叠)
// -------------------------------------------------------------------------
function isAutoScrollEnabled() {
    const chk = document.getElementById("chkTerminalAutoScroll");
    return chk ? chk.checked : true;
}

function renderTerminalSelectors() {
    const filterSel = document.getElementById("terminalFilterSelect");
    const stdinSel = document.getElementById("stdinTargetSelect");
    if (!filterSel || !stdinSel) return;
    const prevFilter = filterSel.value || "all";
    const tools = appState.config.tools || [];

    filterSel.innerHTML = `<option value="all">全部工具</option>` +
        tools.map(t => `<option value="${escapeHtml(t.name)}">${escapeHtml(t.name)}</option>`).join("");
    filterSel.value = prevFilter;

    stdinSel.innerHTML = tools.map(t => `<option value="${t.id}">${escapeHtml(t.name)}</option>`).join("");
}

function renderTerminalLogs() {
    const box = document.getElementById("terminalBox");
    if (!box) return;
    const filterVal = document.getElementById("terminalFilterSelect").value;
    const lines = appState.logs || [];
    const filtered = filterVal === "all" ? lines : lines.filter(l => l.includes(`[${filterVal}]`));

    box.innerHTML = filtered.map(formatLogLineHtml).join("\n");
    if (isAutoScrollEnabled()) {
        box.scrollTop = box.scrollHeight;
    }
}

function appendSingleLogLine(line) {
    const filterSel = document.getElementById("terminalFilterSelect");
    if (!filterSel) return;
    const filterVal = filterSel.value;
    if (filterVal !== "all" && !line.includes(`[${filterVal}]`)) return;
    const box = document.getElementById("terminalBox");
    const div = document.createElement("div");
    div.innerHTML = formatLogLineHtml(line);
    box.appendChild(div);
    if (isAutoScrollEnabled()) {
        box.scrollTop = box.scrollHeight;
    }
}

function formatLogLineHtml(line) {
    const safe = escapeHtml(line);
    if (line.includes("告警") || line.includes("异常") || line.includes("失败") || line.includes("Error") || line.includes("闪退")) {
        return `<span class="log-line-error">${safe}</span>`;
    }
    if (line.includes("Watchdog") || line.includes("等待")) {
        return `<span class="log-line-warn">${safe}</span>`;
    }
    if (line.includes("顺利完成") || line.includes("执行完毕") || line.includes("成功")) {
        return `<span class="log-line-ok">${safe}</span>`;
    }
    if (line.includes("[GAB系统]") || line.includes("[MaaFgo控制]") || line.includes("[模拟器控制]")) {
        return `<span class="log-line-sys">${safe}</span>`;
    }
    return `<span>${safe}</span>`;
}

async function clearTerminalLogs() {
    await apiCall("/api/logs/clear", "POST");
    appState.logs = [];
    renderTerminalLogs();
}

async function sendStdinCommand() {
    const toolId = document.getElementById("stdinTargetSelect").value;
    const input = document.getElementById("stdinInput");
    const text = input.value;
    if (!toolId) return;
    try {
        const res = await apiCall(`/api/tools/${toolId}/stdin`, "POST", { text });
        if (res.success) {
            input.value = "";
        } else {
            showToast(res.error || "发送失败", "#ef4444");
        }
    } catch (e) {
        showToast(e.message, "#ef4444");
    }
}

// 防卡死看门狗策略与异常诊断报告 (位于右侧边栏，内部各条目均支持折叠)
function renderWatchdogsAndAnomalies() {
    const tools = appState.config.tools || [];
    const wdContainer = document.getElementById("watchdogConfigsContainer");
    const enabledWdCount = tools.filter(t => t.watchdog && t.watchdog.enabled).length;
    const wdTag = document.getElementById("watchdogSummaryTag");
    if (wdTag) {
        wdTag.textContent = `${enabledWdCount}/${tools.length} 启用`;
        wdTag.className = enabledWdCount > 0 ? "tag tag-active" : "tag";
    }

    if (wdContainer) {
        wdContainer.innerHTML = tools.map((t, idx) => {
            const wd = t.watchdog || {};
            const wdSubId = `wd_item_${t.id}`;
            const wdItemCollapsed = isCollapsed(wdSubId, true); // 每个游戏的详细看门狗参数默认折叠，点击展开修改

            return `
            <div id="${wdSubId}" class="collapsible-sub ${wdItemCollapsed ? 'is-collapsed' : ''}" style="margin-bottom:4px;">
                <div class="collapsible-sub-header" onclick="toggleCollapsible('${wdSubId}')">
                    <div style="display:flex; align-items:center; gap:7px; color:var(--text-primary);">
                        ${ICONS.chevron}
                        <input type="checkbox" ${wd.enabled ? "checked" : ""} onclick="event.stopPropagation()" onchange="updateWatchdogField(${idx}, 'enabled', this.checked); saveWatchdogIdx(${idx});" title="启用/禁用此工具防卡死">
                        <span>${escapeHtml(t.name)}</span>
                    </div>
                    <span class="tag">${wd.max_duration_minutes || 45}m超时 / ${wd.log_idle_minutes || 10}m静默</span>
                </div>
                <div class="collapsible-sub-body">
                    <div style="display:grid; grid-template-columns: 1fr 1fr; gap:8px; margin-bottom:8px; font-size:11.5px;">
                        <div>
                            <div style="color:var(--text-secondary); margin-bottom:3px;">运行超时 (分钟)</div>
                            <input type="number" class="input" style="height:27px;" value="${wd.max_duration_minutes}" onchange="updateWatchdogField(${idx}, 'max_duration_minutes', parseInt(this.value||45))">
                        </div>
                        <div>
                            <div style="color:var(--text-secondary); margin-bottom:3px;">日志静默 (分钟)</div>
                            <input type="number" class="input" style="height:27px;" value="${wd.log_idle_minutes}" onchange="updateWatchdogField(${idx}, 'log_idle_minutes', parseInt(this.value||10))">
                        </div>
                    </div>
                    <div style="margin-bottom:8px; font-size:11.5px;">
                        <div style="color:var(--text-secondary); margin-bottom:3px;">异常处置策略</div>
                        <select class="input" style="height:28px;" onchange="updateWatchdogField(${idx}, 'on_stuck_policy', this.value)">
                            <option value="terminate_and_next" ${wd.on_stuck_policy === "terminate_and_next" ? "selected" : ""}>终止任务并继续下一步</option>
                            <option value="retry_task" ${wd.on_stuck_policy === "retry_task" ? "selected" : ""}>终止任务并重试</option>
                            <option value="ignore" ${wd.on_stuck_policy === "ignore" ? "selected" : ""}>仅记录报告，忽略异常</option>
                            <option value="abort_queue" ${wd.on_stuck_policy === "abort_queue" ? "selected" : ""}>终止任务并中断序列</option>
                        </select>
                    </div>
                    <div style="display:flex; align-items:center; justify-content:space-between; font-size:11.5px;">
                        <label style="display:flex; align-items:center; gap:5px; cursor:pointer;">
                            <input type="checkbox" ${wd.kill_game_on_stuck ? "checked" : ""} onchange="updateWatchdogField(${idx}, 'kill_game_on_stuck', this.checked)"> 清理游戏残留进程
                        </label>
                        <button class="btn btn-sm btn-primary" onclick="saveWatchdogIdx(${idx})">
                            ${ICONS.save}
                            <span>保存策略</span>
                        </button>
                    </div>
                </div>
            </div>`;
        }).join("");
    }

    const anomContainer = document.getElementById("anomalyListContainer");
    if (!anomContainer) return;
    const anomalies = appState.anomalies || [];

    const anomHeaderTag = document.getElementById("anomalyHeaderTag");
    if (anomHeaderTag) {
        anomHeaderTag.textContent = `${anomalies.length} 异常`;
        anomHeaderTag.className = anomalies.length > 0 ? "tag tag-danger" : "tag tag-active";
    }

    // 若用户未手动切换过 rcard_anomalies，当无异常时默认收起，有异常时自动展开
    if (collapseMemory["rcard_anomalies"] === undefined) {
        const rcardAnom = document.getElementById("rcard_anomalies");
        if (rcardAnom) {
            rcardAnom.classList.toggle("is-collapsed", anomalies.length === 0);
        }
    }

    if (anomalies.length === 0) {
        anomContainer.innerHTML = `<div style="color:var(--text-secondary); font-size:12px; padding:8px;">运行平稳，暂无异常报告。</div>`;
        return;
    }

    anomContainer.innerHTML = anomalies.map((a, aIdx) => {
        const anomSubId = `anom_item_${a.id || aIdx}`;
        const anomCollapsed = isCollapsed(anomSubId, aIdx > 0);

        return `
        <div id="${anomSubId}" class="collapsible-sub ${anomCollapsed ? 'is-collapsed' : ''}" style="border-color:rgba(239,68,68,0.4); margin-bottom:6px;">
            <div class="collapsible-sub-header" onclick="toggleCollapsible('${anomSubId}')">
                <div style="display:flex; align-items:center; gap:6px; min-width:0;">
                    ${ICONS.chevron}
                    <span class="tag tag-danger">${escapeHtml(a.anomaly_type)}</span>
                    <b style="color:var(--text-primary); white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${escapeHtml(a.tool_name)}</b>
                </div>
                <span style="font-size:11px; color:var(--text-secondary); flex-shrink:0;">${escapeHtml(a.timestamp)}</span>
            </div>
            <div class="collapsible-sub-body" style="font-size:12px;">
                <div style="margin-bottom:6px; line-height:1.5;">
                    <b>诊断摘要</b>：${escapeHtml(a.summary)}<br>
                    <span style="color:var(--text-secondary);">运行时长: ${a.runtime_seconds}s · 退出码: ${a.exit_code ?? "N/A"} · 处置: ${escapeHtml(a.policy_taken)}</span>
                </div>
                <details style="font-size:11.5px; color:var(--text-secondary);">
                    <summary style="cursor:pointer; color:var(--c-primary);">查看日志快照</summary>
                    <pre style="background:#070a0f; padding:8px; border-radius:5px; margin-top:5px; overflow-x:auto; max-height:180px; overflow-y:auto; color:#fca5a5;">${escapeHtml((a.tail_logs || []).join("\n"))}</pre>
                </details>
            </div>
        </div>`;
    }).join("");
}

function updateWatchdogField(idx, field, val) {
    appState.config.tools[idx].watchdog[field] = val;
}

async function saveWatchdogIdx(idx) {
    const tool = appState.config.tools[idx];
    await apiCall("/api/tools", "POST", tool);
    showToast(`已保存 [${tool.name}] 防卡死策略`, "#10b981");
    renderWatchdogsAndAnomalies();
}

async function clearAllAnomalies() {
    const confirmDel = appState.config.settings?.confirm_before_delete !== false;
    if (confirmDel) {
        const ok = await showConfirmDialog({
            title: "清空异常记录",
            message: "确定要清空所有历史异常诊断记录吗？",
            confirmText: "清空",
            isDanger: true
        });
        if (!ok) return;
    }
    await apiCall("/api/anomalies/clear", "POST");
    showToast("已清空异常诊断记录", "#10b981");
    refreshState();
}

// -------------------------------------------------------------------------
// 版本更新辅助函数
// -------------------------------------------------------------------------
async function checkSingleToolUpdate(toolId) {
    showToast("正在连接远端检测版本信息...", "#3b82f6");
    try {
        const res = await apiCall(`/api/tools/${toolId}/check-update`, "POST");
        if (res.has_update) {
            showToast(`发现新版本！[${res.tool_name}] 最新版本: ${res.latest_version}`, "#10b981");
        } else {
            showToast(`[${res.tool_name}] 检测完成，远端版本: ${res.latest_version}`, "#3b82f6");
        }
        refreshState();
    } catch (e) {
        showToast("检测更新失败: " + e.message, "#ef4444");
    }
}

async function executeSingleToolUpdate(toolId) {
    showToast("正在调用自动更新程序...", "#3b82f6");
    try {
        const res = await apiCall(`/api/tools/${toolId}/execute-update`, "POST");
        if (res.success) {
            showToast(res.message || "更新执行完成", "#10b981");
        } else {
            showToast(res.error || "更新执行未完成", "#ef4444");
        }
        refreshState();
    } catch (e) {
        showToast("执行更新失败: " + e.message, "#ef4444");
    }
}

async function checkAllToolsUpdate() {
    const tools = appState.config.tools || [];
    for (const t of tools) {
        await checkSingleToolUpdate(t.id);
    }
}

// -------------------------------------------------------------------------
// 模块 3：全局预设与设置 (Settings 模块)
// -------------------------------------------------------------------------
function applyGlobalSettingsToDOM() {
    const s = appState.config.settings || {};
    document.body.classList.toggle("density-compact", s.ui_density === "compact");
    document.documentElement.style.setProperty("--terminal-font-size", `${s.terminal_font_size || 13}px`);
    const autoScrollChk = document.getElementById("chkTerminalAutoScroll");
    if (autoScrollChk && s.auto_scroll_terminal !== undefined) {
        autoScrollChk.checked = Boolean(s.auto_scroll_terminal);
    }
}

function previewUiCustomizations() {
    const density = document.getElementById("setUiDensity")?.value || "standard";
    const fontSize = document.getElementById("setTerminalFontSize")?.value || "13";
    document.body.classList.toggle("density-compact", density === "compact");
    document.documentElement.style.setProperty("--terminal-font-size", `${fontSize}px`);
}

function applyWindowSizeNow() {
    const w = parseInt(document.getElementById("setWinWidth")?.value || "1920", 10);
    const h = parseInt(document.getElementById("setWinHeight")?.value || "1080", 10);
    try {
        window.resizeTo(w, h);
        showToast(`已请求调整窗口尺寸为 ${w} × ${h} (下次启动亦会自动生效)`, "#10b981");
    } catch (e) {
        showToast("已记录窗口尺寸，将在独立窗口启动时生效", "#3b82f6");
    }
}

function renderGlobalSettingsForm() {
    const s = appState.config.settings || {};
    const setVal = (id, val) => {
        const el = document.getElementById(id);
        if (el && val !== undefined && val !== null) el.value = val;
    };
    const setChk = (id, val) => {
        const el = document.getElementById(id);
        if (el && val !== undefined && val !== null) el.checked = Boolean(val);
    };

    setVal("setWinWidth", s.window_width ?? 1920);
    setVal("setWinHeight", s.window_height ?? 1080);
    setVal("setUiDensity", s.ui_density || "standard");
    setVal("setTerminalFontSize", String(s.terminal_font_size || 13));
    setVal("setMaxLogLines", s.max_log_lines ?? 1500);
    setChk("setConfirmBeforeDelete", s.confirm_before_delete ?? true);

    setChk("setCheckUpdatesOnStartup", s.check_updates_on_startup ?? false);
    setChk("setAutoClearLogsOnRun", s.auto_clear_logs_on_run ?? false);
}

async function saveGlobalSettingsFromUI() {
    const s = appState.config?.settings || {};
    const payload = {
        ...s,
        window_width: parseInt(document.getElementById("setWinWidth")?.value || "1920", 10),
        window_height: parseInt(document.getElementById("setWinHeight")?.value || "1080", 10),
        ui_density: document.getElementById("setUiDensity")?.value || "standard",
        terminal_font_size: parseInt(document.getElementById("setTerminalFontSize")?.value || "13", 10),
        max_log_lines: parseInt(document.getElementById("setMaxLogLines")?.value || "1500", 10),
        confirm_before_delete: document.getElementById("setConfirmBeforeDelete") ? document.getElementById("setConfirmBeforeDelete").checked : true,
        auto_scroll_terminal: isAutoScrollEnabled(),

        check_updates_on_startup: document.getElementById("setCheckUpdatesOnStartup") ? document.getElementById("setCheckUpdatesOnStartup").checked : false,
        auto_clear_logs_on_run: document.getElementById("setAutoClearLogsOnRun") ? document.getElementById("setAutoClearLogsOnRun").checked : false,
        queue_default_post_action: s.queue_default_post_action || "none"
    };

    try {
        await apiCall("/api/settings", "POST", payload);
        showToast("已保存全局设置", "#10b981");
        refreshState();
    } catch (e) {
        showToast("保存全局设置失败: " + e.message, "#ef4444");
    }
}

function escapeHtml(str) {
    if (str === null || str === undefined) return "";
    return String(str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#039;");
}
