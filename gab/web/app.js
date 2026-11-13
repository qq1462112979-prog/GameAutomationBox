// GameAutomationBox (GAB) 前端交互控制器
// 特性：三栏式工作台 (含可展开/收起的右侧监控与异常诊断栏) + 智能分级折叠系统 + 极简轮廓 SVG 图标库 + 4 色受控语义
let appState = {
    config: { tools: [], queues: [], schedules: [], settings: {} },
    adapters: [],
    running_tools: {},
    queue_state: { running: false, step_results: [] },
    history: [],
    anomalies: [],
    logs: []
};

let ws = null;
let currentAdapterToolId = null;

// =========================================================================
// UI 状态无感持久化记忆系统 (完全静默存储于 localStorage，刷新或重启客户端自动恢复)
// =========================================================================
const GAB_STORAGE_KEYS = {
    COLLAPSE: "gab_ui_collapse_memory",
    RIGHT_TAB: "gab_ui_right_tab_mode",
    RIGHT_SIDEBAR_COLLAPSED: "gab_ui_right_sidebar_collapsed",
    RIGHT_SIDEBAR_WIDE: "gab_ui_right_sidebar_wide"
};

let collapseMemory = {};

function initCollapseMemory() {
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

function saveCollapseMemory() {
    try {
        localStorage.setItem(GAB_STORAGE_KEYS.COLLAPSE, JSON.stringify(collapseMemory));
    } catch (e) {
        console.warn("[GAB UI] 保存折叠状态记忆失败", e);
    }
}

function isCollapsed(key, defaultCollapsed = false) {
    if (collapseMemory[key] === undefined) {
        collapseMemory[key] = defaultCollapsed;
    }
    return Boolean(collapseMemory[key]);
}

function toggleCollapsible(domId, onExpandCallback = null) {
    const el = document.getElementById(domId);
    if (!el) return;
    const nowCollapsed = el.classList.toggle("is-collapsed");
    collapseMemory[domId] = nowCollapsed;
    saveCollapseMemory();
    if (!nowCollapsed && typeof onExpandCallback === "function") {
        onExpandCallback();
    }
}

function setCollapsibleState(domId, collapsed) {
    const el = document.getElementById(domId);
    collapseMemory[domId] = Boolean(collapsed);
    saveCollapseMemory();
    if (el) {
        el.classList.toggle("is-collapsed", Boolean(collapsed));
    }
}

function restoreStaticCollapsibleStates() {
    // 自动恢复 index.html 中所有静态卡片 (如右侧栏各类卡片、集中序列、历史等) 的折叠状态
    document.querySelectorAll(".collapsible-card[id]").forEach(card => {
        const domId = card.id;
        if (!domId) return;
        if (collapseMemory[domId] !== undefined) {
            card.classList.toggle("is-collapsed", Boolean(collapseMemory[domId]));
        } else {
            // 首次访问时记录当前默认折叠状态
            collapseMemory[domId] = card.classList.contains("is-collapsed");
        }
    });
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
    fileText: `<svg class="icon" viewBox="0 0 24 24"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline><line x1="16" y1="13" x2="8" y2="13"></line><line x1="16" y1="17" x2="8" y2="17"></line><polyline points="10 9 9 9 8 9"></polyline></svg>`,
    externalLink: `<svg class="icon" viewBox="0 0 24 24"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path><polyline points="15 3 21 3 21 9"></polyline><line x1="10" y1="14" x2="21" y2="3"></line></svg>`,
    copy: `<svg class="icon" viewBox="0 0 24 24"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>`,
    drag: `<svg class="icon drag-handle-icon" viewBox="0 0 24 24"><circle cx="9" cy="5" r="1.5"></circle><circle cx="9" cy="12" r="1.5"></circle><circle cx="9" cy="19" r="1.5"></circle><circle cx="15" cy="5" r="1.5"></circle><circle cx="15" cy="12" r="1.5"></circle><circle cx="15" cy="19" r="1.5"></circle></svg>`
};

function getAdapterDisplayName(adapterId) {
    const aid = adapterId || "generic";
    const found = (appState.adapters || []).find(a => a.adapter_id === aid);
    if (found) return found.name;
    return aid === "generic" ? "通用标准脚本适配器" : aid;
}

function getToolAvatarHtml(tool) {
    if (!tool) {
        return `<div class="stat-icon-box" style="width:28px; height:28px;">${ICONS.window}</div>`;
    }
    const iconUrl = `/api/tools/${encodeURIComponent(tool.id)}/icon?size=48`;
    return `<img class="game-avatar" src="${iconUrl}" alt="" onerror="this.style.display='none'">`;
}

// -------------------------------------------------------------------------
// 通用扁平定制下拉组件 (GABSelect) - 彻底替代浏览器原生 <select>
// -------------------------------------------------------------------------
const gabSelectRegistry = {};
let activeGabSelectId = null;

function registerGabSelect(id, options, value, onChangeFn) {
    gabSelectRegistry[id] = {
        options: options || [],
        value: value !== undefined && value !== null ? String(value) : "",
        onChange: onChangeFn || null
    };
}

function getGabSelectVal(id) {
    const el = document.getElementById(id);
    if (el && el.hasAttribute("data-val")) {
        return el.getAttribute("data-val") || "";
    }
    return gabSelectRegistry[id]?.value || "";
}

function setGabSelectVal(id, val, silent = true) {
    const strVal = val !== undefined && val !== null ? String(val) : "";
    const reg = gabSelectRegistry[id];
    if (reg) reg.value = strVal;
    const el = document.getElementById(id);
    if (el) {
        el.setAttribute("data-val", strVal);
        const labelEl = el.querySelector(".gab-select-label");
        if (labelEl && reg) {
            const matched = reg.options.find(o => String(o.value) === strVal);
            labelEl.textContent = matched ? matched.label : (reg.options[0]?.label || strVal || "请选择");
        }
    }
    if (!silent && reg && typeof reg.onChange === "function") {
        reg.onChange(strVal);
    }
}

function mountGabSelect(id, options, value, onChangeFn) {
    const el = document.getElementById(id);
    if (!el) return;
    const valStr = value !== undefined && value !== null ? String(value) : (el.getAttribute("data-val") || (options[0]?.value ?? ""));
    registerGabSelect(id, options, valStr, onChangeFn);
    const matched = options.find(o => String(o.value) === valStr) || options[0];
    el.setAttribute("data-val", matched ? String(matched.value) : valStr);
    el.innerHTML = `
        <button type="button" class="gab-select-trigger" onclick="toggleGabSelectMenu('${escapeHtml(id)}', event)">
            <span class="gab-select-label">${escapeHtml(matched ? matched.label : (valStr || "请选择"))}</span>
            <svg class="gab-select-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><polyline points="6 9 12 15 18 9"></polyline></svg>
        </button>`;
}

function renderGabSelectHtml(id, options, value, onChangeCode, styleAttr = "", extraClass = "") {
    const valStr = value !== undefined && value !== null ? String(value) : (options[0]?.value ?? "");
    const matched = options.find(o => String(o.value) === valStr) || options[0];
    const finalVal = matched ? String(matched.value) : valStr;
    registerGabSelect(id, options, finalVal, (newVal) => {
        if (typeof onChangeCode === "function") {
            onChangeCode(newVal);
        }
    });
    return `
    <div id="${escapeHtml(id)}" class="gab-select ${extraClass}" style="${styleAttr}" data-val="${escapeHtml(finalVal)}">
        <button type="button" class="gab-select-trigger" onclick="toggleGabSelectMenu('${escapeHtml(id)}', event)">
            <span class="gab-select-label">${escapeHtml(matched ? matched.label : (finalVal || "请选择"))}</span>
            <svg class="gab-select-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><polyline points="6 9 12 15 18 9"></polyline></svg>
        </button>
    </div>`;
}

function closeAllGabSelects() {
    document.querySelectorAll(".gab-select.open").forEach(el => el.classList.remove("open"));
    const portal = document.getElementById("gabSelectPortalMenu");
    if (portal) portal.classList.remove("open");
    activeGabSelectId = null;
}

function toggleGabSelectMenu(id, event) {
    if (event) event.stopPropagation();
    const portal = document.getElementById("gabSelectPortalMenu");
    const el = document.getElementById(id);
    if (!portal || !el) return;

    const wasSame = activeGabSelectId === id && portal.classList.contains("open");
    closeAllGabSelects();
    if (wasSame) return;

    const reg = gabSelectRegistry[id];
    if (!reg || !reg.options || reg.options.length === 0) return;

    const curVal = getGabSelectVal(id);
    activeGabSelectId = id;
    el.classList.add("open");

    portal.innerHTML = reg.options.map(opt => {
        const isAct = String(opt.value) === curVal;
        return `<div class="gab-select-option ${isAct ? 'active' : ''}" data-opt-val="${escapeHtml(String(opt.value))}">${escapeHtml(opt.label)}</div>`;
    }).join("");

    portal.querySelectorAll(".gab-select-option").forEach(optEl => {
        optEl.onclick = (e) => {
            e.stopPropagation();
            const chosen = optEl.getAttribute("data-opt-val") || "";
            const chosenId = activeGabSelectId;
            closeAllGabSelects();
            setGabSelectVal(chosenId, chosen, false);
        };
    });

    const rect = el.getBoundingClientRect();
    portal.style.minWidth = `${Math.max(rect.width, 130)}px`;
    portal.style.left = `${Math.min(rect.left, window.innerWidth - Math.max(rect.width, 150) - 8)}px`;
    portal.classList.add("open");

    const menuHeight = Math.min(portal.scrollHeight, 260);
    const spaceBelow = window.innerHeight - rect.bottom - 8;
    if (spaceBelow < menuHeight && rect.top > menuHeight + 12) {
        portal.style.top = `${rect.top - menuHeight - 3}px`;
    } else {
        portal.style.top = `${rect.bottom + 3}px`;
    }
}

document.addEventListener("click", (e) => {
    if (!e.target.closest(".gab-select") && !e.target.closest("#gabSelectPortalMenu")) {
        closeAllGabSelects();
    }
});

window.addEventListener("resize", closeAllGabSelects);

// -------------------------------------------------------------------------
// 初始化与 WebSocket / HTTP 实时通道
// -------------------------------------------------------------------------
window.addEventListener("DOMContentLoaded", () => {
    if (localStorage.getItem("gab_sidebar_collapsed") === "1") {
        document.getElementById("leftAppSidebar")?.classList.add("is-collapsed");
    }

    restoreStaticCollapsibleStates();
    initRightSidebarState();
    initStaticGabSelects();
    initToolsViewMode();
    refreshState();
    connectWebSocket();
    startProcessMonitorAutoPolling();
});

function initStaticGabSelects() {
    mountGabSelect("setUiDensity", [
        { value: "standard", label: "标准模式" },
        { value: "compact", label: "紧凑模式" }
    ], "standard", () => previewUiCustomizations());

    mountGabSelect("setTerminalFontSize", [
        { value: "12", label: "12 px" },
        { value: "13", label: "13 px" },
        { value: "14", label: "14 px" }
    ], "13", () => previewUiCustomizations());

    mountGabSelect("modalGamePlatform", [
        { value: "emulator", label: "安卓模拟器" },
        { value: "pc", label: "PC 客户端" }
    ], "emulator", () => onGamePlatformChange());
}

let processPollingTimer = null;
let isProcessPollingBusy = false;

function startProcessMonitorAutoPolling() {
    if (processPollingTimer) return;
    // 启动 2 秒高频心跳轮询，毫秒级快速识别二游模拟器、客户端及脚本真实运行状态
    processPollingTimer = setInterval(async () => {
        if (document.hidden) return; // 窗口最小化或不可见时避免空转
        if (isProcessPollingBusy) return;
        isProcessPollingBusy = true;
        try {
            await refreshProcessStatus();
        } finally {
            isProcessPollingBusy = false;
        }
    }, 2000);
}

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
let confirmDialogReturnAction = false;

function showConfirmDialog({
    title = "请确认操作",
    message = "确定要执行此操作吗？",
    confirmText = "确认",
    cancelText = "取消",
    altText = "",
    altStyle = "primary",
    isDanger = true
} = {}) {
    return new Promise((resolve) => {
        confirmDialogResolver = resolve;
        confirmDialogReturnAction = Boolean(altText);
        const modal = document.getElementById("confirmModal");
        const titleEl = document.getElementById("confirmModalTitle");
        const msgEl = document.getElementById("confirmModalMessage");
        const okBtn = document.getElementById("confirmModalOkBtn");
        const altBtn = document.getElementById("confirmModalAltBtn");
        const cancelBtn = document.getElementById("confirmModalCancelBtn");
        const iconEl = document.getElementById("confirmModalIcon");

        if (titleEl) titleEl.textContent = title;
        if (msgEl) msgEl.textContent = message;
        if (okBtn) {
            okBtn.textContent = confirmText;
            okBtn.className = isDanger ? "btn btn-danger" : "btn btn-primary";
        }
        if (altBtn) {
            if (altText) {
                altBtn.textContent = altText;
                altBtn.className = altStyle === "primary" ? "btn btn-primary" : "btn";
                altBtn.style.display = "";
            } else {
                altBtn.style.display = "none";
            }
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
        const useAction = confirmDialogReturnAction;
        confirmDialogResolver = null;
        confirmDialogReturnAction = false;
        if (result === "alt") {
            fn("alt");
        } else if (useAction) {
            fn(result ? "confirm" : false);
        } else {
            fn(Boolean(result));
        }
    }
}

window.addEventListener("keydown", (e) => {
    const confirmModal = document.getElementById("confirmModal");
    if (confirmModal && confirmModal.classList.contains("open")) {
        if (e.key === "Escape") {
            e.preventDefault();
            resolveConfirmDialog(false);
        } else if (
            e.key === "Enter" &&
            document.activeElement !== document.getElementById("confirmModalCancelBtn") &&
            document.activeElement !== document.getElementById("confirmModalAltBtn")
        ) {
            e.preventDefault();
            resolveConfirmDialog(true);
        }
    }
});

async function apiCall(url, method = "GET", body = null) {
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
        } catch (e) { }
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
            renderLiveCockpit();
            renderPipeline();
        } catch (e) { }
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
        renderLiveCockpit();
        renderPipeline();
    } else if (msg.type === "monitor_tick") {
        appState.running_tools = msg.data || {};
        renderHeaderAndBadges();
        renderLiveCockpit();
    } else if (msg.type === "log") {
        const line = msg.data.line;
        appState.logs.push(line);
        if (appState.logs.length > maxLines) appState.logs.shift();
        appendSingleLogLine(line);
    } else if (msg.type === "status_change") {
        refreshState();
        refreshProcessStatus();
    } else if (msg.type === "process_refresh") {
        refreshProcessStatus();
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
    const isCollapsed = sb.classList.toggle("collapsed");
    localStorage.setItem(GAB_STORAGE_KEYS.RIGHT_SIDEBAR_COLLAPSED, isCollapsed ? "1" : "0");
}

function toggleRightSidebarWidth() {
    const sb = document.getElementById("rightMonitorSidebar");
    if (!sb) return;
    const isWide = sb.classList.toggle("wide-mode");
    localStorage.setItem(GAB_STORAGE_KEYS.RIGHT_SIDEBAR_WIDE, isWide ? "1" : "0");
}

function switchRightFilter(mode, isUserAction = true) {
    const validModes = ["all", "procs", "monitor", "diagnostics"];
    if (!validModes.includes(mode)) mode = "all";
    if (isUserAction) {
        localStorage.setItem(GAB_STORAGE_KEYS.RIGHT_TAB, mode);
    }
    validModes.forEach(m => {
        const btn = document.getElementById(`rtab_${m}`);
        if (btn) btn.classList.toggle("active", m === mode);
    });
    document.querySelectorAll("#rightMonitorSidebar [data-rgroup]").forEach(card => {
        const groups = (card.getAttribute("data-rgroup") || "").split(/\s+/).filter(Boolean);
        if (mode === "all" || groups.includes(mode)) {
            card.style.display = "block";
        } else {
            card.style.display = "none";
        }
    });
    // 仅在用户显式点击切换且未特意记忆收起时展开对应核心卡片
    if (mode === "procs") {
        if (isUserAction && collapseMemory["rcard_processes"] === undefined) {
            setCollapsibleState("rcard_cockpit", false);
            setCollapsibleState("rcard_processes", false);
        }
        refreshProcessStatus();
    } else if (mode === "monitor") {
        if (isUserAction && collapseMemory["rcard_terminal"] === undefined) {
            setCollapsibleState("rcard_cockpit", false);
            setCollapsibleState("rcard_terminal", false);
        }
    } else if (mode === "diagnostics") {
        if (isUserAction && collapseMemory["rcard_anomalies"] === undefined) {
            setCollapsibleState("rcard_anomalies", false);
        }
    }
}

function initRightSidebarState() {
    const sb = document.getElementById("rightMonitorSidebar");
    if (sb) {
        if (localStorage.getItem(GAB_STORAGE_KEYS.RIGHT_SIDEBAR_COLLAPSED) === "1") {
            sb.classList.add("collapsed");
        }
        if (localStorage.getItem(GAB_STORAGE_KEYS.RIGHT_SIDEBAR_WIDE) === "1") {
            sb.classList.add("wide-mode");
        }
    }
    const savedRightTab = localStorage.getItem(GAB_STORAGE_KEYS.RIGHT_TAB) || "all";
    switchRightFilter(savedRightTab, false);
}

function focusRightSection(target) {
    const sb = document.getElementById("rightMonitorSidebar");
    if (sb && sb.classList.contains("collapsed")) {
        sb.classList.remove("collapsed");
        localStorage.setItem(GAB_STORAGE_KEYS.RIGHT_SIDEBAR_COLLAPSED, "0");
    }
    if (target === "terminal") {
        switchRightFilter("all", true);
        setCollapsibleState("rcard_terminal", false);
        document.getElementById("rcard_terminal")?.scrollIntoView({ behavior: "smooth", block: "start" });
    } else if (target === "diagnostics") {
        switchRightFilter("all", true);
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
    if (viewName === "settings") {
        refreshDisplayMetrics();
    }
    if (viewName === "webui") {
        renderSimpleWebuiView();
    }
}

function renderAll() {
    renderHeaderAndBadges();
    renderLiveCockpit();
    renderPipeline();
    renderSchedules();
    renderHistoryTable();
    renderToolsGrid();
    renderSimpleWebuiView();
    renderTerminalSelectors();
    renderTerminalLogs();
    renderAnomaliesOnly();
    renderGlobalSettingsForm();
    refreshProcessStatus();
}

function fmtSecClock(sec) {
    const s = Math.max(0, Math.floor(sec || 0));
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return `${String(m).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
}

function renderLiveCockpit() {
    const container = document.getElementById("liveCockpitContainer");
    const tag = document.getElementById("cockpitStateTag");
    if (!container) return;

    const runningMap = appState.running_tools || {};
    const items = Object.values(runningMap);

    if (tag) {
        tag.textContent = items.length > 0 ? `${items.length} 运行中` : "待命";
        tag.className = items.length > 0 ? "tag tag-active" : "tag";
    }

    if (items.length === 0) {
        container.innerHTML = `<div style="font-size:11.5px; color:var(--text-secondary); padding:4px 2px;">暂无运行中任务。</div>`;
        return;
    }

    container.innerHTML = items.map(item => {
        const elapsed = Number(item.elapsed_seconds || 0);
        const idle = Number(item.idle_seconds || 0);
        const maxDur = Number(item.max_duration_seconds || 0);
        const maxIdle = Number(item.log_idle_limit_seconds || 0);

        const durPct = maxDur > 0 ? Math.min(100, Math.round((elapsed / maxDur) * 100)) : 0;
        const idlePct = maxIdle > 0 ? Math.min(100, Math.round((idle / maxIdle) * 100)) : 0;
        const durClass = durPct >= 85 ? "danger" : (durPct >= 65 ? "warn" : "");
        const idleClass = idlePct >= 80 ? "danger" : (idlePct >= 50 ? "warn" : "");

        let gamePill = `<span class="live-signal-pill">游戏: ${escapeHtml(item.game_status_label || "未绑")}</span>`;
        if (item.game_status_label === "重启/重连中" || item.game_status_label === "收尾确认中") {
            gamePill = `<span class="live-signal-pill warn">● ${escapeHtml(item.game_status_label)}</span>`;
        } else if (item.game_alive === true || item.game_status_label === "已完成" || item.game_status_label === "收尾中") {
            gamePill = `<span class="live-signal-pill ok">● ${escapeHtml(item.game_status_label || "游戏在线")}</span>`;
        } else if (item.game_alive === false) {
            gamePill = `<span class="live-signal-pill err">● ${escapeHtml(item.game_status_label || "游戏离线")}</span>`;
        }

        const retryTag = (item.max_attempts && item.max_attempts > 1)
            ? `<span class="tag tag-primary">第 ${item.attempt}/${item.max_attempts} 轮</span>`
            : "";

        return `
        <div class="live-cockpit-item">
            <div class="live-cockpit-head">
                <div class="live-cockpit-title">
                    <span style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${escapeHtml(item.tool_name)}</span>
                    <span class="tag tag-active">${escapeHtml(item.mode_label || "直连")}</span>
                    ${retryTag}
                </div>
                <button class="btn btn-sm btn-danger" style="height:22px; padding:0 7px; font-size:11px;" onclick="stopSingleTool('${escapeHtml(item.tool_id)}')">终止</button>
            </div>
            <div class="live-cockpit-signals">
                ${gamePill}
                <span class="live-signal-pill">日志: ${escapeHtml(item.log_channel_mode || "仅控制台")}</span>
                <span class="live-signal-pill">PID: ${item.pid || "-"}</span>
            </div>
            ${maxDur > 0 ? `
            <div class="live-meter-row">
                <div class="live-meter-label"><span>总耗时</span><span>${fmtSecClock(elapsed)} / ${fmtSecClock(maxDur)}</span></div>
                <div class="live-meter-track"><div class="live-meter-fill ${durClass}" style="width:${durPct}%;"></div></div>
            </div>` : `
            <div class="live-meter-row">
                <div class="live-meter-label"><span>已运行</span><span>${fmtSecClock(elapsed)}</span></div>
            </div>`}
            ${maxIdle > 0 ? `
            <div class="live-meter-row">
                <div class="live-meter-label"><span>日志静默</span><span>${fmtSecClock(idle)} / ${fmtSecClock(maxIdle)}</span></div>
                <div class="live-meter-track"><div class="live-meter-fill ${idleClass}" style="width:${idlePct}%;"></div></div>
            </div>` : ""}
        </div>`;
    }).join("");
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
    const bqq = document.getElementById("btnQuickQueue");
    const bsq = document.getElementById("btnStopQueue");
    if (bqq) bqq.style.display = qRunning ? "none" : "inline-flex";
    if (bsq) bsq.style.display = qRunning ? "inline-flex" : "none";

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

    const remoteDot = document.getElementById("remoteTopDot");
    if (remoteDot) {
        remoteDot.style.display = appState.config?.remote?.enabled ? "inline-block" : "none";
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
    if (q && !q.name) {
        q.name = "日常集中执行序列 (Pipeline)";
    }
    return q;
}

const POST_ACTION_OPTIONS = [
    { value: "none", label: "无动作 (保持运行)" },
    { value: "close_games", label: "关全部游戏与模拟器" },
    { value: "close_gab_window", label: "关闭 GAB 窗口" },
    { value: "exit_gab", label: "退出 GAB 服务" },
    { value: "system_sleep", label: "电脑休眠" },
    { value: "system_shutdown", label: "电脑关机 (60s)" }
];

const ACTION_CONDITION_OPTIONS = [
    { value: "always", label: "无论成败" },
    { value: "on_success", label: "仅全部成功" },
    { value: "on_failure", label: "仅异常失败" }
];

function renderPipeline() {
    if (stepDragState && stepDragState.active) {
        pendingPipelineRender = true;
        return;
    }
    const container = document.getElementById("pipelineContainer");
    const footerEl = document.getElementById("queueFooterControls");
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
        <button class="btn btn-block" style="border:1px dashed var(--border-color); background:rgba(255,255,255,0.02); height:32px; font-size:12px; color:var(--text-secondary); display:flex; align-items:center; justify-content:center; gap:6px;" onclick="openAddStepModal()" title="添加步骤">
            <svg class="icon icon-sm" viewBox="0 0 24 24"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>
            <span>添加步骤</span>
        </button>
    </div>`;

    if (!queue.steps || queue.steps.length === 0) {
        container.innerHTML = `
        <div style="color:var(--text-secondary); font-size:12px; padding:16px; text-align:center; background:rgba(255,255,255,0.01); border:1px dashed var(--border-color);">
            序列为空，请添加步骤。
        </div>` + addStepFooterHtml;
    } else {
        const toolOpts = tools.map(t => ({ value: t.id, label: t.name }));
        const stepsHtml = queue.steps.map((step, idx) => {
            const tool = toolsMap[step.tool_id] || { name: `未知工具(${step.tool_id})`, game_name: "", adapter_id: "generic" };
            const st = resultsByStepId[step.step_id] || "pending";
            let statusBadge = `<span class="tag">待执行</span>`;
            if (st === "running") statusBadge = `<span class="tag tag-active">运行中</span>`;
            else if (st === "completed") statusBadge = `<span class="tag tag-active">已完成</span>`;
            else if (st === "stuck" || st === "failed") statusBadge = `<span class="tag tag-danger">异常</span>`;

            const drawerKey = `step_drawer_${step.step_id || idx}`;
            const drawerCollapsed = isCollapsed(drawerKey, false);
            const stepParamMode = step.param_mode || "preset";
            const isPreset = (stepParamMode === "preset");
            const liveToolArgs = (step.use_gui_mode ? (tool.gui_args || tool.cli_args) : (tool.cli_args || tool.gui_args)) || "";

            const stepSelectHtml = renderGabSelectHtml(
                `step_tool_sel_${idx}`,
                toolOpts.length ? toolOpts : [{ value: step.tool_id, label: tool.name }],
                step.tool_id,
                (val) => changeStepTool(idx, val),
                "min-width:170px; max-width:260px;",
                "compact"
            );

            return `
            <div class="pipeline-step-box ${st}"
                 id="step_box_${idx}"
                 onclick="onCardDrawerClick(event, '${drawerKey}')"
                 onpointerdown="onStepPointerDown(event, ${idx})"
                 ondragstart="return false;">
                <div class="pipeline-step">
                    <div style="display:flex; align-items:center; gap:8px; min-width:0; flex:1;">
                        <span class="step-drag-handle" title="拖拽排序">${ICONS.drag}</span>
                        <span class="step-index">${idx + 1}</span>
                        ${getToolAvatarHtml(tool)}
                        <div style="min-width:0; flex:1;">
                            <div style="display:flex; align-items:center;">${stepSelectHtml}</div>
                            <div style="font-size:11px; color:var(--text-secondary); margin-top:3px;">
                                ${escapeHtml(tool.game_name || "未指定")} · <span style="color:${isPreset ? '#10b981' : '#38bdf8'}; font-weight:600;">${isPreset ? '预设参数' : '自定义参数'}</span> · 间隔 ${step.wait_after_seconds || 0}s
                            </div>
                        </div>
                    </div>
                    <div style="display:flex; align-items:center; gap:8px; flex-shrink:0;">
                        ${statusBadge}
                        <button class="btn-icon danger" onclick="removeStep(${idx})" title="移除">${ICONS.trash}</button>
                        <input type="checkbox" class="gab-switch" ${step.enabled ? "checked" : ""} onchange="toggleStepEnabled(${idx}, this.checked)" title="启用/跳过">
                    </div>
                </div>
                <div id="${drawerKey}" class="pipeline-step-drawer" style="display:${drawerCollapsed ? 'none' : 'flex'}; flex-wrap:wrap; gap:10px; align-items:center;">
                    <div style="display:flex; align-items:center; gap:6px;">
                        <span style="font-size:12px; color:var(--text-secondary); white-space:nowrap;">参数模式:</span>
                        ${renderGabSelectHtml(
                            `step_param_mode_${idx}`,
                            [
                                { value: "preset", label: "脚本库预设" },
                                { value: "custom", label: "自定义参数" }
                            ],
                            stepParamMode,
                            (val) => setStepParamMode(idx, val),
                            "width:115px;",
                            "compact"
                        )}
                    </div>
                    <div style="display:flex; align-items:center; gap:6px; flex:1; min-width:240px;">
                        ${isPreset ? `
                            <span style="font-size:12px; color:var(--text-secondary); white-space:nowrap;">生效参数:</span>
                            <input class="input" readonly style="flex:1; height:27px; font-size:12px; font-family:monospace; opacity:0.8; background:#0b101d; border-color:#1e293b; color:#94a3b8; cursor:not-allowed;" value="${escapeHtml(liveToolArgs || '(未配置参数)')}" title="当前动态跟随脚本库配置。若在脚本库修改启动参数，任务序列将实时生效">
                            <span class="tag" style="font-size:10.5px; height:20px; line-height:18px; padding:0 6px; background:rgba(16,185,129,0.12); color:#10b981; border:1px solid rgba(16,185,129,0.3); border-radius:0; flex-shrink:0;">跟随库中设置</span>
                        ` : `
                            <span style="font-size:12px; color:var(--text-secondary); white-space:nowrap;">自定义参数:</span>
                            <input id="step_custom_args_${idx}" class="input" style="flex:1; height:27px; font-size:12px; font-family:monospace;" value="${escapeHtml(step.override_args || "")}" onchange="updateStepField(${idx}, 'override_args', this.value)" placeholder="输入自定义命令行参数，如 -o -c">
                            <button type="button" class="btn btn-sm" style="font-size:11px; height:25px; padding:0 8px; flex-shrink:0; border-radius:0;" title="将当前脚本库设置的参数复制到此输入框" onclick="fillStepWithToolArgs(${idx})">复制库参数</button>
                        `}
                    </div>
                    <div style="display:flex; align-items:center; gap:6px;">
                        <span style="font-size:12px; color:var(--text-secondary); white-space:nowrap;">步间等待(秒):</span>
                        <input type="number" class="input" style="width:65px; height:27px; font-size:12px;" value="${step.wait_after_seconds}" onchange="updateStepField(${idx}, 'wait_after_seconds', parseInt(this.value||0))">
                    </div>
                </div>
            </div>`;
        }).join("");

        container.innerHTML = stepsHtml + addStepFooterHtml;
    }

    if (footerEl) {
        const legacyMap = { close_tools: "close_games", sleep_pc: "system_sleep" };
        const qPost = legacyMap[queue.post_action] || queue.post_action || "none";
        const qCond = queue.action_condition || "on_success";
        const postSelHtml = renderGabSelectHtml(
            "queuePostActionSelect",
            POST_ACTION_OPTIONS,
            qPost,
            (val) => { queue.post_action = val; saveQueueChanges(true); },
            "width:175px;",
            "compact"
        );
        const condSelHtml = renderGabSelectHtml(
            "queueActionCondSelect",
            ACTION_CONDITION_OPTIONS,
            qCond,
            (val) => { queue.action_condition = val; saveQueueChanges(true); },
            "width:115px;",
            "compact"
        );
        footerEl.innerHTML = `
        <div class="queue-footer-bar">
            <span style="color:var(--text-secondary); font-weight:600;">序列结束后动作</span>
            <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                ${postSelHtml}
                ${condSelHtml}
            </div>
        </div>`;
    }
}

// -------------------------------------------------------------------------
// 序列步骤拖拽排序 (Pointer Events，兼容 Tauri WebView2 与所有桌面浏览器)
// -------------------------------------------------------------------------
let stepDragState = null;
let pendingPipelineRender = false;
let suppressStepCardClick = false;

function onStepPointerDown(e, idx) {
    if (e.button !== undefined && e.button !== 0) return;
    if (e.target.closest("input, button, select, textarea, a, label, .gab-select, .pipeline-step-drawer")) {
        return;
    }

    const steps = getMainQueue().steps || [];
    if (steps.length < 2) return;

    const box = document.getElementById(`step_box_${idx}`);
    if (!box) return;

    const fromHandle = Boolean(e.target.closest(".step-drag-handle"));
    if (fromHandle) {
        e.preventDefault();
    }

    cleanupStepDrag(false);
    const rect = box.getBoundingClientRect();
    stepDragState = {
        sourceIdx: idx,
        targetIdx: idx,
        startX: e.clientX,
        startY: e.clientY,
        offsetX: e.clientX - rect.left,
        offsetY: e.clientY - rect.top,
        width: rect.width,
        threshold: fromHandle ? 3 : 5,
        active: false,
        sourceBox: box,
        ghostEl: null
    };

    window.addEventListener("pointermove", onStepPointerMove);
    window.addEventListener("pointerup", onStepPointerUp);
    window.addEventListener("pointercancel", onStepPointerCancel);
    window.addEventListener("keydown", onStepDragKeyDown);
}

function onStepPointerMove(e) {
    if (!stepDragState) return;

    if (!stepDragState.active) {
        const dist = Math.hypot(e.clientX - stepDragState.startX, e.clientY - stepDragState.startY);
        if (dist < stepDragState.threshold) return;

        stepDragState.active = true;
        window.getSelection()?.removeAllRanges();
        closeAllGabSelects();
        document.body.classList.add("is-step-dragging");
        stepDragState.sourceBox.classList.add("is-dragging");

        const ghost = stepDragState.sourceBox.cloneNode(true);
        ghost.removeAttribute("id");
        ghost.querySelectorAll("[id]").forEach(el => el.removeAttribute("id"));
        ghost.classList.remove("is-dragging", "drag-over", "drag-over-top", "drag-over-bottom");
        ghost.classList.add("pipeline-step-ghost");
        ghost.style.width = `${stepDragState.width}px`;
        ghost.style.left = `${e.clientX - stepDragState.offsetX}px`;
        ghost.style.top = `${e.clientY - stepDragState.offsetY}px`;
        document.body.appendChild(ghost);
        stepDragState.ghostEl = ghost;
    }

    if (stepDragState.ghostEl) {
        stepDragState.ghostEl.style.left = `${e.clientX - stepDragState.offsetX}px`;
        stepDragState.ghostEl.style.top = `${e.clientY - stepDragState.offsetY}px`;
    }

    const boxes = Array.from(document.querySelectorAll("#pipelineContainer .pipeline-step-box"));
    let hoverIdx = stepDragState.sourceIdx;

    if (boxes.length > 0) {
        const firstRect = boxes[0].getBoundingClientRect();
        const lastRect = boxes[boxes.length - 1].getBoundingClientRect();
        if (e.clientY < firstRect.top) {
            hoverIdx = 0;
        } else if (e.clientY > lastRect.bottom) {
            hoverIdx = boxes.length - 1;
        } else {
            for (let i = 0; i < boxes.length; i++) {
                const r = boxes[i].getBoundingClientRect();
                if (e.clientY >= r.top && e.clientY <= r.bottom) {
                    hoverIdx = i;
                    break;
                }
                if (i > 0) {
                    const prevR = boxes[i - 1].getBoundingClientRect();
                    if (e.clientY > prevR.bottom && e.clientY < r.top) {
                        hoverIdx = (e.clientY - prevR.bottom) < (r.top - e.clientY) ? i - 1 : i;
                        break;
                    }
                }
            }
        }
    }

    stepDragState.targetIdx = hoverIdx;
    boxes.forEach((b, i) => {
        b.classList.remove("drag-over", "drag-over-top", "drag-over-bottom");
        if (i === hoverIdx && hoverIdx !== stepDragState.sourceIdx) {
            b.classList.add("drag-over");
            b.classList.add(hoverIdx < stepDragState.sourceIdx ? "drag-over-top" : "drag-over-bottom");
        }
    });
}

async function onStepPointerUp() {
    if (!stepDragState) return;
    const { active, sourceIdx, targetIdx } = stepDragState;
    cleanupStepDrag(false);

    if (active) {
        suppressStepCardClick = true;
        setTimeout(() => { suppressStepCardClick = false; }, 120);
    }

    if (active && targetIdx !== null && targetIdx !== sourceIdx) {
        const steps = getMainQueue().steps;
        if (steps && sourceIdx >= 0 && sourceIdx < steps.length && targetIdx >= 0 && targetIdx < steps.length) {
            const [movedStep] = steps.splice(sourceIdx, 1);
            steps.splice(targetIdx, 0, movedStep);
            pendingPipelineRender = false;
            renderPipeline();
            await saveQueueChanges();
            showToast("已更新步骤顺序", "#10b981");
            return;
        }
    }

    if (pendingPipelineRender) {
        pendingPipelineRender = false;
        renderPipeline();
    }
}

function onStepPointerCancel() {
    cleanupStepDrag(true);
}

function onStepDragKeyDown(e) {
    if (e.key === "Escape") {
        cleanupStepDrag(true);
    }
}

function cleanupStepDrag(flushPending = true) {
    window.removeEventListener("pointermove", onStepPointerMove);
    window.removeEventListener("pointerup", onStepPointerUp);
    window.removeEventListener("pointercancel", onStepPointerCancel);
    window.removeEventListener("keydown", onStepDragKeyDown);

    if (stepDragState?.ghostEl) {
        stepDragState.ghostEl.remove();
    }
    stepDragState = null;

    document.body.classList.remove("is-step-dragging");
    document.querySelectorAll("#pipelineContainer .pipeline-step-box").forEach(el => {
        el.classList.remove("is-dragging", "drag-over", "drag-over-top", "drag-over-bottom");
    });

    if (flushPending && pendingPipelineRender) {
        pendingPipelineRender = false;
        renderPipeline();
    }
}

async function changeStepTool(idx, newToolId) {
    const queue = getMainQueue();
    if (!queue || !queue.steps) return;
    const step = queue.steps[idx];
    if (!step) return;
    step.tool_id = newToolId;

    const tools = appState.config.tools || [];
    const newTool = tools.find(t => t.id === newToolId);
    
    // 仅在自定义模式且参数为空时预填，预设模式下保持动态跟随
    if (step.param_mode === "custom" && !step.override_args && newTool) {
        step.override_args = newTool.cli_args || "";
    }

    await saveQueueChanges();
    renderPipeline();
    showToast(`步骤 ${idx + 1} 已切换为: ${newTool ? newTool.name : newToolId}`, "#10b981");
}

async function setStepParamMode(idx, mode) {
    const queue = getMainQueue();
    if (!queue || !queue.steps || !queue.steps[idx]) return;
    queue.steps[idx].param_mode = mode;
    // 若切换到 custom 且当前无自定义参数，自动预填库中参数方便微调
    if (mode === "custom" && !queue.steps[idx].override_args) {
        const tools = appState.config.tools || [];
        const tool = tools.find(t => t.id === queue.steps[idx].tool_id);
        if (tool) {
            queue.steps[idx].override_args = tool.cli_args || tool.gui_args || "";
        }
    }
    await saveQueueChanges(true);
    renderPipeline();
    showToast(mode === "preset" ? "步骤已设为跟随脚本库预设参数" : "步骤已设为自定义覆盖参数", "#10b981");
}

function fillStepWithToolArgs(idx) {
    const queue = getMainQueue();
    if (!queue || !queue.steps || !queue.steps[idx]) return;
    const tools = appState.config.tools || [];
    const tool = tools.find(t => t.id === queue.steps[idx].tool_id);
    const args = tool ? (tool.cli_args || tool.gui_args || "") : "";
    queue.steps[idx].override_args = args;
    const el = document.getElementById(`step_custom_args_${idx}`);
    if (el) el.value = args;
    saveQueueChanges(true);
    showToast("已填入当前脚本库参数", "#10b981");
}

function copyToolArgsToAddStepInput() {
    const toolId = getGabSelectVal("addStepToolSelect");
    const tools = appState.config.tools || [];
    const tool = tools.find(t => t.id === toolId);
    const args = tool ? (tool.cli_args || tool.gui_args || "") : "";
    const input = document.getElementById("addStepOverrideArgs");
    if (input) input.value = args;
    showToast("已复制当前脚本库参数", "#10b981");
}

function onAddStepParamModeChange(val) {
    const isPreset = (val === "preset");
    const presetNotice = document.getElementById("addStepPresetNotice");
    const customContainer = document.getElementById("addStepCustomContainer");
    if (presetNotice) presetNotice.style.display = isPreset ? "flex" : "none";
    if (customContainer) customContainer.style.display = isPreset ? "none" : "block";

    if (!isPreset) {
        const toolId = getGabSelectVal("addStepToolSelect");
        const tools = appState.config.tools || [];
        const tool = tools.find(t => t.id === toolId);
        const argsInput = document.getElementById("addStepOverrideArgs");
        if (argsInput && !argsInput.value && tool) {
            argsInput.value = tool.cli_args || tool.gui_args || "";
        }
    }
}

function onCardDrawerClick(e, drawerKey) {
    if (suppressStepCardClick) {
        suppressStepCardClick = false;
        return;
    }
    if (e.target.closest("input, button, select, textarea, a, label, .gab-select, .step-drag-handle, .pipeline-step-drawer")) {
        return;
    }
    toggleStepDrawer(drawerKey);
}

function toggleStepDrawer(drawerKey) {
    const el = document.getElementById(drawerKey);
    if (!el) return;
    const isHidden = el.style.display === "none";
    const openDisplay = el.dataset.display || "flex";
    el.style.display = isHidden ? openDisplay : "none";
    collapseMemory[drawerKey] = !isHidden;
    saveCollapseMemory();
}

async function toggleStepEnabled(idx, val) {
    const step = getMainQueue().steps[idx];
    if (!step) return;
    step.enabled = val;
    await saveQueueChanges(true);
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
        showToast("请先在脚本库中添加脚本", "#ef4444");
        return;
    }

    const opts = tools.map(t => ({
        value: t.id,
        label: `${t.name} · ${t.game_name || getAdapterDisplayName(t.adapter_id)}`
    }));
    mountGabSelect("addStepToolSelect", opts, tools[0].id, () => onAddStepToolChange());

    // 默认模式：脚本库预设参数
    mountGabSelect(
        "addStepParamModeSelect",
        [
            { value: "preset", label: "脚本库预设参数 (跟随库中配置动态生效)" },
            { value: "custom", label: "自定义覆盖参数 (为该步骤单独指定参数)" }
        ],
        "preset",
        (val) => onAddStepParamModeChange(val)
    );

    const waitInput = document.getElementById("addStepWaitSeconds");
    if (waitInput) waitInput.value = 10;
    const enabledInput = document.getElementById("addStepEnabled");
    if (enabledInput) enabledInput.checked = true;

    onAddStepToolChange();
    onAddStepParamModeChange("preset");

    openModal("addStepModal");
}

async function onAddStepToolChange() {
    const toolId = getGabSelectVal("addStepToolSelect");
    const tools = appState.config.tools || [];
    const tool = tools.find(t => t.id === toolId);
    if (!tool) return;

    // 实时更新预设参数显示值
    const liveArgs = (tool.cli_args || tool.gui_args || "").trim();
    const presetValEl = document.getElementById("addStepPresetVal");
    if (presetValEl) {
        presetValEl.textContent = liveArgs || "(未配置参数)";
    }

    const argsInput = document.getElementById("addStepOverrideArgs");
    if (argsInput && !argsInput.value) {
        argsInput.value = liveArgs;
    }

    // 预览选中的第三方工具
    const preview = document.getElementById("addStepToolPreview");
    if (preview) {
        preview.innerHTML = `
            ${getToolAvatarHtml(tool)}
            <div style="flex:1; min-width:0;">
                <div style="font-weight:700; font-size:13px; color:var(--text-primary);">${escapeHtml(tool.name)}</div>
                <div style="font-size:11.5px; color:var(--text-secondary); margin-top:2px;">
                    游戏：${escapeHtml(tool.game_name || "未指定")} · 适配器：${escapeHtml(getAdapterDisplayName(tool.adapter_id))} · 路径：${escapeHtml(tool.cli_exec_path ? '已配置' : '未配置')}
                </div>
            </div>
        `;
    }

    // 渲染该工具的启动参数对照表与快捷预设
    try {
        const cacheKey = `${tool.id}_${tool.cli_exec_path || ''}_${tool.adapter_id || ''}_${tool.root_dir || ''}`;
        let res = (typeof getCliInspectionFromStorage === "function") ? getCliInspectionFromStorage(cacheKey) : null;
        if (!res) {
            res = await apiCall("/api/tools/inspect-cli", "POST", {
                exec_path: tool.cli_exec_path || "",
                adapter_id: tool.adapter_id || "generic",
                root_dir: tool.root_dir || "",
                run_probe: false
            });
        }
        renderCliOptionsHelper("addStepPresetsBox", "addStepOptionsBox", "addStepOverrideArgs", res);
    } catch (e) {
        // 静默
    }
}

async function confirmAddStep() {
    const toolId = getGabSelectVal("addStepToolSelect");
    if (!toolId) {
        showToast("请选择脚本", "#ef4444");
        return;
    }

    const tools = appState.config.tools || [];
    const tool = tools.find(t => t.id === toolId);
    const toolName = tool ? tool.name : toolId;

    const paramMode = getGabSelectVal("addStepParamModeSelect") || "preset";
    const overrideArgs = (paramMode === "custom") ? (document.getElementById("addStepOverrideArgs")?.value || "") : "";
    const waitSeconds = parseInt(document.getElementById("addStepWaitSeconds")?.value || "10", 10);
    const enabled = document.getElementById("addStepEnabled") ? document.getElementById("addStepEnabled").checked : true;

    const newStep = {
        step_id: "step_" + Math.random().toString(36).substring(2, 8),
        tool_id: toolId,
        enabled: enabled,
        param_mode: paramMode,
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

async function saveQueueChanges(silent = false) {
    try {
        const q = getMainQueue();
        await apiCall("/api/queues", "POST", q);
        if (!silent) showToast("已保存任务序列", "#10b981");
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
        showToast("正在强制中止任务序列并清理进程...", "#f59e0b");
        const res = await apiCall("/api/queues/stop", "POST");
        showToast(res.message || "已成功中止队列并清理关联进程", "#ef4444");
        refreshState();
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
    const currentFilter = getGabSelectVal("terminalFilterSelect") || "all";
    if (currentFilter !== "all") {
        const matched = (appState.config.tools || []).find(t => t.name === currentFilter || t.id === currentFilter);
        if (matched && runningToolIds.includes(matched.id)) {
            await stopSingleTool(matched.id);
            return;
        }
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
        schedContainer.innerHTML = `<div style="color:var(--text-secondary); font-size:12px; padding:8px;">暂无计划。</div>`;
        return;
    }

    const actionLabels = {
        none: "无动作",
        close_games: "关游戏与模拟器",
        close_gab_window: "关 GAB 窗口",
        exit_gab: "退出 GAB 服务",
        system_sleep: "电脑休眠",
        system_shutdown: "电脑关机"
    };
    const condLabels = {
        always: "无论成败",
        on_success: "仅成功",
        on_failure: "仅异常"
    };

    const targetOptions = [
        ...queues.map(q => ({
            value: `queue:${q.id}`,
            label: `[序列] ${q.name || "日常任务序列"}`
        })),
        ...tools.map(t => ({
            value: `tool:${t.id}`,
            label: `[脚本] ${t.name}`
        }))
    ];

    const modeOptions = [
        { value: "daily", label: "每日定时" },
        { value: "interval", label: "周期循环 (分)" }
    ];

    schedContainer.innerHTML = schedules.map((s, idx) => {
        const sDrawerKey = `sched_drawer_${s.id || idx}`;
        const sDrawerCollapsed = isCollapsed(sDrawerKey, false);
        const modeSummary = s.schedule_mode === "daily" ? `每日 ${escapeHtml(s.daily_time)}` : `每 ${s.interval_minutes} 分`;
        const statusTag = s.enabled ? `<span class="tag tag-active">启用</span>` : `<span class="tag">停用</span>`;
        const winSyncTag = s.sync_to_windows
            ? `<span class="tag" style="background:#064e3b; color:#34d399; border:1px solid #10b981; font-size:11px;" title="已托管至 Windows 任务计划">Win 托管</span>`
            : ``;

        const actVal = s.post_action || "none";
        const condVal = s.action_condition || "always";
        const actionText = actionLabels[actVal] || "无动作";
        const condText = condLabels[condVal] || "无论成败";
        const isDangerous = actVal === "system_shutdown" || actVal === "exit_gab";
        const actionPill = (actVal && actVal !== "none")
            ? ` · 结束后：<b style="color:${isDangerous ? '#ef4444' : '#38bdf8'};">${actionText} [${condText}]</b>`
            : "";

        const currentTargetKey = `${s.target_type || "queue"}:${s.target_id || "queue_daily_main"}`;
        let targetDisplayName = "日常任务序列";
        if (s.target_type === "tool") {
            const matchedTool = tools.find(t => t.id === s.target_id);
            targetDisplayName = matchedTool ? matchedTool.name : "单个脚本";
        } else {
            const matchedQueue = queues.find(q => q.id === s.target_id);
            if (matchedQueue) {
                targetDisplayName = matchedQueue.name || "日常任务序列";
            }
        }

        const targetSelHtml = renderGabSelectHtml(`sched_target_${idx}`, targetOptions, currentTargetKey, (val) => {
            updateScheduleTarget(idx, val);
            renderSchedules();
        }, "width:100%;", "compact");

        const modeSelHtml = renderGabSelectHtml(`sched_mode_${idx}`, modeOptions, s.schedule_mode || "daily", (val) => {
            updateScheduleField(idx, "schedule_mode", val);
        }, "width:100%;", "compact");

        const postSelHtml = renderGabSelectHtml(`sched_post_${idx}`, POST_ACTION_OPTIONS, actVal, (val) => {
            updateScheduleField(idx, "post_action", val);
            renderSchedules();
        }, "width:100%;", "compact");

        const condSelHtml = renderGabSelectHtml(`sched_cond_${idx}`, ACTION_CONDITION_OPTIONS, condVal, (val) => {
            updateScheduleField(idx, "action_condition", val);
            renderSchedules();
        }, "width:100%;", "compact");

        return `
        <div class="pipeline-step-box ${s.enabled ? 'completed' : ''}" onclick="onCardDrawerClick(event, '${sDrawerKey}')">
            <div class="pipeline-step">
                <div style="display:flex; align-items:center; gap:10px; min-width:0;">
                    <input type="checkbox" class="gab-switch" ${s.enabled ? "checked" : ""} onchange="updateScheduleField(${idx}, 'enabled', this.checked); saveScheduleIdx(${idx});" title="启用/停用">
                    <div style="min-width:0;">
                        <div style="font-weight:700; font-size:13px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">
                            ${escapeHtml(s.name)}
                        </div>
                        <div style="font-size:11px; color:var(--text-secondary);">
                            ${modeSummary} · ${escapeHtml(targetDisplayName)}${actionPill}
                        </div>
                    </div>
                </div>
                <div style="display:flex; align-items:center; gap:5px; flex-shrink:0;">
                    ${winSyncTag}
                    ${statusTag}
                    <button class="btn-icon" onclick="manuallyTriggerSchedule('${s.id}')" title="立即执行">${ICONS.play}</button>
                    <button class="btn-icon primary" onclick="saveScheduleIdx(${idx})" title="保存">${ICONS.save}</button>
                    <button class="btn-icon danger" onclick="deleteSchedule('${s.id}')" title="删除">${ICONS.trash}</button>
                </div>
            </div>
            <div id="${sDrawerKey}" data-display="grid" class="pipeline-step-drawer" style="padding-left:12px; display:${sDrawerCollapsed ? 'none' : 'grid'}; grid-template-columns: 1fr 1fr; gap:8px;">
                <div>
                    <div style="font-size:11px; color:var(--text-secondary); margin-bottom:2px;">计划名称</div>
                    <input class="input" style="height:26px; font-size:12px;" value="${escapeHtml(s.name)}" onchange="updateScheduleField(${idx}, 'name', this.value)">
                </div>
                <div>
                    <div style="font-size:11px; color:var(--text-secondary); margin-bottom:2px;">执行目标</div>
                    ${targetSelHtml}
                </div>
                <div>
                    <div style="font-size:11px; color:var(--text-secondary); margin-bottom:2px;">触发方式</div>
                    ${modeSelHtml}
                </div>
                <div>
                    <div style="font-size:11px; color:var(--text-secondary); margin-bottom:2px;">${s.schedule_mode === "daily" ? "触发时间" : "间隔(分钟)"}</div>
                    ${s.schedule_mode === "daily" ? `
                        <input type="time" class="input" style="height:26px; font-size:12px;" value="${escapeHtml(s.daily_time)}" onchange="updateScheduleField(${idx}, 'daily_time', this.value)">
                    ` : `
                        <input type="number" class="input" style="height:26px; font-size:12px;" value="${s.interval_minutes}" onchange="updateScheduleField(${idx}, 'interval_minutes', parseInt(this.value||60))">
                    `}
                </div>
                <div>
                    <div style="font-size:11px; color:var(--text-secondary); margin-bottom:2px;">结束后动作</div>
                    ${postSelHtml}
                </div>
                <div>
                    <div style="font-size:11px; color:var(--text-secondary); margin-bottom:2px;">触发条件</div>
                    ${condSelHtml}
                </div>
                <div style="grid-column: 1 / -1; background:#0f172a; border:1px solid #1e293b; padding:7px 10px; display:flex; flex-direction:column; gap:5px; margin-top:2px;">
                    <div style="display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:8px;">
                        <label style="display:flex; align-items:center; gap:7px; font-size:12px; font-weight:600; cursor:pointer;">
                            <input type="checkbox" ${s.sync_to_windows ? "checked" : ""} onchange="updateScheduleField(${idx}, 'sync_to_windows', this.checked); saveScheduleIdx(${idx});">
                            <span style="color:#38bdf8;">同步 Windows 任务计划</span>
                        </label>
                        <span style="font-size:11px; color:${s.sync_to_windows ? '#10b981' : 'var(--text-secondary)'};">
                            ${s.sync_to_windows ? '● 系统底层已托管' : '○ 仅应用内定时'}
                        </span>
                    </div>
                    ${s.sync_to_windows ? `
                        <label style="display:flex; align-items:center; gap:5px; cursor:pointer; font-size:11px; color:var(--text-secondary); padding-left:20px;">
                            <input type="checkbox" ${s.wake_to_run !== false ? "checked" : ""} onchange="updateScheduleField(${idx}, 'wake_to_run', this.checked); saveScheduleIdx(${idx});">
                            <span>睡眠/待机时唤醒电脑 (WakeToRun)</span>
                        </label>
                    ` : ''}
                </div>
            </div>
        </div>`;
    }).join("");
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
    try {
        const item = appState.config.schedules[idx];
        const res = await apiCall("/api/schedules", "POST", item);
        const winInfo = res?.windows_sync;
        if (item.sync_to_windows && item.enabled) {
            if (winInfo && winInfo.success) {
                showToast(`已保存计划并同步至 Windows 任务计划: ${item.name}`, "#10b981");
            } else if (winInfo && !winInfo.success) {
                showToast(`已保存计划，但系统任务同步提示: ${winInfo.error || '权限不足'}`, "#f59e0b");
            } else {
                showToast(`已保存计划并托管至系统底层: ${item.name}`, "#10b981");
            }
        } else {
            showToast(`已保存定时计划: ${item.name}`, "#10b981");
        }
        refreshState();
    } catch (e) {
        showToast("保存失败: " + e.message, "#ef4444");
    }
}

async function manuallyTriggerSchedule(schedId) {
    try {
        showToast("正在手动触发定时计划...", "#3b82f6");
        const res = await apiCall(`/api/schedules/${schedId}/trigger`, "POST");
        showToast(res.message || "已成功触发计划", "#10b981");
        refreshState();
    } catch (e) {
        showToast("触发计划失败: " + e.message, "#ef4444");
    }
}

async function syncScheduleToWindows(schedId) {
    try {
        showToast("正在同步注册至 Windows 任务计划程序...", "#3b82f6");
        const res = await apiCall(`/api/schedules/${schedId}/sync-windows`, "POST");
        if (res && res.success) {
            showToast(res.message || "已成功同步至 Windows 任务计划程序！", "#10b981");
            await refreshState();
        } else {
            showToast(res?.error || "同步 Windows 任务计划失败", "#ef4444");
        }
    } catch (e) {
        showToast("同步 Windows 任务计划失败: " + e.message, "#ef4444");
    }
}

async function unsyncScheduleFromWindows(schedId) {
    try {
        showToast("正在从 Windows 任务计划程序移除...", "#3b82f6");
        const res = await apiCall(`/api/schedules/${schedId}/unsync-windows`, "POST");
        if (res && res.success) {
            showToast(res.message || "已从 Windows 任务计划注销", "#10b981");
            await refreshState();
        } else {
            showToast(res?.error || "注销失败", "#ef4444");
        }
    } catch (e) {
        showToast("注销失败: " + e.message, "#ef4444");
    }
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
        weekdays: [0, 1, 2, 3, 4, 5, 6],
        post_action: "none",
        action_condition: "always",
        sync_to_windows: false,
        wake_to_run: true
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
    tbody.innerHTML = list.slice(0, 20).map(item => {
        let badge = `<span class="tag">${escapeHtml(item.status)}</span>`;
        if (item.status === "completed") badge = `<span class="tag tag-active">正常完成 (0)</span>`;
        else if (item.status === "running") badge = `<span class="tag tag-primary">运行中</span>`;
        else if (item.status === "stuck") badge = `<span class="tag tag-danger">卡死拦截</span>`;
        else if (item.status === "failed") badge = `<span class="tag tag-danger">异常 (${item.exit_code})</span>`;
        else if (item.status === "terminated") badge = `<span class="tag">手动终止</span>`;

        const runId = item.run_id || "";
        return `
        <tr>
            <td style="font-weight:600; cursor:pointer;" onclick="viewHistoryLog('${runId}')" title="点击查看终端留档日志">
                <span style="color:var(--text-primary); border-bottom:1px dashed var(--border-color);">${escapeHtml(item.tool_name)}</span>
            </td>
            <td>${escapeHtml(item.start_time)}</td>
            <td>${escapeHtml(item.end_time || "-")}</td>
            <td>${item.duration_seconds ? item.duration_seconds + "s" : "-"}</td>
            <td><code style="font-size:11.5px; color:var(--text-secondary); max-width:260px; display:inline-block; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; vertical-align:middle;" title="${escapeHtml(item.command_line)}">${escapeHtml(item.command_line)}</code></td>
            <td style="cursor:pointer;" onclick="viewHistoryLog('${runId}')" title="点击查看日志">${badge}</td>
            <td>
                <div style="display:flex; align-items:center; gap:5px;">
                    <button class="btn btn-sm" onclick="viewHistoryLog('${runId}')" title="查看本次运行的监控终端完整留档" style="padding:2px 8px; font-size:11px; height:24px; gap:4px;">
                        ${ICONS.fileText}
                        <span>查看日志</span>
                    </button>
                    <button class="btn-icon" onclick="openHistoryLogInEditor('${runId}')" title="使用系统记事本打开本地 .log 留档文件" style="width:24px; height:24px;">
                        ${ICONS.externalLink}
                    </button>
                </div>
            </td>
        </tr>`;
    }).join("");
}

let currentViewingRunId = "";
let currentViewingLogContent = "";

async function viewHistoryLog(runId) {
    if (!runId) {
        showToast("未找到运行记录标识", "#ef4444");
        return;
    }
    currentViewingRunId = runId;
    currentViewingLogContent = "";

    openModal("historyLogModal");
    const titleEl = document.getElementById("histLogTitle");
    const badgeEl = document.getElementById("histLogStatusBadge");
    const metaFileEl = document.getElementById("histLogMetaFile");
    const metaDurEl = document.getElementById("histLogMetaDuration");
    const contentEl = document.getElementById("histLogContent");

    if (titleEl) titleEl.textContent = "正在读取留档日志...";
    if (badgeEl) {
        badgeEl.textContent = "读取中";
        badgeEl.className = "tag";
    }
    if (metaFileEl) metaFileEl.textContent = "日志文件: 加载中...";
    if (metaDurEl) metaDurEl.textContent = "运行状态: 读取中...";
    if (contentEl) contentEl.textContent = "正在从磁盘加载历史监控终端日志...\n";

    try {
        const res = await apiCall(`/api/history/${runId}/log`);
        const item = res || {};
        currentViewingLogContent = item.content || "";

        if (titleEl) titleEl.textContent = `[${item.tool_name || '任务'}] 终端留档日志`;
        if (badgeEl) {
            badgeEl.textContent = item.status === "completed" ? "正常完成" : (item.status === "failed" ? "异常退出" : (item.status === "stuck" ? "卡死拦截" : item.status));
            badgeEl.className = `tag ${item.status === "completed" ? "tag-active" : (item.status === "failed" || item.status === "stuck" ? "tag-danger" : "")}`;
        }
        if (metaFileEl) metaFileEl.textContent = `留档文件: ${item.log_path || '未生成'}`;
        if (metaDurEl) metaDurEl.textContent = `运行耗时: ${item.duration_seconds || 0}s | 启动时间: ${item.start_time || '-'}`;
        if (contentEl) {
            contentEl.textContent = item.content || "(留档日志为空)";
            contentEl.scrollTop = contentEl.scrollHeight;
        }
    } catch (e) {
        if (contentEl) contentEl.textContent = `加载日志失败: ${e.message}`;
        showToast("加载日志失败: " + e.message, "#ef4444");
    }
}

async function openHistoryLogInEditor(runId) {
    const targetId = runId || currentViewingRunId;
    if (!targetId) return;
    try {
        const res = await apiCall(`/api/history/${targetId}/open-file`, "POST");
        showToast(res.message || "已在系统记事本中打开日志", "#10b981");
    } catch (e) {
        showToast("打开本地日志失败: " + e.message, "#ef4444");
    }
}

function copyCurrentHistoryLog() {
    if (!currentViewingLogContent) {
        showToast("暂无可复制的日志内容", "#f59e0b");
        return;
    }
    navigator.clipboard.writeText(currentViewingLogContent).then(() => {
        showToast("已成功复制全部留档日志到剪贴板", "#10b981");
    }).catch(e => {
        showToast("复制失败: " + e.message, "#ef4444");
    });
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

function getGameFallbackIconHtml(game, isTab = false) {
    const iconKey = (game?.icon_key || "").toLowerCase();
    const name = (game?.name || "").toLowerCase();
    const imgClass = isTab ? "game-tab-icon" : "game-active-avatar";
    const size = isTab ? "18px" : "34px";
    const radius = isTab ? "2px" : "6px";

    if (iconKey === "fgo" || name.includes("fgo") || name.includes("冠位指定")) {
        return `<img class="${imgClass}" style="width:${size}; height:${size}; object-fit:contain; border-radius:${radius}; flex-shrink:0;" src="/static/assets/fgo.ico" alt="FGO" onerror="this.style.display='none'">`;
    }
    if (iconKey === "zzz" || name.includes("zzz") || name.includes("绝区零")) {
        return `<img class="${imgClass}" style="width:${size}; height:${size}; object-fit:contain; border-radius:${radius}; flex-shrink:0;" src="/static/assets/zzz.ico" alt="ZZZ" onerror="this.style.display='none'">`;
    }
    if (iconKey === "bb" || name.includes("bbchannel") || name.includes("bb")) {
        return `<img class="${imgClass}" style="width:${size}; height:${size}; object-fit:contain; border-radius:${radius}; flex-shrink:0;" src="/static/assets/bb.png" alt="BB" onerror="this.style.display='none'">`;
    }
    return `<div class="${imgClass}" style="width:${size}; height:${size}; display:flex; align-items:center; justify-content:center; color:var(--text-secondary); background:rgba(255,255,255,0.04); border:1px solid var(--border-subtle); border-radius:${radius}; flex-shrink:0;">${ICONS.sliders}</div>`;
}

function onGameExeIconError(imgEl, gameId, isTab) {
    if (!imgEl || !imgEl.parentNode) return;
    const game = (appState.config?.games || []).find(g => g.id === gameId) || null;
    const wrapper = document.createElement("div");
    wrapper.innerHTML = getGameFallbackIconHtml(game, isTab);
    if (wrapper.firstElementChild) {
        imgEl.replaceWith(wrapper.firstElementChild);
    }
}

function getGameIconHtml(game, isTab = false) {
    const execPath = (game?.game_exec_path || "").trim();
    if (execPath) {
        const imgClass = isTab ? "game-tab-icon" : "game-active-avatar";
        const size = isTab ? "18px" : "34px";
        const radius = isTab ? "2px" : "6px";
        const iconSize = isTab ? 32 : 64;
        const iconUrl = `/api/games/icon?path=${encodeURIComponent(execPath)}&size=${iconSize}`;
        const safeId = escapeHtml(game?.id || "");
        return `<img class="${imgClass}" style="width:${size}; height:${size}; object-fit:contain; border-radius:${radius}; flex-shrink:0;" src="${iconUrl}" alt="${escapeHtml(game?.name || '')}" onerror="onGameExeIconError(this, '${safeId}', ${Boolean(isTab)})">`;
    }
    return getGameFallbackIconHtml(game, isTab);
}

const POLICY_PRESET_ITEMS = [
    {
        key: "standard",
        name: "标准闭环",
        tag: "推荐",
        color: "var(--c-primary)",
        desc: "启动拉游戏，结束后全关"
    },
    {
        key: "pipeline",
        name: "流水线",
        tag: "保模拟器",
        color: "var(--c-active)",
        desc: "启动拉游戏，完成仅关客户端"
    },
    {
        key: "keep_alive",
        name: "保活调试",
        tag: "不自动开关",
        color: "#f59e0b",
        desc: "不自动拉起或关闭游戏"
    },
    {
        key: "custom",
        name: "自定义",
        tag: "自由配置",
        color: "#ec4899",
        desc: "按下方起停条件执行"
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

document.addEventListener("click", (e) => {
    if (!e.target.closest(".custom-policy-dropdown")) {
        document.querySelectorAll(".custom-policy-dropdown.open").forEach(el => el.classList.remove("open"));
    }
});

function getEffectiveGamePolicyMeta(game) {
    const curPolicy = game?.process_policy || "standard";
    const isCustom = curPolicy === "custom";
    const custom = isCustom ? (game.policy_custom_config || {}) : {};
    const successMap = { close_emulator: "close_all", close_game: "close_game_only" };
    const failMap = { terminate_all: "kill_all" };

    let defPre = true;
    let defSuccess = "close_all";
    let defFail = "kill_all";
    if (curPolicy === "pipeline") {
        defSuccess = "close_game_only";
    } else if (curPolicy === "keep_alive") {
        defPre = false;
        defSuccess = "keep_alive";
        defFail = "keep_alive";
    }

    const rawS = custom.post_on_success || custom.post_action_success;
    const rawF = custom.post_on_failure || custom.post_action_failure;
    return {
        policyKey: curPolicy,
        preStart: custom.pre_start_emulator !== undefined ? Boolean(custom.pre_start_emulator) : defPre,
        preKill: Boolean(custom.pre_kill_stale),
        preWait: custom.pre_wait_sec !== undefined ? custom.pre_wait_sec : 15,
        preCmd: custom.pre_launch_cmd || "",
        postSuccess: successMap[rawS] || rawS || defSuccess,
        postFail: failMap[rawF] || rawF || defFail,
        postDelay: custom.post_delay_sec !== undefined ? custom.post_delay_sec : 3,
        procs: (custom.extra_kill_processes && custom.extra_kill_processes.length > 0)
            ? custom.extra_kill_processes
            : (game?.game_process_names || [])
    };
}

function renderPolicySelectorHtml(game) {
    const curPolicy = game.process_policy || "standard";
    const activePreset = POLICY_PRESET_ITEMS.find(p => p.key === curPolicy) || POLICY_PRESET_ITEMS[0];
    const isTriggerOpen = Boolean(triggerPanelOpenMap[game.id]);

    return `
    <div class="policy-control-bar">
        <div class="policy-bar-left">
            <span class="policy-bar-label">游戏环境策略:</span>
            <div class="custom-policy-dropdown" id="policyDropdown_${game.id}">
                <div class="custom-dropdown-trigger" onclick="togglePolicyDropdown('${game.id}', event)" title="选择游戏进程策略">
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
            <button class="btn btn-sm ${isTriggerOpen ? 'btn-primary' : ''}" style="height:30px; font-size:12px;" onclick="toggleTriggerRulesPanel('${game.id}')" title="展开或编辑具体起停条件">
                ${ICONS.sliders}
                <span>${isTriggerOpen ? '收起规则' : '起停规则'}</span>
            </button>
        </div>
    </div>
    ${isTriggerOpen ? renderTriggerRulesPanelHtml(game) : ''}`;
}

function renderTriggerRulesPanelHtml(game) {
    const meta = getEffectiveGamePolicyMeta(game);
    const procsStr = (meta.procs || []).join(", ");

    return `
    <div class="trigger-rules-panel">
        <div style="display:flex; align-items:center; justify-content:space-between; border-bottom:1px solid rgba(255,255,255,0.06); padding-bottom:6px;">
            <div style="font-size:12.5px; font-weight:700; color:var(--text-primary); display:flex; align-items:center; gap:6px;">
                ${ICONS.sliders}
                <span>游戏起停规则</span>
            </div>
            <div style="font-size:11px; color:var(--text-secondary);">仅管游戏/模拟器；脚本重试与看门狗在下方脚本卡配置</div>
        </div>

        <div class="trigger-rules-grid">
            <div class="trigger-rule-box">
                <div class="trigger-rule-box-title">
                    <svg class="icon icon-sm" viewBox="0 0 24 24"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>
                    <span>启动前 (Pre-Run)</span>
                </div>
                <div class="trigger-rule-item">
                    <label style="display:flex; align-items:center; gap:6px; cursor:pointer; color:var(--text-primary); font-size:12px;">
                        <input type="checkbox" id="chk_pre_start_${game.id}" ${meta.preStart ? 'checked' : ''}>
                        <span>拉起模拟器与游戏</span>
                    </label>
                </div>
                <div class="trigger-rule-item">
                    <label style="display:flex; align-items:center; gap:6px; cursor:pointer; color:var(--text-primary); font-size:12px;">
                        <input type="checkbox" id="chk_pre_kill_${game.id}" ${meta.preKill ? 'checked' : ''}>
                        <span>启动前清理旧残留进程</span>
                    </label>
                </div>
                <div class="trigger-rule-item" style="display:grid; grid-template-columns: 110px 1fr; align-items:center; gap:8px;">
                    <label>就绪缓冲(秒):</label>
                    <input type="number" id="input_pre_wait_${game.id}" class="input" style="height:26px; font-size:11.5px;" value="${meta.preWait}" min="3" max="180">
                </div>
                <div class="trigger-rule-item">
                    <label>前置命令 (可选):</label>
                    <input id="input_pre_cmd_${game.id}" class="input" style="height:26px; font-size:11.5px;" value="${escapeHtml(meta.preCmd)}" placeholder="如前置初始化命令">
                </div>
            </div>

            <div class="trigger-rule-box">
                <div class="trigger-rule-box-title">
                    <svg class="icon icon-sm" viewBox="0 0 24 24"><rect x="6" y="6" width="12" height="12" rx="1"></rect></svg>
                    <span>终态清理 (Post-Run)</span>
                </div>

                <div class="trigger-rule-item">
                    <label>最终成功:</label>
                    <div class="tactical-pill-group cols-3" id="group_post_success_${game.id}" data-val="${meta.postSuccess}">
                        <button type="button" class="tactical-pill ${meta.postSuccess === 'close_all' ? 'active' : ''}" data-val="close_all" onclick="selectTacticalPill('group_post_success_${game.id}', 'close_all')">全关</button>
                        <button type="button" class="tactical-pill ${meta.postSuccess === 'close_game_only' ? 'active' : ''}" data-val="close_game_only" onclick="selectTacticalPill('group_post_success_${game.id}', 'close_game_only')">仅关游戏</button>
                        <button type="button" class="tactical-pill ${meta.postSuccess === 'keep_alive' ? 'active' : ''}" data-val="keep_alive" onclick="selectTacticalPill('group_post_success_${game.id}', 'keep_alive')">保持运行</button>
                    </div>
                </div>

                <div class="trigger-rule-item">
                    <label>最终失败/卡死 (重试耗尽后):</label>
                    <div class="tactical-pill-group" id="group_post_fail_${game.id}" data-val="${meta.postFail}">
                        <button type="button" class="tactical-pill ${meta.postFail === 'kill_all' ? 'active' : ''}" data-val="kill_all" onclick="selectTacticalPill('group_post_fail_${game.id}', 'kill_all')">全杀释放</button>
                        <button type="button" class="tactical-pill ${meta.postFail === 'keep_alive' ? 'active' : ''}" data-val="keep_alive" onclick="selectTacticalPill('group_post_fail_${game.id}', 'keep_alive')">保持现场</button>
                    </div>
                </div>

                <div class="trigger-rule-item" style="display:grid; grid-template-columns: 110px 1fr; align-items:center; gap:8px;">
                    <label>关前等待(秒):</label>
                    <input type="number" id="input_post_delay_${game.id}" class="input" style="height:26px; font-size:11.5px;" value="${meta.postDelay}" min="0" max="60">
                </div>
                <div class="trigger-rule-item">
                    <label>受控进程 (逗号分隔):</label>
                    <input id="input_post_procs_${game.id}" class="input" style="height:26px; font-size:11.5px;" value="${escapeHtml(procsStr)}" placeholder="如 dnplayer.exe, ZenlessZoneZero.exe">
                </div>
            </div>
        </div>

        <div style="display:flex; justify-content:flex-end; gap:8px; padding-top:6px; border-top:1px solid rgba(255,255,255,0.06);">
            <button class="btn btn-sm" onclick="toggleTriggerRulesPanel('${game.id}')">收起</button>
            <button class="btn btn-sm btn-primary" onclick="saveCustomTriggerRules('${game.id}')">
                ${ICONS.save}
                <span>保存游戏规则</span>
            </button>
        </div>
    </div>`;
}

async function saveCustomTriggerRules(gameId) {
    const game = (appState.config.games || []).find(g => g.id === gameId);
    if (!game) return;

    const preStart = document.getElementById(`chk_pre_start_${gameId}`)?.checked ?? true;
    const preKill = document.getElementById(`chk_pre_kill_${gameId}`)?.checked ?? false;
    const preWait = parseInt(document.getElementById(`input_pre_wait_${gameId}`)?.value || "15", 10);
    const preCmd = document.getElementById(`input_pre_cmd_${gameId}`)?.value.trim() || "";

    const postSuccess = document.getElementById(`group_post_success_${gameId}`)?.getAttribute("data-val") || "close_all";
    const postFail = document.getElementById(`group_post_fail_${gameId}`)?.getAttribute("data-val") || "kill_all";
    const postDelay = parseInt(document.getElementById(`input_post_delay_${gameId}`)?.value || "3", 10);
    const procsRaw = document.getElementById(`input_post_procs_${gameId}`)?.value.trim() || "";
    const procsList = procsRaw ? procsRaw.split(/[,，\s]+/).filter(Boolean) : [];

    game.process_policy = "custom";
    game.policy_custom_config = {
        pre_start_emulator: preStart,
        pre_kill_stale: preKill,
        pre_wait_sec: isNaN(preWait) ? 15 : preWait,
        pre_launch_cmd: preCmd,
        post_on_success: postSuccess,
        post_on_failure: postFail,
        post_delay_sec: isNaN(postDelay) ? 3 : postDelay,
        extra_kill_processes: procsList
    };
    if (procsList.length > 0) {
        game.game_process_names = procsList;
    }

    try {
        await apiCall("/api/games", "POST", game);

        const tools = (appState.config.tools || []).filter(t => t.game_id === gameId);
        for (const tool of tools) {
            tool.process_policy = "custom";
            tool.auto_start_emulator = preStart;
            tool.close_emulator_after = (postSuccess === "close_all");
            await apiCall("/api/tools", "POST", tool);
        }

        showToast("已保存游戏起停规则", "#10b981");
        await refreshState();
    } catch (e) {
        showToast("保存失败: " + e.message, "#ef4444");
    }
}

async function switchGamePolicy(gameId, policyKey) {
    const games = appState.config.games || [];
    const game = games.find(g => g.id === gameId);
    if (!game) return;

    game.process_policy = policyKey;
    if (policyKey !== "custom") {
        // 切换预设时同步重置 custom_config，杜绝旧配置暗中覆盖
        let preStart = true, postSuccess = "close_all", postFail = "kill_all";
        if (policyKey === "pipeline") {
            postSuccess = "close_game_only";
        } else if (policyKey === "keep_alive") {
            preStart = false;
            postSuccess = "keep_alive";
            postFail = "keep_alive";
        }
        game.policy_custom_config = {
            pre_start_emulator: preStart,
            pre_kill_stale: false,
            pre_wait_sec: 15,
            pre_launch_cmd: "",
            post_on_success: postSuccess,
            post_on_failure: postFail,
            post_delay_sec: 3,
            extra_kill_processes: game.game_process_names || []
        };
    }

    try {
        await apiCall("/api/games", "POST", game);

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
            }
            await apiCall("/api/tools", "POST", tool);
        }

        const preset = POLICY_PRESET_ITEMS.find(p => p.key === policyKey);
        showToast(`已切换为【${preset ? preset.name : policyKey}】`, "#10b981");
        await refreshState();
    } catch (e) {
        showToast("切换策略失败: " + e.message, "#ef4444");
    }
}

function buildEffectiveRuleSummary(tool, game) {
    const meta = getEffectiveGamePolicyMeta(game);
    const wd = tool.watchdog || {};
    const wdOn = wd.enabled !== false;
    const retries = Number(wd.max_retries ?? 1);
    const retryAct = wd.on_retry_game_action || "keep_game";
    const queueAct = wd.on_stuck_policy === "retry_task" ? "terminate_and_next" : (wd.on_stuck_policy || "terminate_and_next");

    const preTxt = meta.preStart ? "拉起游戏" : "沿用现场";
    const succMap = { close_all: "全关游戏", close_game_only: "仅关客户端", keep_alive: "保持游戏" };
    const failMap = { kill_all: "全杀游戏", keep_alive: "保持现场" };
    const qMap = { terminate_and_next: "继续下一步", abort_queue: "中止序列", ignore: "仅告警忽略" };

    if (!wdOn) {
        return `启动: ${preTxt} → 无看门狗 → 成功: ${succMap[meta.postSuccess] || "全关"}`;
    }
    if (queueAct === "ignore") {
        return `启动: ${preTxt} → 卡死(${wd.max_duration_minutes || 45}m/${wd.log_idle_minutes || 10}m): 仅告警不强杀`;
    }
    const retryTxt = retries > 0
        ? `重试${retries}次(${retryAct === "restart_game" ? "重启游戏+脚本" : "保游戏重跑脚本"})`
        : "不重试";
    return `启动: ${preTxt} → 异常: ${retryTxt} → 最终: 成功[${succMap[meta.postSuccess]}] / 失败[${failMap[meta.postFail]}, ${qMap[queueAct]}]`;
}

function renderSingleToolCardHtml(tool) {
    const runningMap = appState.running_tools || {};

    const activeGame = (appState.config.games || []).find(g => g.id === tool.game_id) || null;
    const isRunning = Boolean(runningMap[tool.id]);
    const up = tool.update || {};
    const cardId = `tool_card_${tool.id}`;
    const cardCollapsed = isCollapsed(cardId, false);

    const paramsSubId = `sub_tool_params_${tool.id}`;
    const paramsCollapsed = isCollapsed(paramsSubId, false);

    const wdSubId = `sub_tool_wd_${tool.id}`;
    const wdCollapsed = isCollapsed(wdSubId, true);

    const pathsSubId = `sub_tool_paths_${tool.id}`;
    const pathsCollapsed = isCollapsed(pathsSubId, true);

    const metaSubId = `sub_tool_meta_${tool.id}`;
    const metaCollapsed = isCollapsed(metaSubId, true);

    const updateSubId = `sub_tool_update_${tool.id}`;
    const updateCollapsed = isCollapsed(updateSubId, true);

    const wd = tool.watchdog || {};
    const wdEnabled = wd.enabled !== undefined ? wd.enabled : true;
    const wdMax = wd.max_duration_minutes || 45;
    const wdIdle = wd.log_idle_minutes || 10;
    const wdMinRt = wd.min_runtime_seconds !== undefined ? wd.min_runtime_seconds : 5;
    const wdRetries = wd.max_retries !== undefined ? wd.max_retries : 1;
    const wdRetryGame = wd.on_retry_game_action || "keep_game";
    const wdMonGame = wd.monitor_game_process !== undefined ? wd.monitor_game_process : true;
    const wdLogEv = wd.enable_log_events !== undefined ? wd.enable_log_events : true;
    const wdBlockMode = wd.block_action_mode || "soft_alert";
    const wdRestartGrace = wd.game_restart_grace_seconds !== undefined ? wd.game_restart_grace_seconds : 90;
    const wdResident = Boolean(wd.resident_mode);
    const wdGameExitDone = Boolean(wd.treat_game_exit_as_done);
    const wdBlockedKws = (wd.log_blocked_keywords || []).join(", ");
    const wdPolicy = wd.on_stuck_policy === "retry_task" ? "terminate_and_next" : (wd.on_stuck_policy || "terminate_and_next");

    const activeAdapterId = tool.adapter_id || "generic";
    const adapterDisplayName = getAdapterDisplayName(activeAdapterId);
    const adapterBadgeHtml = `<span class="tag ${activeAdapterId === 'generic' ? '' : 'tag-primary'}">${escapeHtml(adapterDisplayName)}</span>`;

    const gameOptions = [
        { value: "", label: "未归类" },
        ...(appState.config.games || []).map(g => ({ value: g.id, label: g.name }))
    ];

    const gameSelectHtml = renderGabSelectHtml(`tool_game_id_${tool.id}`, gameOptions, tool.game_id || "", (val) => onToolGameChange(tool.id, val), "width:100%;", "compact");
    const summaryText = buildEffectiveRuleSummary(tool, activeGame);

    return `
    <div id="${cardId}" class="collapsible-card ${cardCollapsed ? 'is-collapsed' : ''}" oncontextmenu="showToolContextMenu(event, '${tool.id}')" style="border-color:${isRunning ? 'var(--c-active)' : 'var(--border-subtle)'}; background:var(--bg-surface);">
        <div class="collapsible-header" onclick="toggleCollapsible('${cardId}')">
            <div class="collapsible-title">
                ${ICONS.chevron}
                ${getToolAvatarHtml(tool)}
                <div style="min-width:0;">
                    <div style="display:flex; align-items:center; gap:7px; flex-wrap:wrap;">
                        <span style="font-size:13.5px; font-weight:700;">${escapeHtml(tool.name)}</span>
                        ${adapterBadgeHtml}
                        ${isRunning ? `<span class="tag tag-active">运行中</span>` : ""}
                    </div>
                    <div style="font-size:11.5px; color:var(--text-secondary); font-weight:400; margin-top:2px;">
                        版本 <code id="tool_header_ver_${tool.id}">${escapeHtml(up.current_version || "未知")}</code> · ${tool.root_dir ? "已绑定" : "未绑定"}
                    </div>
                </div>
            </div>
            <div class="collapsible-actions tool-card-actions" onclick="event.stopPropagation()">
                ${!isRunning ? `
                    <button class="btn-icon primary tool-action-icon" onclick="runSingleTool('${tool.id}', false, false)" title="运行脚本" aria-label="运行脚本">${ICONS.play}</button>
                    <button class="btn-icon tool-action-icon" onclick="runSingleTool('${tool.id}', false, true)" title="模拟演练（仅预览启动命令）" aria-label="模拟演练">${ICONS.flask}</button>
                ` : `
                    <button class="btn-icon danger-active tool-action-icon" onclick="stopSingleTool('${tool.id}')" title="终止正在运行的脚本" aria-label="终止脚本">${ICONS.stop}</button>
                `}
                <button class="btn-icon tool-action-icon" onclick="launchToolGuiOnly('${tool.id}')" title="启动客户端 (GUI)" aria-label="启动客户端">${ICONS.window}</button>
                <button class="btn-icon tool-action-icon" onclick="openAdapterSettings('${tool.id}')" title="适配器设置与目录探测" aria-label="适配器设置">${ICONS.sliders}</button>
                ${(tool.web_ui_start_cmd || "").trim() ? `
                    <button class="btn-icon tool-action-icon" onclick="startAndOpenToolWebService('${tool.id}')" title="一键启动独立 Web 服务并在 GAB 内嵌打开" aria-label="启动 Web 服务">${ICONS.zap}</button>
                ` : ""}
                ${(tool.web_ui_url || "").trim() ? `
                    <button class="btn-icon tool-action-icon" onclick="openToolWebUiInGab('${tool.id}')" title="在 GAB 内嵌打开 WebUI (BETA)" aria-label="打开 WebUI">${ICONS.externalLink}</button>
                ` : ""}
                <span class="tool-header-divider"></span>
                <button class="btn-icon tool-action-icon" onclick="cloneToolConfig('${tool.id}')" title="复制脚本流程 (生成副本)" aria-label="复制脚本">${ICONS.copy}</button>
                <button class="btn-icon danger tool-action-icon" onclick="deleteTool('${tool.id}')" title="移除脚本" aria-label="移除脚本">${ICONS.trash}</button>
            </div>
        </div>

        <div class="collapsible-body" style="display:flex; flex-direction:column; gap:10px;">
            <div class="policy-summary-strip" id="tool_rule_summary_${tool.id}">
                <b>生效链路:</b>
                <span>${escapeHtml(summaryText)}</span>
            </div>

            <!-- 板块 1：启动参数 -->
            <div id="${paramsSubId}" class="collapsible-sub ${paramsCollapsed ? 'is-collapsed' : ''}">
                <div class="collapsible-sub-header" onclick="toggleCollapsible('${paramsSubId}')">
                    <div style="display:flex; align-items:center; gap:6px;">
                        ${ICONS.chevron}
                        ${ICONS.sliders}
                        <span>启动参数</span>
                    </div>
                    <span class="tag tag-primary">CLI</span>
                </div>
                <div class="collapsible-sub-body" style="display:flex; flex-direction:column; gap:10px;">
                    <div>
                        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:4px; flex-wrap:wrap; gap:4px;">
                            <label style="font-size:11.5px; font-weight:700; color:var(--text-primary); margin-bottom:0;">命令行参数</label>
                            <div id="tool_cli_presets_${tool.id}" style="display:flex; gap:4px; flex-wrap:wrap;"></div>
                        </div>
                        <input id="tool_cli_args_${tool.id}" class="input" style="height:29px; font-size:12px; font-family:monospace;" value="${escapeHtml(tool.cli_args || '')}" oninput="syncCheckboxesFromInput('${tool.id}')" placeholder="留空或填写脚本启动参数">
                    </div>

                    <div>
                        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:5px;">
                            <div style="font-size:11.5px; font-weight:600; color:var(--text-secondary);">参数对照表</div>
                            <button type="button" class="btn btn-sm" style="font-size:11px; padding:1px 6px; height:21px;" onclick="refreshCliOptionsForTool('${tool.id}')">刷新</button>
                        </div>
                        <div id="tool_cli_checklist_${tool.id}" class="cli-options-checklist">
                            <div style="color:var(--text-secondary); font-size:11px; padding:6px;">载入中...</div>
                        </div>
                    </div>
                </div>
            </div>

            <!-- 板块 2：看门狗与自愈 (Watchdog) -->
            <div id="${wdSubId}" class="collapsible-sub ${wdCollapsed ? 'is-collapsed' : ''}">
                <div class="collapsible-sub-header" onclick="toggleCollapsible('${wdSubId}')">
                    <div style="display:flex; align-items:center; gap:6px;">
                        ${ICONS.chevron}
                        <svg class="icon icon-sm" viewBox="0 0 24 24"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path></svg>
                        <span>监控与自愈 (Watchdog)</span>
                    </div>
                    <span id="wd_badge_${tool.id}" class="tag ${wdEnabled ? 'tag-active' : ''}">${wdEnabled ? `${wdMax}m/${wdIdle}m · 重试${wdRetries}次` : '未启用'}</span>
                </div>
                <div class="collapsible-sub-body" style="display:flex; flex-direction:column; gap:8px;">
                    <!-- 顶层主控条 -->
                    <div class="wd-master-bar">
                        <label class="wd-master-switch">
                            <input type="checkbox" id="tool_wd_enabled_${tool.id}" ${wdEnabled ? 'checked' : ''} onchange="onWatchdogMasterToggle('${tool.id}')">
                            <span>启用监控与自愈</span>
                        </label>
                        <span id="wd_master_hint_${tool.id}" class="wd-master-hint">${wdEnabled ? '全天候守护运行中' : '已停用，脚本不受限运行'}</span>
                    </div>

                    <!-- 监控与自愈三阶段闭环 (留白呼吸感，去嵌套，适度圆角) -->
                    <div id="wd_sections_${tool.id}" class="wd-sections-container ${wdEnabled ? '' : 'is-disabled'}">
                        <!-- 阶段 1：监控采集 (MONITOR) -->
                        <div class="wd-section-card">
                            <div class="wd-section-header">
                                <span class="wd-section-title"><span class="badge-num">01</span> 监控采集</span>
                                <span class="wd-field-unit">输入源</span>
                            </div>
                            <div class="wd-grid-2">
                                <div class="wd-mode-card">
                                    <label class="wd-switch-inline">
                                        <input type="checkbox" id="tool_wd_mon_game_${tool.id}" ${wdMonGame ? 'checked' : ''} onchange="onWatchdogMonGameToggle('${tool.id}')">
                                        <span>游戏进程存活感知</span>
                                    </label>
                                </div>
                                <div class="wd-mode-card">
                                    <label class="wd-switch-inline">
                                        <input type="checkbox" id="tool_wd_log_ev_${tool.id}" ${wdLogEv ? 'checked' : ''} onchange="onWatchdogLogEvToggle('${tool.id}')">
                                        <span>终端与日志事件监听</span>
                                    </label>
                                </div>
                            </div>
                        </div>

                        <!-- 阶段 2：判定规则 (JUDGE) -->
                        <div class="wd-section-card">
                            <div class="wd-section-header">
                                <span class="wd-section-title"><span class="badge-num">02</span> 判定规则</span>
                                <span class="wd-field-unit">匹配状态结论</span>
                            </div>

                            <!-- 异常卡死判定部分 -->
                            <div style="display:flex; flex-direction:column; gap:10px;">
                                <div class="wd-section-lead red">● 异常与卡死判定 (命中任一即判定卡死)</div>
                                <div class="wd-grid-3">
                                    <div>
                                        <label class="wd-field-label"><span>总运行超时</span><span class="wd-field-unit">分</span></label>
                                        <input type="number" id="tool_wd_max_${tool.id}" class="input" style="height:28px; font-size:12px; border-radius:4px;" value="${wdMax}" min="1" max="360" oninput="refreshToolSummaryLive('${tool.id}')">
                                    </div>
                                    <div>
                                        <label class="wd-field-label"><span>静默停滞</span><span class="wd-field-unit">分</span></label>
                                        <input type="number" id="tool_wd_idle_${tool.id}" class="input" style="height:28px; font-size:12px; border-radius:4px;" value="${wdIdle}" min="1" max="120" oninput="refreshToolSummaryLive('${tool.id}')">
                                    </div>
                                    <div>
                                        <label class="wd-field-label"><span>启动闪退</span><span class="wd-field-unit">秒(0关)</span></label>
                                        <input type="number" id="tool_wd_min_rt_${tool.id}" class="input" style="height:28px; font-size:12px; border-radius:4px;" value="${wdMinRt}" min="0" max="60">
                                    </div>
                                </div>

                                <div class="wd-grid-2" style="align-items:flex-end;">
                                    <div id="wrap_wd_liveness_${tool.id}" style="${wdMonGame ? '' : 'opacity:0.35; pointer-events:none;'}">
                                        <label class="wd-field-label"><span>重启允许宽限</span><span class="wd-field-unit">秒</span></label>
                                        <input type="number" id="tool_wd_restart_grace_${tool.id}" class="input" style="height:28px; font-size:12px; border-radius:4px;" value="${wdRestartGrace}" min="15" max="300" ${wdMonGame ? '' : 'disabled'}>
                                    </div>
                                    <div id="wrap_wd_semantic_mode_${tool.id}" style="${wdLogEv ? '' : 'opacity:0.35; pointer-events:none;'}">
                                        <label class="wd-field-label"><span>阻塞处置模式</span></label>
                                        <div class="tactical-pill-group" id="group_wd_block_mode_${tool.id}" data-val="${wdBlockMode}">
                                            <button type="button" class="tactical-pill ${wdBlockMode === 'idle_confirm' ? 'active' : ''}" data-val="idle_confirm" onclick="selectTacticalPill('group_wd_block_mode_${tool.id}', 'idle_confirm');">停滞12秒介入</button>
                                            <button type="button" class="tactical-pill ${wdBlockMode === 'soft_alert' ? 'active' : ''}" data-val="soft_alert" onclick="selectTacticalPill('group_wd_block_mode_${tool.id}', 'soft_alert');">仅事后告警</button>
                                        </div>
                                    </div>
                                </div>

                                <div id="wrap_wd_semantic_${tool.id}" style="${wdLogEv ? '' : 'opacity:0.35; pointer-events:none;'}">
                                    <label class="wd-field-label"><span>阻塞关键词</span><span class="wd-field-unit">逗号分隔</span></label>
                                    <input id="tool_wd_blocked_kws_${tool.id}" class="input" style="height:28px; font-size:12px; border-radius:4px;" value="${escapeHtml(wdBlockedKws)}" placeholder="连接已断开, 账号被顶下线, 致命错误" ${wdLogEv ? '' : 'disabled'}>
                                </div>
                            </div>

                            <div class="wd-row-divider"></div>

                            <!-- 顺利完成判定部分 -->
                            <div style="display:flex; flex-direction:column; gap:8px;">
                                <div class="wd-section-lead green">● 顺利完成判定</div>
                                <div class="wd-grid-2">
                                    <div class="wd-mode-card" id="wrap_wd_game_exit_done_${tool.id}" style="${wdMonGame ? '' : 'opacity:0.35; pointer-events:none;'}">
                                        <label class="wd-switch-inline">
                                            <input type="checkbox" id="tool_wd_game_exit_done_${tool.id}" ${wdGameExitDone ? 'checked' : ''} ${wdMonGame ? '' : 'disabled'}>
                                            <span>黑盒完结：游戏退出且脚本静默即完成</span>
                                        </label>
                                    </div>
                                    <div class="wd-mode-card" style="color:#64748b; font-size:11.5px;">
                                        <span>日志输出完成信号 (All tasks completed / 退出码0)</span>
                                    </div>
                                </div>
                            </div>
                        </div>

                        <!-- 阶段 3：响应动作 (ACTION) -->
                        <div class="wd-section-card">
                            <div class="wd-section-header">
                                <span class="wd-section-title"><span class="badge-num">03</span> 响应动作</span>
                                <span class="wd-field-unit">处置与调度</span>
                            </div>

                            <!-- 卡死处置动作 -->
                            <div style="display:flex; flex-direction:column; gap:10px;">
                                <div class="wd-section-lead red">● 异常卡死时处置</div>
                                <div class="wd-grid-2">
                                    <div>
                                        <label class="wd-field-label"><span>自动重试次数</span><span class="wd-field-unit">0~5次 (0不重试)</span></label>
                                        <input type="number" id="tool_wd_retries_${tool.id}" class="input" style="height:28px; font-size:12px; border-radius:4px;" value="${wdRetries}" min="0" max="5" oninput="onWatchdogRetriesChange('${tool.id}'); refreshToolSummaryLive('${tool.id}');">
                                    </div>
                                    <div>
                                        <label class="wd-field-label"><span>重试环境处置</span><span id="hint_wd_retry_${tool.id}" class="wd-field-unit" style="color:${wdRetries > 0 ? '#10b981' : '#64748b'}">${wdRetries > 0 ? '生效中' : '重试=0时不生效'}</span></label>
                                        <div class="tactical-pill-group ${wdRetries > 0 ? '' : 'is-disabled'}" id="group_wd_retry_game_${tool.id}" data-val="${wdRetryGame}">
                                            <button type="button" class="tactical-pill ${wdRetryGame === 'keep_game' ? 'active' : ''}" data-val="keep_game" onclick="selectTacticalPill('group_wd_retry_game_${tool.id}', 'keep_game'); refreshToolSummaryLive('${tool.id}');">保持游戏</button>
                                            <button type="button" class="tactical-pill ${wdRetryGame === 'restart_game' ? 'active' : ''}" data-val="restart_game" onclick="selectTacticalPill('group_wd_retry_game_${tool.id}', 'restart_game'); refreshToolSummaryLive('${tool.id}');">重启游戏与脚本</button>
                                        </div>
                                    </div>
                                </div>

                                <div>
                                    <label class="wd-field-label"><span>重试耗尽后队列动作</span></label>
                                    <div class="tactical-pill-group cols-3" id="group_wd_policy_${tool.id}" data-val="${wdPolicy}">
                                        <button type="button" class="tactical-pill ${wdPolicy === 'terminate_and_next' ? 'active' : ''}" data-val="terminate_and_next" onclick="selectTacticalPill('group_wd_policy_${tool.id}', 'terminate_and_next'); refreshToolSummaryLive('${tool.id}');">继续下一步</button>
                                        <button type="button" class="tactical-pill ${wdPolicy === 'abort_queue' ? 'active' : ''}" data-val="abort_queue" onclick="selectTacticalPill('group_wd_policy_${tool.id}', 'abort_queue'); refreshToolSummaryLive('${tool.id}');">中止整条序列</button>
                                        <button type="button" class="tactical-pill ${wdPolicy === 'ignore' ? 'active' : ''}" data-val="ignore" onclick="selectTacticalPill('group_wd_policy_${tool.id}', 'ignore'); refreshToolSummaryLive('${tool.id}');">仅记录忽略</button>
                                    </div>
                                </div>
                            </div>

                            <div class="wd-row-divider"></div>

                            <!-- 顺利完成动作 -->
                            <div style="display:flex; flex-direction:column; gap:6px;">
                                <div class="wd-section-lead green">● 顺利完成时收尾</div>
                                <div class="wd-mode-card">
                                    <label class="wd-switch-inline">
                                        <input type="checkbox" id="tool_wd_resident_${tool.id}" ${wdResident ? 'checked' : ''}>
                                        <span>常驻保留窗口 (完成后不退出进程，保留界面供人工操作)</span>
                                    </label>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            </div>

            <!-- 板块 3：路径设置 -->
            <div id="${pathsSubId}" class="collapsible-sub ${pathsCollapsed ? 'is-collapsed' : ''}">
                <div class="collapsible-sub-header" onclick="toggleCollapsible('${pathsSubId}')">
                    <div style="display:flex; align-items:center; gap:6px;">
                        ${ICONS.chevron}
                        ${ICONS.folder}
                        <span>路径设置</span>
                    </div>
                    <span class="tag">${tool.root_dir ? "已绑定" : "未绑定"}</span>
                </div>
                <div class="collapsible-sub-body" style="display:flex; flex-direction:column; gap:10px;">
                    <div>
                        <label style="font-size:11.5px; color:var(--text-secondary); margin-bottom:3px; display:block;">安装根目录</label>
                        <div class="input-group">
                            <input id="tool_root_dir_${tool.id}" class="input" style="height:28px; font-size:12px;" value="${escapeHtml(tool.root_dir || '')}" placeholder="如 D:\\Tools\\MyScript">
                            <button class="btn-icon" style="height:28px; width:28px;" onclick="pickFolderForField('tool_root_dir_${tool.id}')" title="浏览">${ICONS.folder}</button>
                        </div>
                    </div>

                    <div style="display:grid; grid-template-columns: 1fr 1fr; gap:10px;">
                        <div>
                            <label style="font-size:11.5px; color:var(--text-secondary); margin-bottom:3px; display:block;">执行程序 (CLI)</label>
                            <div class="input-group">
                                <input id="tool_cli_path_${tool.id}" class="input" style="height:28px; font-size:12px;" value="${escapeHtml(tool.cli_exec_path || '')}" placeholder="run.py / script.exe">
                                <button class="btn-icon" style="height:28px; width:28px;" onclick="pickFileForField('tool_cli_path_${tool.id}', '${escapeHtml(tool.root_dir || '')}')" title="浏览">${ICONS.folder}</button>
                            </div>
                        </div>
                        <div>
                            <label style="font-size:11.5px; color:var(--text-secondary); margin-bottom:3px; display:block;">前端程序 (GUI)</label>
                            <div class="input-group">
                                <input id="tool_gui_path_${tool.id}" class="input" style="height:28px; font-size:12px;" value="${escapeHtml(tool.gui_exec_path || '')}" placeholder="gui.exe (选填)">
                                <button class="btn-icon" style="height:28px; width:28px;" onclick="pickFileForField('tool_gui_path_${tool.id}', '${escapeHtml(tool.root_dir || '')}')" title="浏览">${ICONS.folder}</button>
                            </div>
                        </div>
                    </div>

                    <div>
                        <label style="font-size:11.5px; color:var(--text-secondary); margin-bottom:3px; display:block;">外部日志路径 (选填，留空则用控制台流)</label>
                        <div class="input-group">
                            <input id="tool_ext_log_${tool.id}" class="input" style="height:28px; font-size:12px;" value="${escapeHtml(tool.external_log_path || '')}" placeholder="如 .log/log.txt">
                            <button class="btn-icon" style="height:28px; width:28px;" onclick="pickFileForField('tool_ext_log_${tool.id}', '${escapeHtml(tool.root_dir || '')}')" title="浏览">${ICONS.folder}</button>
                        </div>
                    </div>
                </div>
            </div>

            <!-- 板块 4：基础属性 -->
            <div id="${metaSubId}" class="collapsible-sub ${metaCollapsed ? 'is-collapsed' : ''}">
                <div class="collapsible-sub-header" onclick="toggleCollapsible('${metaSubId}')">
                    <div style="display:flex; align-items:center; gap:6px;">
                        ${ICONS.chevron}
                        ${ICONS.settings}
                        <span>基础属性</span>
                    </div>
                    <span class="tag">属性</span>
                </div>
                <div class="collapsible-sub-body" style="display:grid; grid-template-columns: 1fr 1fr; gap:10px;">
                    <div>
                        <label style="font-size:11.5px; color:var(--text-secondary); margin-bottom:3px; display:block;">工具名称</label>
                        <input id="tool_name_${tool.id}" class="input" style="height:26px; font-size:12px;" value="${escapeHtml(tool.name || '')}">
                    </div>
                    <div>
                        <label style="font-size:11.5px; color:var(--text-secondary); margin-bottom:3px; display:block;">所属游戏</label>
                        ${gameSelectHtml}
                    </div>
                    <div style="grid-column: 1 / -1;">
                        <label style="font-size:11.5px; color:var(--text-secondary); margin-bottom:3px; display:block;">GitHub 仓库</label>
                        <input id="tool_repo_${tool.id}" class="input" style="height:26px; font-size:12px;" value="${escapeHtml(up.github_repo || '')}" placeholder="owner/repo">
                    </div>
                    <div style="grid-column: 1 / -1;">
                        <label style="font-size:11.5px; color:var(--text-secondary); margin-bottom:3px; display:block;">Web 地址 (可选)</label>
                        <input id="tool_web_url_${tool.id}" class="input" style="height:26px; font-size:12px;" value="${escapeHtml(tool.web_ui_url || '')}" placeholder="http://127.0.0.1:18765">
                    </div>
                    <div style="grid-column: 1 / -1;">
                        <label style="font-size:11.5px; color:var(--text-secondary); margin-bottom:3px; display:block;">Web 服务启动命令/脚本 (可选)</label>
                        <div class="input-group">
                            <input id="tool_web_cmd_${tool.id}" class="input" style="height:26px; font-size:12px;" value="${escapeHtml(tool.web_ui_start_cmd || '')}" placeholder="如 打开编队编辑器.cmd 或 python -m ...">
                            <button class="btn-icon" style="height:26px; width:26px;" onclick="pickFileForField('tool_web_cmd_${tool.id}', '${escapeHtml(tool.root_dir || '')}')" title="浏览">${ICONS.folder}</button>
                        </div>
                    </div>
                </div>
            </div>

            <!-- 板块 5：版本更新 -->
            <div id="${updateSubId}" class="collapsible-sub ${updateCollapsed ? 'is-collapsed' : ''}">
                <div class="collapsible-sub-header" onclick="toggleCollapsible('${updateSubId}')">
                    <div style="display:flex; align-items:center; gap:6px;">
                        ${ICONS.chevron}
                        ${ICONS.download}
                        <span>版本更新</span>
                    </div>
                    <div style="display:flex; align-items:center; gap:6px;">
                        <span id="tool_upd_tag_ver_${tool.id}" class="tag">本地: ${escapeHtml(up.current_version || "未知")}</span>
                        <span class="tag">最新: ${escapeHtml(up.latest_version || "未检测")}</span>
                    </div>
                </div>
                <div class="collapsible-sub-body" style="display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:10px;">
                    <div style="font-size:12px; color:var(--text-secondary); line-height:1.6;">
                        <div>本地：<b id="tool_upd_body_ver_${tool.id}" style="color:var(--text-primary);">${escapeHtml(up.current_version || "未知")}</b> · 最新：<b style="color:var(--c-active);">${escapeHtml(up.latest_version || "未检测")}</b></div>
                    </div>
                    <div style="display:flex; align-items:center; gap:8px;">
                        <span id="tool_upd_status_${tool.id}" style="font-size:12px; color:var(--c-active); font-weight:500; display:none;"></span>
                        <button class="btn btn-sm" onclick="checkSingleToolUpdate('${tool.id}')">
                            ${ICONS.refresh}
                            <span>检测</span>
                        </button>
                        <button id="btn_tool_upd_${tool.id}" class="btn btn-sm btn-primary" onclick="executeSingleToolUpdate('${tool.id}')">
                            ${ICONS.download}
                            <span>更新</span>
                        </button>
                    </div>
                </div>
            </div>

            <!-- 底部保存栏 -->
            <div class="tool-card-footer">
                <button class="btn btn-primary" onclick="saveToolConfigFromCard('${tool.id}')">
                    ${ICONS.save}
                    <span>保存配置</span>
                </button>
            </div>
        </div>
    </div>`;
}

function onWatchdogMasterToggle(toolId) {
    const chk = document.getElementById(`tool_wd_enabled_${toolId}`);
    const box = document.getElementById(`wd_sections_${toolId}`);
    const hint = document.getElementById(`wd_master_hint_${toolId}`);
    if (!chk || !box) return;
    if (chk.checked) {
        box.classList.remove("is-disabled");
        if (hint) hint.textContent = "全天候守护运行中";
    } else {
        box.classList.add("is-disabled");
        if (hint) hint.textContent = "已停用，脚本不受限运行";
    }
    refreshToolSummaryLive(toolId);
}

function onWatchdogMonGameToggle(toolId) {
    const chk = document.getElementById(`tool_wd_mon_game_${toolId}`);
    const wrapLiveness = document.getElementById(`wrap_wd_liveness_${toolId}`);
    const wrapExitDone = document.getElementById(`wrap_wd_game_exit_done_${toolId}`);
    const inputGrace = document.getElementById(`tool_wd_restart_grace_${toolId}`);
    const chkExitDone = document.getElementById(`tool_wd_game_exit_done_${toolId}`);
    if (!chk) return;
    const enabled = chk.checked;
    if (wrapLiveness) {
        wrapLiveness.style.opacity = enabled ? "" : "0.38";
        wrapLiveness.style.pointerEvents = enabled ? "" : "none";
    }
    if (wrapExitDone) {
        wrapExitDone.style.opacity = enabled ? "" : "0.38";
        wrapExitDone.style.pointerEvents = enabled ? "" : "none";
    }
    if (inputGrace) inputGrace.disabled = !enabled;
    if (chkExitDone) chkExitDone.disabled = !enabled;
}

function onWatchdogRetriesChange(toolId) {
    const retriesEl = document.getElementById(`tool_wd_retries_${toolId}`);
    const envGroup = document.getElementById(`group_wd_retry_game_${toolId}`);
    const hintEl = document.getElementById(`hint_wd_retry_${toolId}`);
    if (!retriesEl || !envGroup) return;
    const r = parseInt(retriesEl.value || "0", 10);
    if (r > 0) {
        envGroup.classList.remove("is-disabled");
        if (hintEl) {
            hintEl.textContent = "生效中";
            hintEl.style.color = "#10b981";
        }
    } else {
        envGroup.classList.add("is-disabled");
        if (hintEl) {
            hintEl.textContent = "重试=0时不生效";
            hintEl.style.color = "#64748b";
        }
    }
}

function onWatchdogLogEvToggle(toolId) {
    const chk = document.getElementById(`tool_wd_log_ev_${toolId}`);
    const wrapSemantic = document.getElementById(`wrap_wd_semantic_${toolId}`);
    const wrapMode = document.getElementById(`wrap_wd_semantic_mode_${toolId}`);
    const inputKws = document.getElementById(`tool_wd_blocked_kws_${toolId}`);
    if (!chk) return;
    const enabled = chk.checked;
    if (wrapSemantic) {
        wrapSemantic.style.opacity = enabled ? "" : "0.35";
        wrapSemantic.style.pointerEvents = enabled ? "" : "none";
    }
    if (wrapMode) {
        wrapMode.style.opacity = enabled ? "" : "0.35";
        wrapMode.style.pointerEvents = enabled ? "" : "none";
    }
    if (inputKws) inputKws.disabled = !enabled;
}

function refreshToolSummaryLive(toolId) {
    const tool = (appState.config.tools || []).find(t => t.id === toolId);
    const el = document.getElementById(`tool_rule_summary_${toolId}`);
    if (!tool || !el) return;
    const activeGame = (appState.config.games || []).find(g => g.id === tool.game_id) || null;
    const cloned = JSON.parse(JSON.stringify(tool));
    cloned.watchdog = cloned.watchdog || {};
    const wdEnEl = document.getElementById(`tool_wd_enabled_${toolId}`);
    const wdEnabled = wdEnEl ? wdEnEl.checked : true;
    cloned.watchdog.enabled = wdEnabled;
    const wdMax = parseInt(document.getElementById(`tool_wd_max_${toolId}`)?.value || "45", 10);
    const wdIdle = parseInt(document.getElementById(`tool_wd_idle_${toolId}`)?.value || "10", 10);
    const wdRetries = parseInt(document.getElementById(`tool_wd_retries_${toolId}`)?.value || "0", 10);
    cloned.watchdog.max_duration_minutes = wdMax;
    cloned.watchdog.log_idle_minutes = wdIdle;
    cloned.watchdog.max_retries = wdRetries;
    cloned.watchdog.on_retry_game_action = document.getElementById(`group_wd_retry_game_${toolId}`)?.getAttribute("data-val") || "keep_game";
    cloned.watchdog.on_stuck_policy = document.getElementById(`group_wd_policy_${toolId}`)?.getAttribute("data-val") || "terminate_and_next";
    
    // 同步更新看门狗徽章与提示
    const badgeEl = document.getElementById(`wd_badge_${toolId}`);
    if (badgeEl) {
        if (wdEnabled) {
            badgeEl.className = "tag tag-active";
            badgeEl.textContent = `${wdMax}m/${wdIdle}m · 重试${wdRetries}次`;
        } else {
            badgeEl.className = "tag";
            badgeEl.textContent = "未启用";
        }
    }
    const hintEl = document.getElementById(`wd_master_hint_${toolId}`);
    if (hintEl) {
        hintEl.textContent = wdEnabled ? "全天候守护运行中" : "已停用，脚本不受限运行";
    }

    const span = el.querySelector("span");
    if (span) span.textContent = buildEffectiveRuleSummary(cloned, activeGame);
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
                    ? `<span class="tag">PC</span>`
                    : `<span class="tag tag-primary">模拟器</span>`;
                const emuPath = activeGame.platform === "emulator" && activeGame.emulator_dir
                    ? `<span style="font-size:11.5px; color:var(--text-secondary); margin-left:4px;"><code>${escapeHtml(activeGame.emulator_dir)}</code> · 索引 #${activeGame.emulator_index || 0}</span>`
                    : "";
                const execPathChip = activeGame.game_exec_path
                    ? `<span class="game-env-path-chip" title="${escapeHtml(activeGame.game_exec_path)}"><code>${escapeHtml(activeGame.game_exec_path)}</code></span>`
                    : "";

                baseSettingsContainer.innerHTML = `
                <div class="game-env-header-row">
                    <div class="game-env-info-left">
                        ${getGameIconHtml(activeGame, false)}
                        <div style="min-width:0;">
                            <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                                <span class="game-env-title">${escapeHtml(activeGame.name)}</span>
                                ${platformBadge}
                                ${emuPath}
                                ${execPathChip}
                            </div>
                        </div>
                    </div>
                    <div class="game-env-actions-right">
                        <button class="btn btn-sm btn-game-launch" onclick="launchGameClient('${activeGame.id}')" title="直接启动当前游戏程序或关联模拟器">
                            ${ICONS.play}
                            <span>启动游戏</span>
                        </button>
                        <button class="btn btn-sm" onclick="openEditGameModal('${activeGame.id}')" title="编辑游戏属性、游戏路径与模拟器目录">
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

    // 4. 异步填充当前展示工具的 CLI checklist (默认仅使用本地缓存或静态声明，绝不隐式拉起进程探测)
    currentTools.forEach(tool => {
        initCliChecklistForTool(tool, false, false);
    });
}

// -------------------------------------------------------------------------
// 游戏条目模态框 CRUD 交互
// -------------------------------------------------------------------------

let gameExecPreviewTimer = null;

function onModalGameExecPathInput() {
    clearTimeout(gameExecPreviewTimer);
    gameExecPreviewTimer = setTimeout(() => {
        refreshModalGameIconPreview();
    }, 250);
}

function refreshModalGameIconPreview() {
    const previewEl = document.getElementById("modalGameIconPreview");
    const hintEl = document.getElementById("modalGameIconHint");
    if (!previewEl) return;

    const execPath = (document.getElementById("modalGameExecPath")?.value || "").trim();
    const iconKey = (document.getElementById("modalGameIconKey")?.value || "generic").trim();
    const gameName = (document.getElementById("modalGameName")?.value || "").trim();
    const fallbackHtml = getGameFallbackIconHtml({ icon_key: iconKey, name: gameName }, false);

    if (!execPath) {
        previewEl.innerHTML = fallbackHtml;
        if (hintEl) {
            hintEl.textContent = "填入 .exe / .lnk / .ico 路径后自动读取可执行文件图标";
            hintEl.style.color = "var(--text-secondary)";
        }
        return;
    }

    const iconUrl = `/api/games/icon?path=${encodeURIComponent(execPath)}&size=64`;
    const img = document.createElement("img");
    img.alt = "图标预览";
    img.onload = () => {
        if (hintEl) {
            hintEl.textContent = "已直读该路径可执行文件图标";
            hintEl.style.color = "#10b981";
        }
    };
    img.onerror = () => {
        previewEl.innerHTML = fallbackHtml;
        if (hintEl) {
            hintEl.textContent = "未找到目标文件或无可提取图标，将使用默认图标";
            hintEl.style.color = "#f59e0b";
        }
    };
    img.src = iconUrl;
    previewEl.innerHTML = "";
    previewEl.appendChild(img);
}

async function pickGameExecForModal() {
    const curVal = (document.getElementById("modalGameExecPath")?.value || "").trim();
    const emuDir = (document.getElementById("modalGameEmuDir")?.value || "").trim();
    let initDir = "";
    if (curVal) {
        const idx = Math.max(curVal.lastIndexOf("\\"), curVal.lastIndexOf("/"));
        initDir = idx > 0 ? curVal.substring(0, idx) : curVal;
    } else if (emuDir) {
        initDir = emuDir;
    }

    const pick = await apiCall("/api/dialog/pick", "POST", {
        mode: "file",
        initial_dir: initDir,
        title: "选择游戏可执行文件或快捷方式",
        filetypes: [
            ["可执行文件与图标", "*.exe;*.lnk;*.ico;*.png"],
            ["所有文件", "*.*"]
        ]
    });
    if (pick.success && pick.path) {
        const inputEl = document.getElementById("modalGameExecPath");
        if (inputEl) inputEl.value = pick.path;
        refreshModalGameIconPreview();

        const procInput = document.getElementById("modalGameProcesses");
        if (procInput && !procInput.value.trim() && pick.path.toLowerCase().endsWith(".exe")) {
            const sepIdx = Math.max(pick.path.lastIndexOf("\\"), pick.path.lastIndexOf("/"));
            const exeName = sepIdx >= 0 ? pick.path.substring(sepIdx + 1) : pick.path;
            if (exeName) procInput.value = exeName;
        }
    }
}

function openCreateGameModal() {
    document.getElementById("gameModalTitle").textContent = "新建游戏";
    document.getElementById("modalGameId").value = "";
    document.getElementById("modalGameIconKey").value = "generic";
    document.getElementById("modalGameName").value = "";
    document.getElementById("modalGameExecPath").value = "";
    setGabSelectVal("modalGamePlatform", "emulator", true);
    document.getElementById("modalGameEmuDir").value = "";
    document.getElementById("modalGameEmuIndex").value = 0;
    document.getElementById("modalGameProcesses").value = "";
    onGamePlatformChange();
    refreshModalGameIconPreview();
    openModal("gameModal");
}

function openEditGameModal(gameId) {
    const game = (appState.config.games || []).find(g => g.id === gameId);
    if (!game) return;
    document.getElementById("gameModalTitle").textContent = "编辑游戏";
    document.getElementById("modalGameId").value = game.id;
    document.getElementById("modalGameIconKey").value = game.icon_key || "generic";
    document.getElementById("modalGameName").value = game.name || "";
    document.getElementById("modalGameExecPath").value = game.game_exec_path || "";
    setGabSelectVal("modalGamePlatform", game.platform || "emulator", true);
    document.getElementById("modalGameEmuDir").value = game.emulator_dir || "";
    document.getElementById("modalGameEmuIndex").value = game.emulator_index ?? 0;
    document.getElementById("modalGameProcesses").value = (game.game_process_names || []).join(", ");
    onGamePlatformChange();
    refreshModalGameIconPreview();
    openModal("gameModal");
}

function onGamePlatformChange() {
    const platform = getGabSelectVal("modalGamePlatform") || "emulator";
    const emuRow = document.getElementById("modalGameEmuRow");
    if (emuRow) {
        emuRow.style.display = platform === "emulator" ? "block" : "none";
    }
    const execInput = document.getElementById("modalGameExecPath");
    if (execInput) {
        execInput.placeholder = platform === "pc"
            ? "如 D:\\Games\\ZenlessZoneZero\\ZenlessZoneZero.exe"
            : "如 J:\\leidian\\LDPlayer14\\dnplayer.exe 或游戏快捷方式 (.lnk/.ico)";
    }
}

async function confirmSaveGameModal() {
    const id = document.getElementById("modalGameId").value.trim();
    const name = document.getElementById("modalGameName").value.trim();
    if (!name) {
        showToast("游戏名称不能为空", "#ef4444");
        return;
    }
    const platform = getGabSelectVal("modalGamePlatform") || "emulator";
    const icon_key = (document.getElementById("modalGameIconKey")?.value || "generic").trim();
    const game_exec_path = (document.getElementById("modalGameExecPath")?.value || "").trim();
    const emulator_dir = document.getElementById("modalGameEmuDir").value.trim();
    const emulator_index = parseInt(document.getElementById("modalGameEmuIndex")?.value || "0", 10) || 0;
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
        game_exec_path: game_exec_path,
        emulator_dir: emulator_dir,
        emulator_index: emulator_index,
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

async function launchGameClient(gameId) {
    const game = (appState.config.games || []).find(g => g.id === gameId);
    const label = game ? game.name : "游戏";
    showToast(`正在启动【${label}】...`, "#3b82f6");
    try {
        const res = await apiCall(`/api/games/${encodeURIComponent(gameId)}/launch`, "POST");
        if (res.success) {
            showToast(res.message || `已启动【${label}】`, res.already_running ? "#3b82f6" : "#10b981");
        } else {
            showToast(res.error || res.detail || `启动【${label}】失败`, "#ef4444");
        }
    } catch (e) {
        showToast(`启动【${label}】失败: ${e.message}`, "#ef4444");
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

    const ok = await showConfirmDialog({
        title: "删除游戏条目",
        message: msg,
        confirmText: "确认删除",
        isDanger: true
    });
    if (!ok) return;

    try {
        const res = await apiCall(`/api/games/${gameId}?delete_tools=false`, "DELETE");
        if (res.success) {
            showToast(`已删除游戏条目【${game.name}】`, "#10b981");
            if (currentActiveGameId === gameId) {
                const remaining = (appState.config.games || []).filter(g => g.id !== gameId);
                currentActiveGameId = remaining.length > 0 ? remaining[0].id : (childTools.length > 0 ? "uncategorized" : "");
                localStorage.setItem("gab_active_game_id", currentActiveGameId);
            }
            await refreshState();
        } else {
            showToast(res.error || "删除失败", "#ef4444");
        }
    } catch (e) {
        showToast("删除操作失败: " + e.message, "#ef4444");
    }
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
        adapter_id: "generic",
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
    const ok = await showConfirmDialog({
        title: "强制终止进程",
        message: `确定要强制结束进程 [${name}] (PID: ${pid}) 吗？若为游戏或模拟器，可能会导致当前运行中的任务中断。`,
        confirmText: "强制终止",
        isDanger: true
    });
    if (!ok) return;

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
}

async function killAllGamesDialog() {
    const ok = await showConfirmDialog({
        title: "清理全部游戏与模拟器进程",
        message: "确定要强制终止所有检测到的模拟器（雷电/MuMu等）、游戏客户端及脚本残留进程吗？此操作将立即释放系统内存，通常用于紧急清理卡死残留。",
        confirmText: "一键清理",
        isDanger: true
    });
    if (!ok) return;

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
        showToast("正在强制终止脚本与关联游戏进程...", "#f59e0b");
        const res = await apiCall(`/api/tools/${toolId}/stop`, "POST");
        showToast(res.message || "已全面终止脚本与关联游戏进程", "#ef4444");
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
// 脚本卡片复制 (生成新运行流程) 与右键快捷菜单
// -------------------------------------------------------------------------
let activeContextMenuToolId = null;

function generateCloneToolName(rawName, existingNames) {
    const trimmed = (rawName || "新脚本").trim();
    // 智能识别并递增命名，如 脚本 -> 脚本 (流程 2)；脚本 (流程 2) -> 脚本 (流程 3)
    const match = trimmed.match(/^(.*?)(?:\s*\((流程|副本)(?:\s*(\d+))?\))?$/);
    const coreName = (match && match[1]) ? match[1].trim() : trimmed;
    const kind = (match && match[2]) ? match[2] : "流程";
    let startIdx = (match && match[3]) ? parseInt(match[3], 10) + 1 : 2;

    let candidate = `${coreName} (${kind} ${startIdx})`;
    while (existingNames.has(candidate)) {
        startIdx++;
        candidate = `${coreName} (${kind} ${startIdx})`;
    }
    return candidate;
}

async function cloneToolConfig(toolId) {
    const existing = (appState.config.tools || []).find(t => t.id === toolId);
    if (!existing) {
        showToast("未找到原脚本配置", "#ef4444");
        return;
    }

    // 优先从卡片当前实际编辑的表单中提取最新参数配置，未保存修改也可直接带入副本
    const sourceData = (typeof buildToolPayloadFromCard === "function" ? buildToolPayloadFromCard(toolId) : null) || JSON.parse(JSON.stringify(existing));
    const newTool = JSON.parse(JSON.stringify(sourceData));

    // 生成唯一的新ID（保留原ID前缀，便于语义识别）
    const baseId = (sourceData.id || "tool").replace(/_copy(_\d+)?$/, "");
    const existingIds = new Set((appState.config.tools || []).map(t => t.id));
    let newId = `${baseId}_copy`;
    let idIdx = 2;
    while (existingIds.has(newId)) {
        newId = `${baseId}_copy_${idIdx}`;
        idIdx++;
    }
    newTool.id = newId;

    // 生成递增流程名称
    const existingNames = new Set((appState.config.tools || []).map(t => t.name));
    newTool.name = generateCloneToolName(sourceData.name || "未命名脚本", existingNames);

    // 重置运行时状态元数据
    newTool.last_status = "idle";
    newTool.last_run_time = null;

    try {
        await apiCall("/api/tools", "POST", newTool);
        showToast(`已成功复制脚本流程 [${newTool.name}]`, "#10b981");

        // 默认展开新卡片，方便立刻微调不同流程参数
        collapseMemory[`tool_card_${newTool.id}`] = false;

        // 若原脚本归属于某个游戏，确保当前激活该游戏标签页
        if (newTool.game_id) {
            currentActiveGameId = newTool.game_id;
            localStorage.setItem("gab_active_game_id", currentActiveGameId);
        } else {
            currentActiveGameId = "uncategorized";
            localStorage.setItem("gab_active_game_id", currentActiveGameId);
        }

        await refreshState();

        // 视图平滑滚动并高亮闪烁新卡片
        setTimeout(() => {
            const cardEl = document.getElementById(`tool_card_${newTool.id}`);
            if (cardEl) {
                cardEl.scrollIntoView({ behavior: "smooth", block: "center" });
                cardEl.style.transition = "box-shadow 0.35s ease, border-color 0.35s ease";
                cardEl.style.borderColor = "#10b981";
                cardEl.style.boxShadow = "0 0 18px rgba(16, 185, 129, 0.45)";
                setTimeout(() => {
                    cardEl.style.borderColor = "";
                    cardEl.style.boxShadow = "";
                }, 1600);
            }
        }, 150);
    } catch (e) {
        showToast("复制脚本失败: " + e.message, "#ef4444");
    }
}

function showToolContextMenu(event, toolId) {
    const target = event.target;
    // 允许在卡片内部的输入框、文本域内使用浏览器原生的剪贴板菜单
    if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) {
        return;
    }
    event.preventDefault();
    event.stopPropagation();

    const tool = (appState.config.tools || []).find(t => t.id === toolId);
    if (!tool) return;

    let menuEl = document.getElementById("gabContextMenu");
    if (!menuEl) {
        menuEl = document.createElement("div");
        menuEl.id = "gabContextMenu";
        menuEl.className = "gab-context-menu";
        document.body.appendChild(menuEl);

        document.addEventListener("pointerdown", (e) => {
            if (activeContextMenuToolId && menuEl && !menuEl.contains(e.target)) {
                closeContextMenu();
            }
        });
        window.addEventListener("scroll", () => closeContextMenu(), true);
        window.addEventListener("resize", () => closeContextMenu());
        window.addEventListener("keydown", (e) => {
            if (e.key === "Escape") closeContextMenu();
        });
    }

    activeContextMenuToolId = toolId;
    const runningMap = appState.running_tools || {};
    const isRunning = Boolean(runningMap[tool.id]);

    menuEl.innerHTML = `
        <div class="gab-context-menu-header">
            <div class="gab-context-menu-title">
                ${ICONS.window}
                <span>${escapeHtml(tool.name)}</span>
            </div>
            <div class="gab-context-menu-sub">快捷操作菜单</div>
        </div>
        <button type="button" class="gab-context-menu-item highlight" onclick="closeContextMenu(); cloneToolConfig('${tool.id}')">
            ${ICONS.copy}
            <span>复制脚本流程 (生成副本)</span>
        </button>
        <div class="gab-context-menu-divider"></div>
        ${!isRunning ? `
            <button type="button" class="gab-context-menu-item" onclick="closeContextMenu(); runSingleTool('${tool.id}', false, false)">
                ${ICONS.play}
                <span>运行脚本</span>
            </button>
            <button type="button" class="gab-context-menu-item" onclick="closeContextMenu(); runSingleTool('${tool.id}', false, true)">
                ${ICONS.flask}
                <span>模拟演练</span>
            </button>
        ` : `
            <button type="button" class="gab-context-menu-item danger" onclick="closeContextMenu(); stopSingleTool('${tool.id}')">
                ${ICONS.stop}
                <span>终止运行</span>
            </button>
        `}
        <button type="button" class="gab-context-menu-item" onclick="closeContextMenu(); launchToolGuiOnly('${tool.id}')">
            ${ICONS.window}
            <span>启动客户端 (GUI)</span>
        </button>
        <button type="button" class="gab-context-menu-item" onclick="closeContextMenu(); openAdapterSettings('${tool.id}')">
            ${ICONS.sliders}
            <span>适配器设置</span>
        </button>
        ${(tool.web_ui_start_cmd || "").trim() ? `
            <button type="button" class="gab-context-menu-item" onclick="closeContextMenu(); startAndOpenToolWebService('${tool.id}')">
                ${ICONS.zap}
                <span>启动 Web 服务</span>
            </button>
        ` : ""}
        ${(tool.web_ui_url || "").trim() ? `
            <button type="button" class="gab-context-menu-item" onclick="closeContextMenu(); openToolWebUiInGab('${tool.id}')">
                ${ICONS.externalLink}
                <span>打开 WebUI</span>
            </button>
        ` : ""}
        <div class="gab-context-menu-divider"></div>
        <button type="button" class="gab-context-menu-item danger" onclick="closeContextMenu(); deleteTool('${tool.id}')">
            ${ICONS.trash}
            <span>移除脚本</span>
        </button>
    `;

    menuEl.classList.add("open");

    // 计算菜单位置，做全屏安全边界防溢出
    const menuWidth = 210;
    const menuHeight = menuEl.offsetHeight || 230;
    let posX = event.clientX;
    let posY = event.clientY;

    if (posX + menuWidth > window.innerWidth - 10) {
        posX = Math.max(10, window.innerWidth - menuWidth - 10);
    }
    if (posY + menuHeight > window.innerHeight - 10) {
        posY = Math.max(10, window.innerHeight - menuHeight - 10);
    }

    menuEl.style.left = `${posX}px`;
    menuEl.style.top = `${posY}px`;
}

function closeContextMenu() {
    const menuEl = document.getElementById("gabContextMenu");
    if (menuEl) {
        menuEl.classList.remove("open");
    }
    activeContextMenuToolId = null;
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
            adapter_id: info.adapter_id || "generic",
            cli_exec_path: info.cli_exec_path || "",
            cli_args: info.cli_args || "",
            gui_exec_path: info.gui_exec_path || "",
            gui_args: info.gui_args || "",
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
        name: "新建脚本",
        game_name: "",
        adapter_id: "generic",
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

function buildToolPayloadFromCard(toolId) {
    const existing = (appState.config.tools || []).find(t => t.id === toolId);
    if (!existing) return null;

    const payload = JSON.parse(JSON.stringify(existing));

    // 1. 运行参数与启动配置 (起停生命周期已交由所属游戏标签页统一管控)
    const cliArgsEl = document.getElementById(`tool_cli_args_${toolId}`);
    if (cliArgsEl) payload.cli_args = cliArgsEl.value.trim();

    // 2. 脚本防卡死与自愈策略 (Watchdog)
    const wdEnabledEl = document.getElementById(`tool_wd_enabled_${toolId}`);
    if (wdEnabledEl) {
        if (!payload.watchdog) payload.watchdog = {};
        payload.watchdog.enabled = wdEnabledEl.checked;
        payload.watchdog.max_duration_minutes = parseInt(document.getElementById(`tool_wd_max_${toolId}`)?.value || "45", 10);
        payload.watchdog.log_idle_minutes = parseInt(document.getElementById(`tool_wd_idle_${toolId}`)?.value || "10", 10);
        payload.watchdog.min_runtime_seconds = parseInt(document.getElementById(`tool_wd_min_rt_${toolId}`)?.value || "5", 10);
        payload.watchdog.max_retries = parseInt(document.getElementById(`tool_wd_retries_${toolId}`)?.value || "1", 10);
        payload.watchdog.on_retry_game_action = document.getElementById(`group_wd_retry_game_${toolId}`)?.getAttribute("data-val") || "keep_game";
        payload.watchdog.on_stuck_policy = document.getElementById(`group_wd_policy_${toolId}`)?.getAttribute("data-val") || "terminate_and_next";
        payload.watchdog.monitor_game_process = document.getElementById(`tool_wd_mon_game_${toolId}`)?.checked ?? true;
        payload.watchdog.enable_log_events = document.getElementById(`tool_wd_log_ev_${toolId}`)?.checked ?? true;
        payload.watchdog.block_action_mode = document.getElementById(`group_wd_block_mode_${toolId}`)?.getAttribute("data-val") || "soft_alert";
        payload.watchdog.game_restart_grace_seconds = parseInt(document.getElementById(`tool_wd_restart_grace_${toolId}`)?.value || "90", 10);
        payload.watchdog.resident_mode = document.getElementById(`tool_wd_resident_${toolId}`)?.checked ?? false;
        payload.watchdog.treat_game_exit_as_done = document.getElementById(`tool_wd_game_exit_done_${toolId}`)?.checked ?? false;
        const kwsRaw = document.getElementById(`tool_wd_blocked_kws_${toolId}`)?.value.trim() || "";
        payload.watchdog.log_blocked_keywords = kwsRaw ? kwsRaw.split(/[,，]+/).map(x => x.trim()).filter(Boolean) : [];
    }

    // 3. 程序与文件路径绑定
    const rootDirEl = document.getElementById(`tool_root_dir_${toolId}`);
    if (rootDirEl) payload.root_dir = rootDirEl.value.trim();

    const cliPathEl = document.getElementById(`tool_cli_path_${toolId}`);
    if (cliPathEl) payload.cli_exec_path = cliPathEl.value.trim();

    const guiPathEl = document.getElementById(`tool_gui_path_${toolId}`);
    if (guiPathEl) payload.gui_exec_path = guiPathEl.value.trim();

    const extLogEl = document.getElementById(`tool_ext_log_${toolId}`);
    if (extLogEl) payload.external_log_path = extLogEl.value.trim();

    // 4. 高级属性与项目元数据
    const nameEl = document.getElementById(`tool_name_${toolId}`);
    if (nameEl) payload.name = nameEl.value.trim() || payload.name;

    if (document.getElementById(`tool_game_id_${toolId}`)) {
        payload.game_id = getGabSelectVal(`tool_game_id_${toolId}`);
        const matchedGame = (appState.config.games || []).find(g => g.id === payload.game_id);
        payload.game_name = matchedGame ? matchedGame.name : (payload.game_id || "");
    }

    const repoEl = document.getElementById(`tool_repo_${toolId}`);
    if (repoEl) {
        if (!payload.update) payload.update = {};
        payload.update.github_repo = repoEl.value.trim();
    }

    const webUrlEl = document.getElementById(`tool_web_url_${toolId}`);
    if (webUrlEl) payload.web_ui_url = webUrlEl.value.trim();

    const webCmdEl = document.getElementById(`tool_web_cmd_${toolId}`);
    if (webCmdEl) payload.web_ui_start_cmd = webCmdEl.value.trim();

    return payload;
}

async function onToolGameChange(toolId, newGameId) {
    const existing = (appState.config.tools || []).find(t => t.id === toolId);
    if (!existing) return;
    const oldGameId = existing.game_id;
    existing.game_id = newGameId;
    const matchedGame = (appState.config.games || []).find(g => g.id === newGameId);
    existing.game_name = matchedGame ? matchedGame.name : (newGameId || "");

    try {
        await apiCall("/api/tools", "POST", existing);
        showToast(`已将脚本 [${existing.name}] 变更至【${existing.game_name || "未归类"}】`, "#10b981");
        if (newGameId) {
            currentActiveGameId = newGameId;
            localStorage.setItem("gab_active_game_id", currentActiveGameId);
        } else if (oldGameId) {
            currentActiveGameId = "uncategorized";
            localStorage.setItem("gab_active_game_id", currentActiveGameId);
        }
        await refreshState();
    } catch (e) {
        showToast("更改所属游戏失败: " + e.message, "#ef4444");
    }
}

async function saveToolConfigFromCard(toolId) {
    const existing = (appState.config.tools || []).find(t => t.id === toolId);
    const payload = buildToolPayloadFromCard(toolId);
    if (!existing || !payload) {
        showToast("未找到该工具配置项", "#ef4444");
        return;
    }

    try {
        await apiCall("/api/tools", "POST", payload);
        showToast(`已保存 [${payload.name}] 配置`, "#10b981");
        // 若更改了所属游戏，自动切换到目标游戏标签页，让用户直观看到移动后的脚本
        if (payload.game_id && payload.game_id !== existing.game_id) {
            currentActiveGameId = payload.game_id;
            localStorage.setItem("gab_active_game_id", currentActiveGameId);
        } else if (!payload.game_id && existing.game_id) {
            currentActiveGameId = "uncategorized";
            localStorage.setItem("gab_active_game_id", currentActiveGameId);
        }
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

const cliInspectionCache = new Map();

function getCliInspectionFromStorage(cacheKey) {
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
    } catch (e) {}
    return null;
}

function saveCliInspectionToStorage(cacheKey, data) {
    cliInspectionCache.set(cacheKey, data);
    try {
        localStorage.setItem(`gab_cli_cache_${cacheKey}`, JSON.stringify(data));
    } catch (e) {}
}

async function initCliChecklistForTool(tool, forceRefresh = false, allowProbe = false) {
    const container = document.getElementById(`tool_cli_checklist_${tool.id}`);
    const presetsEl = document.getElementById(`tool_cli_presets_${tool.id}`);
    if (!container) return;

    const cacheKey = `${tool.id}_${tool.cli_exec_path || ''}_${tool.adapter_id || ''}_${tool.root_dir || ''}`;

    try {
        let res = null;
        if (!forceRefresh) {
            res = getCliInspectionFromStorage(cacheKey);
        }

        if (!res) {
            if (!allowProbe && !forceRefresh) {
                // 不触发任何命令行真实进程调用，仅拉取适配器规范中预声明的静态参数
                res = await apiCall("/api/tools/inspect-cli", "POST", {
                    exec_path: tool.cli_exec_path || "",
                    adapter_id: tool.adapter_id || "generic",
                    root_dir: tool.root_dir || "",
                    run_probe: false
                });
                const options = res.options || [];
                if (options.length === 0) {
                    if (presetsEl) presetsEl.innerHTML = "";
                    container.innerHTML = `
                        <div style="color:var(--text-secondary); font-size:11.5px; padding:6px 2px; display:flex; align-items:center; justify-content:space-between;">
                            <span>未缓存参数对照表，可点击右侧「探测」</span>
                            <button type="button" class="btn btn-sm" style="font-size:11px; padding:2px 8px;" onclick="refreshCliOptionsForTool('${tool.id}')">探测参数</button>
                        </div>
                    `;
                    return;
                }
            } else {
                // 用户显式点击了「刷新」或「保存并探测」
                res = await apiCall("/api/tools/inspect-cli", "POST", {
                    exec_path: tool.cli_exec_path || "",
                    adapter_id: tool.adapter_id || "generic",
                    root_dir: tool.root_dir || "",
                    run_probe: true
                });
                saveCliInspectionToStorage(cacheKey, res);
            }
        }

        if (presetsEl) {
            const presets = res.presets || [];
            presetsEl.innerHTML = presets.map(p => `
                <button type="button" class="btn btn-sm" style="font-size:10.5px; padding:1px 7px; height:22px; background:var(--bg-card); border:1px solid var(--border-subtle);" title="${escapeHtml(p.desc || '')}" onclick="applyPresetToInput('tool_cli_args_${tool.id}', '${escapeHtml(p.args)}', '${escapeHtml(p.name)}'); syncCheckboxesFromInput('${tool.id}');">
                    <span style="color:var(--accent-color); font-weight:700;">+</span> <span>${escapeHtml(p.name)}</span>
                </button>
            `).join("");
        }
        const options = res.options || [];
        if (options.length === 0) {
            if (res.raw_help) {
                container.innerHTML = `<pre style="font-size:11px; color:var(--text-secondary); margin:0; white-space:pre-wrap; max-height:120px;">${escapeHtml(res.raw_help)}</pre>`;
            } else {
                container.innerHTML = `<div style="color:var(--text-secondary); font-size:11.5px; padding:4px 0;">该程序无需额外命令行参数或为纯图形客户端。</div>`;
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

async function refreshCliOptionsForTool(toolId, overrideAdapterId = null) {
    const tool = (appState.config.tools || []).find(t => t.id === toolId);
    const cliPath = document.getElementById(`tool_cli_path_${toolId}`)?.value || (tool && tool.cli_exec_path) || "";
    const adapterId = overrideAdapterId || (tool && tool.adapter_id) || "generic";
    const rootDir = document.getElementById(`tool_root_dir_${toolId}`)?.value || (tool && tool.root_dir) || "";
    const container = document.getElementById(`tool_cli_checklist_${toolId}`);
    if (container) {
        container.innerHTML = `<div style="color:var(--text-secondary); font-size:11px; padding:6px;">正在探测可用参数 (可能短暂拉起探测进程)...</div>`;
    }
    await initCliChecklistForTool({ id: toolId, cli_exec_path: cliPath, adapter_id: adapterId, root_dir: rootDir, cli_args: document.getElementById(`tool_cli_args_${toolId}`)?.value || "" }, true, true);
    showToast("参数对照表探测完成并已缓存", "#10b981");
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
// 统一适配器选择与契约详情弹窗
// -------------------------------------------------------------------------
function renderModalAdapterContractHtml(ad) {
    const obs = ad.observation || {};
    const cli = ad.cli_parameters || {};
    const cfg = ad.config_schema || {};
    const completeKws = (obs.complete_keywords || []).map(k => `<code>${escapeHtml(k)}</code>`).join(" ") || "无";
    const blockedKws = (obs.blocked_keywords || []).map(k => `<code>${escapeHtml(k)}</code>`).join(" ") || "无";
    const candLogs = (obs.candidate_log_paths || []).map(p => `<code>${escapeHtml(p)}</code>`).join(" ") || "优先使用标准控制台 stdout 管道";

    return `
    <div class="card" style="background:var(--bg-surface); padding:14px 16px; margin-bottom:12px;">
        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:6px;">
            <div style="font-weight:700; font-size:14px;">${escapeHtml(ad.name || ad.adapter_id || "generic")}</div>
            <span class="tag tag-primary">ID: ${escapeHtml(ad.adapter_id || "generic")} · v${escapeHtml(ad.version || "1.0.0")}</span>
        </div>
        <div style="font-size:12.5px; color:var(--text-secondary); line-height:1.6;">
            ${escapeHtml(ad.description || "通用标准脚本适配器：按统一契约调度进程、探测参数与采集日志。")}
        </div>
    </div>

    <div style="display:grid; grid-template-columns: 1fr 1fr; gap:12px; margin-bottom:12px;">
        <div class="card" style="background:var(--bg-surface); padding:12px 14px; margin-bottom:0;">
            <div style="font-weight:700; font-size:12.5px; color:var(--c-primary); margin-bottom:8px;">启动与 CLI 契约</div>
            <div style="font-size:12px; color:var(--text-secondary); line-height:1.7;">
                <div><b>默认参数：</b> <code>${escapeHtml(cli.default_args || "无")}</code></div>
                <div><b>--help 自动探测：</b> ${cli.supports_help_probe !== false ? "启用" : "禁用"}</div>
                <div><b>声明参数项：</b> ${(cli.flags || []).length} 项</div>
            </div>
        </div>
        <div class="card" style="background:var(--bg-surface); padding:12px 14px; margin-bottom:0;">
            <div style="font-weight:700; font-size:12.5px; color:#10b981; margin-bottom:8px;">日志与状态感知契约</div>
            <div style="font-size:12px; color:var(--text-secondary); line-height:1.7;">
                <div><b>日志通道：</b> ${candLogs}</div>
                <div><b>完成关键词：</b> ${completeKws}</div>
                <div><b>阻塞关键词：</b> ${blockedKws}</div>
            </div>
        </div>
    </div>

    <div class="card" style="background:var(--bg-surface); padding:12px 14px; margin-bottom:0;">
        <div style="font-weight:700; font-size:12.5px; margin-bottom:4px;">外部配置映射状态</div>
        <div style="font-size:12px; color:var(--text-secondary); line-height:1.6;">
            ${cfg.supports_schema_edit
            ? `已声明 ${(cfg.config_files || []).length} 个外部配置文件映射槽位。`
            : `当前适配器未绑定专用内部配置文件，直接通过工具卡片「启动参数」与「看门狗」运行；如需针对特定脚本扩展，可在「适配器中心」通过 YAML 声明规则。`}
        </div>
    </div>`;
}

async function previewSelectedAdapterInModal(adapterId) {
    const box = document.getElementById("modalAdapterContractBox");
    if (!box) return;
    if (adapterId === "__auto__") {
        box.innerHTML = `
        <div class="card" style="background:var(--bg-surface); padding:14px 16px; margin-bottom:0;">
            <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:6px;">
                <div style="font-weight:700; font-size:14px;">自动识别匹配适配器</div>
                <span class="tag tag-primary">AUTO MATCH</span>
            </div>
            <div style="font-size:12.5px; color:var(--text-secondary); line-height:1.6;">
                点击「保存并探测」后，系统将根据上方探测根目录中的特征文件自动匹配评分最高的已注册适配器（未命中专属特征时自动回退至通用标准适配器），并立即探测回填 CLI/GUI 入口、默认参数与版本号。
            </div>
        </div>`;
        return;
    }
    box.innerHTML = `<div style="padding:18px; text-align:center; color:var(--text-secondary);">正在加载适配器详情...</div>`;
    try {
        const res = await apiCall(`/api/adapters/${encodeURIComponent(adapterId || "generic")}`);
        box.innerHTML = renderModalAdapterContractHtml(res.adapter || {});
    } catch (e) {
        box.innerHTML = `<div style="color:var(--c-danger); font-size:12px;">读取适配器详情失败: ${escapeHtml(e.message)}</div>`;
    }
}

async function applyAdapterSelectionFromModal(toolId) {
    const payload = buildToolPayloadFromCard(toolId);
    if (!payload) return;

    const chosenVal = getGabSelectVal("modalToolAdapterSelect") || "generic";
    const rootDirInput = document.getElementById("modalAdapterRootDir");
    const rootDir = (rootDirInput ? rootDirInput.value : payload.root_dir || "").trim();

    if (!rootDir) {
        if (chosenVal === "__auto__") {
            showToast("自动识别需要先填写或选择探测根目录", "#ef4444");
            rootDirInput?.focus();
            return;
        }
        payload.adapter_id = chosenVal;
        try {
            await apiCall("/api/tools", "POST", payload);
            closeModal("adapterModal");
            showToast(`已切换为 [${getAdapterDisplayName(chosenVal)}]（未设置根目录，暂未探测路径）`, "#10b981");
            await refreshState();
        } catch (e) {
            showToast("保存适配器失败: " + e.message, "#ef4444");
        }
        return;
    }

    showToast("正在应用适配器并探测目录...", "#3b82f6");
    try {
        const info = await apiCall("/api/tools/inspect", "POST", {
            path: rootDir,
            adapter_id: chosenVal === "__auto__" ? null : chosenVal
        });
        if (!info.valid) {
            showToast(info.error || "目录探测失败，请检查根目录路径", "#ef4444");
            return;
        }

        payload.root_dir = info.root_dir || rootDir;
        payload.adapter_id = info.adapter_id || (chosenVal === "__auto__" ? "generic" : chosenVal);

        if (info.name) {
            const curName = (payload.name || "").trim();
            const isDefaultName = !curName || curName === "新建脚本" || curName === "新脚本工具" || curName === "新建自定义工具" || curName.endsWith("新脚本");
            if (isDefaultName) {
                payload.name = info.name;
            }
        }
        if (info.cli_exec_path) payload.cli_exec_path = info.cli_exec_path;
        if (info.cli_args !== undefined) payload.cli_args = info.cli_args;
        if (info.gui_exec_path) payload.gui_exec_path = info.gui_exec_path;
        if (info.gui_args !== undefined) payload.gui_args = info.gui_args;
        if (info.external_log_path !== undefined) payload.external_log_path = info.external_log_path;
        if (info.require_admin !== undefined) payload.require_admin = Boolean(info.require_admin);

        if (!payload.update) payload.update = {};
        if (info.github_repo) payload.update.github_repo = info.github_repo;
        if (info.update_method) payload.update.method = info.update_method;
        if (info.current_version && info.current_version !== "未知") {
            payload.update.current_version = info.current_version;
        }

        if (info.cli_options || info.cli_presets) {
            const newKey = `${toolId}_${payload.cli_exec_path || ''}_${payload.adapter_id || ''}_${payload.root_dir || ''}`;
            if (typeof saveCliInspectionToStorage === "function") {
                saveCliInspectionToStorage(newKey, {
                    success: true,
                    presets: info.cli_presets || [],
                    options: info.cli_options || [],
                    raw_help: ""
                });
            }
        }

        await apiCall("/api/tools", "POST", payload);
        closeModal("adapterModal");
        showToast(`已切换为 [${getAdapterDisplayName(payload.adapter_id)}] 并完成探测保存`, "#10b981");
        await refreshState();
    } catch (e) {
        showToast("保存并探测失败: " + e.message, "#ef4444");
    }
}

async function openAdapterSettings(toolId) {
    currentAdapterToolId = toolId;
    const tool = (appState.config.tools || []).find(t => t.id === toolId);
    const modal = document.getElementById("adapterModal");
    const body = document.getElementById("adapterModalBody");
    const titleEl = document.getElementById("adapterModalTitle");
    if (!modal || !body) {
        showToast("未找到适配器弹窗组件，请刷新页面", "#ef4444");
        return;
    }
    if (titleEl) {
        titleEl.textContent = `[${tool ? tool.name : toolId}] 适配器`;
    }

    const activeAdapterId = tool?.adapter_id || "generic";
    const cardRootDir = (document.getElementById(`tool_root_dir_${toolId}`)?.value || tool?.root_dir || "").trim();
    const adapterList = (appState.adapters && appState.adapters.length > 0)
        ? appState.adapters
        : [{ adapter_id: "generic", name: "通用标准脚本适配器" }];

    const adapterOptions = [
        { value: "__auto__", label: "自动识别 (按目录特征匹配)" },
        ...adapterList.map(a => ({
            value: a.adapter_id,
            label: a.name || a.adapter_id
        }))
    ];
    if (!adapterOptions.some(o => o.value === activeAdapterId)) {
        adapterOptions.push({ value: activeAdapterId, label: activeAdapterId });
    }

    body.innerHTML = `
    <div class="card" style="background:var(--bg-surface); padding:12px 14px; margin-bottom:12px; display:flex; flex-direction:column; gap:10px;">
        <div style="display:flex; justify-content:space-between; align-items:center; gap:12px; flex-wrap:wrap;">
            <div style="font-size:12.5px; font-weight:700; color:var(--text-primary); min-width:84px;">绑定适配器</div>
            <div style="flex:1; min-width:220px;">
                ${renderGabSelectHtml("modalToolAdapterSelect", adapterOptions, activeAdapterId, (val) => previewSelectedAdapterInModal(val), "width:100%;", "compact")}
            </div>
        </div>
        <div style="display:flex; justify-content:space-between; align-items:center; gap:12px; flex-wrap:wrap;">
            <div style="font-size:12.5px; font-weight:700; color:var(--text-primary); min-width:84px;">探测根目录</div>
            <div class="input-group" style="flex:1; min-width:220px;">
                <input id="modalAdapterRootDir" class="input" style="height:28px; font-size:12px;" value="${escapeHtml(cardRootDir)}" placeholder="如 D:\\Tools\\MyScript（保存选择后将立即触发探测）">
                <button class="btn-icon" style="height:28px; width:28px;" onclick="pickFolderForField('modalAdapterRootDir')" title="浏览目录">${ICONS.folder}</button>
            </div>
        </div>
    </div>

    <div id="modalAdapterContractBox" style="margin-bottom:14px;">
        <div style="padding:20px; text-align:center; color:var(--text-secondary);">正在读取适配器信息...</div>
    </div>

    <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
        <button class="btn" onclick="const sel = getGabSelectVal('modalToolAdapterSelect'); const targetId = (!sel || sel === '__auto__') ? '${escapeHtml(activeAdapterId)}' : sel; closeModal('adapterModal'); openAdapterCenterModal(targetId);">前往适配器中心编辑</button>
        <div style="display:flex; gap:8px;">
            <button class="btn" onclick="closeModal('adapterModal')">取消</button>
            <button class="btn btn-primary" onclick="applyAdapterSelectionFromModal('${escapeHtml(toolId)}')">${ICONS.save}<span>保存并探测</span></button>
        </div>
    </div>`;

    modal.classList.add("open");
    await previewSelectedAdapterInModal(activeAdapterId);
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
    const prevFilter = getGabSelectVal("terminalFilterSelect") || "all";
    const prevStdin = getGabSelectVal("stdinTargetSelect") || "";
    const tools = appState.config.tools || [];

    const filterOpts = [
        { value: "all", label: "全部工具" },
        { value: "__gab__", label: "GAB" },
        ...tools.map(t => ({ value: t.name, label: t.name }))
    ];
    mountGabSelect("terminalFilterSelect", filterOpts, prevFilter, () => renderTerminalLogs());

    const stdinOpts = tools.length > 0
        ? tools.map(t => ({ value: t.id, label: t.name }))
        : [{ value: "", label: "无可用脚本" }];
    mountGabSelect("stdinTargetSelect", stdinOpts, prevStdin || stdinOpts[0].value);
}

function matchesTerminalFilter(line, filterVal) {
    if (!filterVal || filterVal === "all") return true;
    const text = String(line || "");
    if (filterVal === "__gab__") {
        return text.includes("[GAB系统]") || text.includes("[模拟器控制]") || text.includes("[GAB]");
    }
    return text.includes(`[${filterVal}]`);
}

function renderTerminalLogs() {
    const box = document.getElementById("terminalBox");
    if (!box) return;
    const filterVal = getGabSelectVal("terminalFilterSelect") || "all";
    const lines = appState.logs || [];
    const filtered = lines.filter(l => matchesTerminalFilter(l, filterVal));

    box.innerHTML = filtered.map(formatLogLineHtml).join("\n");
    if (isAutoScrollEnabled()) {
        box.scrollTop = box.scrollHeight;
    }
}

function appendSingleLogLine(line) {
    const filterSel = document.getElementById("terminalFilterSelect");
    if (!filterSel) return;
    const filterVal = getGabSelectVal("terminalFilterSelect") || "all";
    if (!matchesTerminalFilter(line, filterVal)) return;
    const box = document.getElementById("terminalBox");
    if (!box) return;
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
    if (line.includes("[GAB系统]") || line.includes("[模拟器控制]")) {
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
    const toolId = getGabSelectVal("stdinTargetSelect");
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

// -------------------------------------------------------------------------
// 战术扁平组件辅助函数
// -------------------------------------------------------------------------
function selectTacticalPill(groupId, val) {
    const group = document.getElementById(groupId);
    if (!group) return;
    group.setAttribute("data-val", val);
    const pills = group.querySelectorAll(".tactical-pill");
    pills.forEach(p => {
        p.classList.toggle("active", p.getAttribute("data-val") === val);
    });
}

// 异常诊断报告 (位于右侧监控侧栏，纯监控只读显示)
function renderAnomaliesOnly() {
    const anomContainer = document.getElementById("anomalyListContainer");
    if (!anomContainer) return;
    const anomalies = appState.anomalies || [];

    const anomHeaderTag = document.getElementById("anomalyHeaderTag");
    if (anomHeaderTag) {
        anomHeaderTag.textContent = `${anomalies.length} 异常`;
        anomHeaderTag.className = anomalies.length > 0 ? "tag tag-danger" : "tag tag-active";
    }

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

// 进行中的更新轮询定时器: toolId -> intervalId
const activeUpdatePollers = {};

async function executeSingleToolUpdate(toolId) {
    const btn = document.getElementById(`btn_tool_upd_${toolId}`);
    const statusEl = document.getElementById(`tool_upd_status_${toolId}`);

    if (btn) {
        btn.disabled = true;
        btn.innerHTML = `${ICONS.download}<span>准备中...</span>`;
    }
    if (statusEl) {
        statusEl.style.display = "inline-block";
        statusEl.style.color = "var(--c-active)";
        statusEl.textContent = "正在排查进程并初始化下载...";
    }

    try {
        const res = await apiCall(`/api/tools/${toolId}/execute-update`, "POST");
        if (!res.success && res.status !== "started") {
            showToast(res.error || "启动更新未完成", "#ef4444");
            if (statusEl) statusEl.textContent = res.error || "更新启动失败";
            if (btn) {
                btn.disabled = false;
                btn.innerHTML = `${ICONS.download}<span>更新</span>`;
            }
            return;
        }

        showToast(res.message || "已在后台启动自动更新下载任务", "#3b82f6");

        // 启动轮询更新进度
        if (activeUpdatePollers[toolId]) {
            clearInterval(activeUpdatePollers[toolId]);
        }

        activeUpdatePollers[toolId] = setInterval(async () => {
            try {
                const prog = await apiCall(`/api/tools/${toolId}/update-progress`, "GET");
                const curBtn = document.getElementById(`btn_tool_upd_${toolId}`);
                const curStatus = document.getElementById(`tool_upd_status_${toolId}`);

                if (prog.status === "downloading") {
                    const text = `下载中 ${prog.percent}% (${prog.speed_str || ""})`;
                    if (curStatus) curStatus.textContent = text;
                    if (curBtn) curBtn.innerHTML = `${ICONS.download}<span>${prog.percent}%</span>`;
                } else if (prog.status === "extracting") {
                    if (curStatus) curStatus.textContent = "解压并覆盖安装中...";
                    if (curBtn) curBtn.innerHTML = `${ICONS.download}<span>安装中</span>`;
                } else if (prog.status === "completed") {
                    clearInterval(activeUpdatePollers[toolId]);
                    delete activeUpdatePollers[toolId];
                    if (curStatus) {
                        curStatus.style.color = "#10b981";
                        curStatus.textContent = "更新成功！";
                    }
                    if (curBtn) {
                        curBtn.disabled = false;
                        curBtn.innerHTML = `${ICONS.download}<span>更新</span>`;
                    }
                    showToast(prog.message || "更新成功完成！", "#10b981");
                    refreshState();
                    setTimeout(() => {
                        if (curStatus) curStatus.style.display = "none";
                    }, 4000);
                } else if (prog.status === "failed") {
                    clearInterval(activeUpdatePollers[toolId]);
                    delete activeUpdatePollers[toolId];
                    if (curStatus) {
                        curStatus.style.color = "#ef4444";
                        curStatus.textContent = prog.error || "更新失败";
                    }
                    if (curBtn) {
                        curBtn.disabled = false;
                        curBtn.innerHTML = `${ICONS.download}<span>更新</span>`;
                    }
                    showToast(prog.error || "更新失败", "#ef4444");
                }
            } catch (err) {
                console.warn("查询更新进度失败", err);
            }
        }, 1000);

    } catch (e) {
        showToast("执行更新失败: " + e.message, "#ef4444");
        if (statusEl) statusEl.textContent = "更新请求出错";
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = `${ICONS.download}<span>更新</span>`;
        }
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
    const density = getGabSelectVal("setUiDensity") || "standard";
    const fontSize = getGabSelectVal("setTerminalFontSize") || "13";
    document.body.classList.toggle("density-compact", density === "compact");
    document.documentElement.style.setProperty("--terminal-font-size", `${fontSize}px`);
}

function openGlobalSettingsModal() {
    switchView("settings");
    refreshDisplayMetrics();
}

async function refreshDisplayMetrics() {
    try {
        const m = await apiCall("/api/window/metrics");
        const el = document.getElementById("displayMetricsText");
        if (el) {
            el.textContent = `主屏物理: ${m.screen_w}×${m.screen_h} | 系统缩放: ${Math.round(m.scale * 100)}% (${m.dpi} DPI) | 逻辑工作区: ${m.logical_work_w}×${m.logical_work_h} 像素`;
        }
    } catch (e) {
        console.warn("读取显示器参数失败", e);
    }
}

async function applyWindowSizeNow() {
    const w = parseInt(document.getElementById("setWinWidth")?.value || "1440", 10);
    const h = parseInt(document.getElementById("setWinHeight")?.value || "960", 10);
    try {
        const res = await apiCall("/api/window/resize", "POST", { width: w, height: h });
        showToast(`已调整桌面窗口尺寸: ${res.logical_size || (w + '×' + h)} (DPI: ${Math.round(res.scale * 100)}%)`, "#10b981");
        refreshDisplayMetrics();
    } catch (e) {
        showToast("调整窗口尺寸失败: " + e.message, "#ef4444");
    }
}

async function minimizeDesktopWindow() {
    try {
        if (window.__TAURI__?.window) {
            await window.__TAURI__.window.getCurrentWindow().minimize();
            return;
        }
        await apiCall("/api/window/minimize", "POST");
    } catch (e) {
        showToast("最小化失败: " + e.message, "#ef4444");
    }
}

async function toggleMaximizeDesktopWindow() {
    try {
        if (window.__TAURI__?.window) {
            await window.__TAURI__.window.getCurrentWindow().toggleMaximize();
            return;
        }
        await apiCall("/api/window/maximize", "POST");
    } catch (e) {
        showToast("窗口状态切换失败: " + e.message, "#ef4444");
    }
}

async function closeDesktopWindow() {
    const choice = await showConfirmDialog({
        title: "关闭 GameAutomationBox",
        message: "后台服务当前以静默模式运行。您可以选择“仅关闭窗口”（后台继续驻留以支持定时任务与手机远程），或“彻底退出 GAB”。",
        cancelText: "取消",
        altText: "仅关闭窗口",
        confirmText: "彻底退出 GAB",
        isDanger: true
    });
    if (!choice) return;

    if (choice === "confirm") {
        try {
            await apiCall("/api/system/exit", "POST");
        } catch (e) {
            // 若后端已离线则直接关闭窗口
        }
    }

    try {
        if (window.__TAURI__?.window) {
            await window.__TAURI__.window.getCurrentWindow().close();
            return;
        }
        await apiCall("/api/window/close", "POST");
    } catch (e) {
        window.close();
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
    setGabSelectVal("setUiDensity", s.ui_density || "standard", true);
    setGabSelectVal("setTerminalFontSize", String(s.terminal_font_size || 13), true);
    setVal("setMaxLogLines", s.max_log_lines ?? 1500);
    setChk("setConfirmBeforeDelete", s.confirm_before_delete ?? true);

    setChk("setCheckUpdatesOnStartup", s.check_updates_on_startup ?? false);
    setChk("setAutoClearLogsOnRun", s.auto_clear_logs_on_run ?? false);
    setVal("setGithubProxyPrefix", s.github_proxy_prefix ?? "https://ghfast.top/");
    setVal("setHttpProxy", s.http_proxy ?? "");
}

async function saveGlobalSettingsFromUI() {
    const s = appState.config?.settings || {};
    const payload = {
        ...s,
        window_width: parseInt(document.getElementById("setWinWidth")?.value || "1920", 10),
        window_height: parseInt(document.getElementById("setWinHeight")?.value || "1080", 10),
        ui_density: getGabSelectVal("setUiDensity") || "standard",
        terminal_font_size: parseInt(getGabSelectVal("setTerminalFontSize") || "13", 10),
        max_log_lines: parseInt(document.getElementById("setMaxLogLines")?.value || "1500", 10),
        confirm_before_delete: document.getElementById("setConfirmBeforeDelete") ? document.getElementById("setConfirmBeforeDelete").checked : true,
        auto_scroll_terminal: isAutoScrollEnabled(),

        check_updates_on_startup: document.getElementById("setCheckUpdatesOnStartup") ? document.getElementById("setCheckUpdatesOnStartup").checked : false,
        auto_clear_logs_on_run: document.getElementById("setAutoClearLogsOnRun") ? document.getElementById("setAutoClearLogsOnRun").checked : false,
        github_proxy_prefix: document.getElementById("setGithubProxyPrefix") ? document.getElementById("setGithubProxyPrefix").value.trim() : "https://ghfast.top/",
        http_proxy: document.getElementById("setHttpProxy") ? document.getElementById("setHttpProxy").value.trim() : "",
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

/* ==============================================================================
   开放式脚本适配器中心逻辑 (Adapter Center - 阅览、编辑、测试)
   ============================================================================== */
let currentAdapters = [];
let activeAdapterId = null;
let currentAdapterTab = "preview";

async function openAdapterCenterModal(preferredId = null) {
    if (preferredId) activeAdapterId = preferredId;
    openModal("adapterCenterModal");
    await loadAdaptersList();
}

async function loadAdaptersList() {
    try {
        const res = await apiCall("/api/adapters");
        currentAdapters = res.adapters || [];
        appState.adapters = currentAdapters;
        const countSpan = document.getElementById("adapterCountSpan");
        if (countSpan) countSpan.textContent = currentAdapters.length;
        renderAdapterNavList();
        if (currentAdapters.length > 0) {
            const targetId = activeAdapterId && currentAdapters.some(a => a.adapter_id === activeAdapterId)
                ? activeAdapterId
                : currentAdapters[0].adapter_id;
            selectAdapter(targetId);
        }
    } catch (e) {
        showToast("加载适配器列表失败: " + e.message, "#ef4444");
    }
}

function renderAdapterNavList() {
    const container = document.getElementById("adapterNavList");
    if (!container) return;
    if (currentAdapters.length === 0) {
        container.innerHTML = `<div style="text-align:center; padding:20px; font-size:12px; color:var(--text-muted);">暂无已注册适配器</div>`;
        return;
    }
    container.innerHTML = currentAdapters.map(ad => `
        <div class="adapter-nav-item ${ad.adapter_id === activeAdapterId ? 'active' : ''}" onclick="selectAdapter('${escapeHtml(ad.adapter_id)}')">
            <div class="adapter-nav-title">
                <span style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap; max-width:160px;">${escapeHtml(ad.name)}</span>
                <span class="tag" style="font-size:10px; padding:1px 5px;">${ad.is_builtin ? '内置基准' : 'YAML扩展'}</span>
            </div>
            <div class="adapter-nav-sub">
                <span>ID: ${escapeHtml(ad.adapter_id)}</span> · <span>v${escapeHtml(ad.version)}</span>
            </div>
        </div>
    `).join("");
}

async function selectAdapter(adapterId) {
    activeAdapterId = adapterId;
    renderAdapterNavList();

    try {
        const res = await apiCall(`/api/adapters/${encodeURIComponent(adapterId)}`);
        const ad = res.adapter;
        if (!ad) return;

        document.getElementById("adapterActiveTitle").textContent = ad.name || adapterId;
        document.getElementById("adapterActiveTag").textContent = `${ad.adapter_id} · v${ad.version || '1.0.0'}`;
        document.getElementById("adapterActiveDesc").textContent = ad.description || "无详细描述";

        const isBuiltin = adapterId === "generic" || Boolean(ad.is_builtin);
        const btnDel = document.getElementById("btnDeleteAdapter");
        if (btnDel) {
            btnDel.style.display = isBuiltin ? "none" : "inline-flex";
        }
        const btnSave = document.getElementById("btnSaveAdapterYaml");
        if (btnSave) {
            btnSave.style.display = isBuiltin ? "none" : "inline-flex";
        }

        const txtYaml = document.getElementById("adapterYamlTextarea");
        if (txtYaml) {
            txtYaml.value = ad._raw_yaml || "";
            txtYaml.readOnly = isBuiltin;
        }

        renderAdapterVisualPreview(ad);
    } catch (e) {
        showToast("读取适配器详情失败: " + e.message, "#ef4444");
    }
}

function switchAdapterTab(tabName) {
    currentAdapterTab = tabName;
    document.querySelectorAll(".adapter-tab-item").forEach(el => {
        el.classList.toggle("active", el.id === `atab_${tabName}`);
    });
    document.getElementById("apane_preview").style.display = tabName === "preview" ? "flex" : "none";
    document.getElementById("apane_editor").style.display = tabName === "editor" ? "flex" : "none";
    document.getElementById("apane_test").style.display = tabName === "test" ? "flex" : "none";
}

function renderAdapterVisualPreview(ad) {
    const container = document.getElementById("adapterVisualContent");
    if (!container) return;

    const det = ad.detection || {};
    const obs = ad.observation || {};
    const ver = ad.versioning || {};
    const wd = obs.default_watchdog || {};
    const flags = ad.cli_parameters?.flags || [];

    const sigs = (det.signature_files || []).map(s => `<code style="background:#070a10; padding:2px 6px; border:1px solid #1e293b; color:#38bdf8;">${escapeHtml(s)}</code>`).join(" ");
    const cliExes = (det.cli_candidates || []).join(", ") || "自动扫描 (.exe / .py / .bat / .cmd)";
    const guiExes = (det.gui_candidates || []).join(", ") || "可选";
    const killProcs = (ad.runtime?.associated_processes || []).map(p => `<span class="tag tag-danger" style="font-size:11px;">${escapeHtml(p)}</span>`).join(" ");
    const logCands = (obs.candidate_log_paths || []).map(p => `<code>${escapeHtml(p)}</code>`).join(" ");
    const doneKws = (obs.complete_keywords || []).map(k => `<span class="tag tag-active" style="font-size:11px;">${escapeHtml(k)}</span>`).join(" ");
    const blockedKws = (obs.blocked_keywords || []).map(k => `<span class="tag tag-danger" style="font-size:11px;">${escapeHtml(k)}</span>`).join(" ");

    const flagsHtml = flags.length === 0
        ? `<div style="color:var(--text-muted); font-size:12px;">未显式声明固定参数（运行时将自动通过 <code>--help</code> 动态探测程序参数）。</div>`
        : `<table class="table" style="font-size:12px; margin-top:6px;">
            <thead>
                <tr>
                    <th style="width:140px;">参数 Flag</th>
                    <th style="width:160px;">控件标签</th>
                    <th>说明</th>
                    <th style="width:80px;">默认值</th>
                </tr>
            </thead>
            <tbody>
                ${flags.map(f => `
                    <tr>
                        <td><code style="color:#10b981;">${escapeHtml(f.flag)} ${escapeHtml(f.alias || '')}</code></td>
                        <td><strong>${escapeHtml(f.label || '')}</strong></td>
                        <td style="color:var(--text-secondary);">${escapeHtml(f.description || '')}</td>
                        <td>${f.default ? '<span style="color:#10b981;">开</span>' : '<span style="color:#64748b;">关</span>'}</td>
                    </tr>
                `).join("")}
            </tbody>
        </table>`;

    container.innerHTML = `
        <div style="display:grid; grid-template-columns: 1fr 1fr; gap:14px; margin-bottom:14px;">
            <div style="background:#141b2c; border:1px solid #1e293b; padding:12px;">
                <div style="font-size:11px; font-weight:700; color:#3b82f6; margin-bottom:6px;">[1] 识别与入口绑定 (Detection)</div>
                <div style="font-size:12px; margin-bottom:4px;"><strong>特征文件：</strong> ${sigs || '通用全目录扫描'}</div>
                <div style="font-size:12px; margin-bottom:4px;"><strong>CLI 入口候选：</strong> <code style="color:#10b981;">${escapeHtml(cliExes)}</code></div>
                <div style="font-size:12px;"><strong>GUI 入口候选：</strong> <code style="color:#94a3b8;">${escapeHtml(guiExes)}</code></div>
            </div>

            <div style="background:#141b2c; border:1px solid #1e293b; padding:12px;">
                <div style="font-size:11px; font-weight:700; color:#10b981; margin-bottom:6px;">[2] 状态感知与看门狗契约 (Observation)</div>
                <div style="font-size:12px; margin-bottom:4px;"><strong>候选外部日志：</strong> ${logCands || '仅控制台管道'}</div>
                <div style="font-size:12px; margin-bottom:4px;"><strong>完成词：</strong> ${doneKws || '无'} · <strong>阻塞词：</strong> ${blockedKws || '无'}</div>
                <div style="font-size:12px; color:var(--text-secondary);">
                    超时: ${wd.max_duration_minutes || 45}m · 静默: ${wd.log_idle_minutes || 10}m · 关联进程: ${killProcs || '无'}
                </div>
            </div>
        </div>

        <div style="background:#141b2c; border:1px solid #1e293b; padding:12px; margin-bottom:14px;">
            <div style="font-size:11px; font-weight:700; color:#10b981; margin-bottom:4px;">[3] 启动契约与 CLI 参数映射表 (支持 --help 补充探测)</div>
            ${flagsHtml}
        </div>

        <div style="background:#141b2c; border:1px solid #1e293b; padding:12px;">
            <div style="font-size:11px; font-weight:700; color:#94a3b8; margin-bottom:4px;">[4] 版本与配置契约 (Versioning & Schema)</div>
            <div style="font-size:12px; color:var(--text-secondary);">
                版本探测序: <code>${escapeHtml((ver.probe_order || []).join(" → ") || "git_head")}</code> ·
                更新方式: <code>${escapeHtml(ver.update_method || "github_release")}</code> ·
                结构化配置槽位: ${ad.config_schema?.supports_schema_edit ? "已启用" : "未声明 (纯命令行契约)"}
            </div>
        </div>
    `;
}

async function saveActiveAdapterYaml() {
    if (!activeAdapterId) return;
    const rawYaml = document.getElementById("adapterYamlTextarea")?.value;
    if (!rawYaml) {
        showToast("YAML 规则内容不可为空", "#ef4444");
        return;
    }

    try {
        const res = await apiCall(`/api/adapters/${encodeURIComponent(activeAdapterId)}`, "POST", { raw_yaml: rawYaml });
        showToast(res.message || "已保存适配器规范", "#10b981");
        await loadAdaptersList();
        await selectAdapter(activeAdapterId);
        renderToolsGrid();
    } catch (e) {
        showToast("保存失败: " + e.message, "#ef4444");
    }
}

async function promptCreateAdapter() {
    const aid = prompt("请输入新建适配器的英文ID (例如 my_game_script):", "");
    if (!aid || !aid.trim()) return;
    const name = prompt("请输入适配器显示名称:", aid.trim());
    if (!name || !name.trim()) return;
    const desc = prompt("请输入适配器用途简述 (选填):", "") || "";

    try {
        const res = await apiCall("/api/adapters/create", "POST", {
            adapter_id: aid.trim(),
            name: name.trim(),
            description: desc.trim()
        });
        showToast(res.message || "创建成功", "#10b981");
        await loadAdaptersList();
        await selectAdapter(res.adapter_id || aid.trim());
        switchAdapterTab("editor");
        renderToolsGrid();
    } catch (e) {
        showToast("新建适配器失败: " + e.message, "#ef4444");
    }
}

async function deleteActiveAdapter() {
    if (!activeAdapterId || activeAdapterId === "generic") return;
    const ok = await showConfirmDialog({
        title: "删除适配器",
        message: `确定要删除适配器 [${activeAdapterId}] 吗？此操作将移除其 YAML 规则文件。`,
        confirmText: "删除",
        isDanger: true
    });
    if (ok) {
        try {
            await apiCall(`/api/adapters/${encodeURIComponent(activeAdapterId)}`, "DELETE");
            showToast("已删除适配器", "#ef4444");
            activeAdapterId = null;
            await loadAdaptersList();
            renderToolsGrid();
        } catch (e) {
            showToast("删除失败: " + e.message, "#ef4444");
        }
    }
}

async function runAdapterDirectoryTest() {
    if (!activeAdapterId) return;
    const dir = document.getElementById("adapterTestDirInput")?.value?.trim();
    if (!dir) {
        showToast("请输入待测试的本地目录路径", "#ef4444");
        return;
    }

    const box = document.getElementById("adapterTestResultBox");
    const title = document.getElementById("adapterTestStatusTitle");
    const details = document.getElementById("adapterTestDetails");
    box.style.display = "block";
    title.textContent = "正在探测本地目录...";
    title.style.color = "#3b82f6";
    details.innerHTML = "";

    try {
        const res = await apiCall(`/api/adapters/${activeAdapterId}/test`, "POST", { root_dir: dir });
        if (res.matched) {
            title.textContent = "✓ 探测成功：该目录符合本适配器规范！";
            title.style.color = "#10b981";
        } else {
            title.textContent = "✗ 未能完全匹配：部分特征文件或可执行程序缺失";
            title.style.color = "#f59e0b";
        }

        details.innerHTML = `
            <div><strong>测试路径：</strong> <code>${escapeHtml(res.root_dir)}</code></div>
            <div><strong>诊断总结：</strong> ${escapeHtml(res.diagnostics || '')}</div>
            <div style="margin-top:6px;"><strong>命中特征文件 (${res.matched_signatures.length}/${res.total_signatures.length})：</strong> ${res.matched_signatures.map(s => `<span class="tag tag-success" style="font-size:11px;">${escapeHtml(s)}</span>`).join(" ") || '无'}</div>
            <div style="margin-top:6px;"><strong>发现的 CLI 程序：</strong> ${res.found_cli_executables.map(e => `<code>${escapeHtml(e)}</code>`).join(" ") || '无'}</div>
            <div style="margin-top:4px;"><strong>发现的 GUI 程序：</strong> ${res.found_gui_executables.map(e => `<code>${escapeHtml(e)}</code>`).join(" ") || '无'}</div>
        `;
    } catch (e) {
        title.textContent = "测试出错: " + e.message;
        title.style.color = "#ef4444";
    }
}

/* ==============================================================================
   安卓移动入口与远程控制管理 (Mobile PWA + LAN/Remote + QR)
   ============================================================================== */
let currentRemoteInfo = null;
let currentQrTargetUrl = "";

async function openRemotePortalModal() {
    openModal("remotePortalModal");
    await loadRemotePortalInfo();
}

async function loadRemotePortalInfo() {
    try {
        const info = await apiCall("/api/remote/info");
        currentRemoteInfo = info;
        renderRemotePortalInfo(info);
        await refreshSelectedRemoteQr();
    } catch (e) {
        showToast("读取远程入口状态失败: " + e.message, "#ef4444");
    }
}

function renderRemotePortalInfo(info) {
    if (!info) return;
    const badge = document.getElementById("remoteBindBadge");
    if (badge) {
        const isOpen = info.runtime_listen_host === "0.0.0.0";
        badge.className = isOpen ? "tag tag-active" : "tag";
        badge.textContent = isOpen
            ? `局域网/远程监听中 (0.0.0.0:${info.runtime_port})`
            : `仅本机监听 (127.0.0.1:${info.runtime_port})`;
    }

    const notice = document.getElementById("remoteRestartNotice");
    if (notice) {
        notice.style.display = info.needs_restart ? "flex" : "none";
    }

    const chkEnabled = document.getElementById("remEnabledChk");
    const chkPin = document.getElementById("remRequirePinChk");
    const pinInput = document.getElementById("remPinInput");
    const customInput = document.getElementById("remCustomUrlInput");
    if (chkEnabled) chkEnabled.checked = Boolean(info.enabled);
    if (chkPin) chkPin.checked = Boolean(info.require_pin);
    if (pinInput && info.is_local) pinInput.value = info.pin_code || "";
    if (customInput) customInput.value = info.custom_remote_url || "";

    const fwText = document.getElementById("remFirewallText");
    const fwBtn = document.getElementById("remFirewallBtn");
    if (fwText && info.firewall) {
        fwText.textContent = info.firewall.message || "-";
        fwText.style.color = info.firewall.allowed ? "#10b981" : "#f59e0b";
    }
    if (fwBtn && info.firewall) {
        fwBtn.textContent = info.firewall.allowed ? "重新放行" : "一键放行端口";
    }

    const endpoints = info.endpoints || [];
    const epOpts = endpoints.map(ep => ({
        value: ep.base_url,
        label: `${ep.label} (${ep.base_url})`
    }));
    const prevVal = getGabSelectVal("remoteEndpointSelect");
    const chosenVal = epOpts.some(o => o.value === prevVal)
        ? prevVal
        : (epOpts[0]?.value || `http://127.0.0.1:${info.runtime_port || 8765}`);

    mountGabSelect("remoteEndpointSelect", epOpts, chosenVal, () => refreshSelectedRemoteQr());
}

function onRemoteFieldPreviewChange() {
    if (!currentRemoteInfo) return;
    const enabled = Boolean(document.getElementById("remEnabledChk")?.checked);
    const runtimeOpen = currentRemoteInfo.runtime_listen_host === "0.0.0.0";
    const notice = document.getElementById("remoteRestartNotice");
    if (notice) {
        notice.style.display = (enabled !== runtimeOpen) ? "flex" : "none";
    }
}

async function refreshSelectedRemoteQr() {
    const baseUrl = getGabSelectVal("remoteEndpointSelect");
    const withPair = Boolean(document.getElementById("remWithPairChk")?.checked);
    const qrBox = document.getElementById("remoteQrBox");
    const urlText = document.getElementById("remoteQrUrlText");
    if (!baseUrl || !qrBox) return;

    try {
        const res = await apiCall("/api/remote/pairing-qr", "POST", {
            base_url: baseUrl,
            with_pairing_code: withPair
        });
        currentQrTargetUrl = res.url || "";
        qrBox.innerHTML = res.svg || "";
        if (urlText) {
            urlText.textContent = withPair
                ? `${currentQrTargetUrl}  (5分钟内免密有效)`
                : currentQrTargetUrl;
        }
    } catch (e) {
        qrBox.innerHTML = `<span style="font-size:12px; color:#ef4444; padding:12px; text-align:center;">${escapeHtml(e.message)}</span>`;
    }
}

async function saveRemotePortalConfig(andRestart = false) {
    const enabled = Boolean(document.getElementById("remEnabledChk")?.checked);
    const requirePin = Boolean(document.getElementById("remRequirePinChk")?.checked);
    const pinCode = (document.getElementById("remPinInput")?.value || "").trim();
    const customUrl = (document.getElementById("remCustomUrlInput")?.value || "").trim();

    try {
        const info = await apiCall("/api/remote/config", "POST", {
            enabled,
            require_pin: requirePin,
            pin_code: pinCode,
            custom_remote_url: customUrl,
            token_ttl_hours: currentRemoteInfo?.token_ttl_hours || 168
        });
        currentRemoteInfo = info;
        renderRemotePortalInfo(info);
        await refreshSelectedRemoteQr();
        refreshState();
        showToast("已保存安卓远程接入配置", "#10b981");

        if (andRestart) {
            await restartGabRemoteBinding();
        }
    } catch (e) {
        showToast("保存失败: " + e.message, "#ef4444");
    }
}

async function regenerateRemotePinNow() {
    try {
        const info = await apiCall("/api/remote/generate-pin", "POST");
        currentRemoteInfo = info;
        renderRemotePortalInfo(info);
        showToast(`已生成新口令: ${info.pin_code}`, "#10b981");
    } catch (e) {
        showToast("生成口令失败: " + e.message, "#ef4444");
    }
}

async function allowRemoteFirewallNow() {
    try {
        const res = await apiCall("/api/remote/firewall-allow", "POST");
        if (res.success) {
            showToast(res.message || "已放行防火墙端口", "#10b981");
            await loadRemotePortalInfo();
        } else {
            showToast(res.error || "放行失败", "#ef4444");
        }
    } catch (e) {
        showToast("放行防火墙失败: " + e.message, "#ef4444");
    }
}

async function restartGabRemoteBinding() {
    try {
        showToast("正在平滑重启监听服务...", "#3b82f6");
        await apiCall("/api/remote/restart-server", "POST");
    } catch (e) { }

    // 等待新服务就绪后自动回刷状态
    for (let i = 0; i < 10; i++) {
        await new Promise(r => setTimeout(r, 750));
        try {
            const info = await apiCall("/api/remote/info");
            currentRemoteInfo = info;
            renderRemotePortalInfo(info);
            await refreshSelectedRemoteQr();
            await refreshState();
            showToast("监听服务已重启并生效", "#10b981");
            return;
        } catch (err) { }
    }
    showToast("请稍后手动刷新页面确认服务状态", "#f59e0b");
}

async function copyRemoteMobileUrl() {
    const url = currentQrTargetUrl || `${getGabSelectVal("remoteEndpointSelect")}/m`;
    if (!url) return;
    try {
        await navigator.clipboard.writeText(url);
        showToast("已复制手机端访问链接", "#10b981");
    } catch (e) {
        showToast("复制失败，请手动选中链接复制", "#f59e0b");
    }
}

function previewMobilePortalLocally() {
    const port = currentRemoteInfo?.runtime_port || 8765;
    window.open(`http://127.0.0.1:${port}/m`, "_blank", "width=430,height=860");
}

// -------------------------------------------------------------------------
// 极简内嵌 WebUI 窗口 (直接加载脚本库中填写的 web_ui_url，支持一键启动独立 Web 服务)
// -------------------------------------------------------------------------
let activeWebuiToolId = localStorage.getItem("gab_active_webui_tool_id") || "";
const webuiSessionUrls = {};

function getToolsWithWebUi() {
    return (appState.config?.tools || []).filter(t =>
        (t.web_ui_url || "").trim().length > 0 || (t.web_ui_start_cmd || "").trim().length > 0
    );
}

function normalizeWebUiUrl(raw) {
    const val = (raw || "").trim();
    if (!val) return "";
    return /^https?:\/\//i.test(val) ? val : `http://${val}`;
}

function getEffectiveWebUiUrl(tool) {
    if (!tool) return "";
    if (webuiSessionUrls[tool.id]) return normalizeWebUiUrl(webuiSessionUrls[tool.id]);
    return normalizeWebUiUrl(tool.web_ui_url);
}

function openToolWebUiInGab(toolId) {
    delete webuiSessionUrls[toolId];
    activeWebuiToolId = toolId;
    localStorage.setItem("gab_active_webui_tool_id", toolId);
    switchView("webui");
}

function restoreConfiguredWebUiUrl(toolId) {
    delete webuiSessionUrls[toolId];
    renderSimpleWebuiView();
}

async function startAndOpenToolWebService(toolId) {
    const tool = (appState.config?.tools || []).find(t => t.id === toolId);
    if (!tool) return;
    showToast(`正在启动 [${tool.name}] 独立 Web 服务...`, "#3b82f6");
    try {
        const res = await apiCall(`/api/tools/${encodeURIComponent(toolId)}/start-web-editor`, "POST");
        if (!res.success) {
            showToast(res.error || "启动 Web 服务失败", "#ef4444");
            return;
        }
        if (res.url) {
            webuiSessionUrls[toolId] = res.url;
        }
        await refreshState();
        activeWebuiToolId = toolId;
        localStorage.setItem("gab_active_webui_tool_id", toolId);
        switchView("webui");
        showToast(res.message || "独立 Web 服务已就绪", "#10b981");
    } catch (e) {
        showToast(`启动 Web 服务失败: ${e.message}`, "#ef4444");
    }
}

function selectSimpleWebuiTab(toolId) {
    activeWebuiToolId = toolId;
    localStorage.setItem("gab_active_webui_tool_id", toolId);
    renderSimpleWebuiView();
}

function reloadSimpleWebuiFrame() {
    const tools = getToolsWithWebUi();
    const active = tools.find(t => t.id === activeWebuiToolId) || tools[0];
    if (!active) return;
    const url = getEffectiveWebUiUrl(active);
    const iframe = document.getElementById("simpleWebuiFrame");
    if (iframe && url) {
        iframe.src = "about:blank";
        setTimeout(() => { iframe.src = url; }, 40);
    }
}

async function launchToolClientFromWebui(toolId) {
    const btn = document.getElementById("btnWebuiLaunchClient");
    if (btn) btn.disabled = true;
    try {
        const res = await apiCall(`/api/tools/${encodeURIComponent(toolId)}/launch-gui?background=true`, "POST");
        if (res.success) {
            showToast(res.message || "已后台启动客户端", "#10b981");
            if (res.already_running) {
                reloadSimpleWebuiFrame();
            } else {
                // 等待客户端内嵌 Web 服务拉起后自动刷新页面
                setTimeout(() => {
                    if (activeWebuiToolId === toolId) reloadSimpleWebuiFrame();
                }, 3500);
                setTimeout(() => {
                    if (activeWebuiToolId === toolId) reloadSimpleWebuiFrame();
                }, 7000);
            }
        } else {
            showToast(res.error || "启动客户端失败", "#ef4444");
        }
    } catch (e) {
        showToast("启动客户端异常: " + e.message, "#ef4444");
    } finally {
        if (btn) btn.disabled = false;
    }
}

function renderSimpleWebuiView() {
    const tools = getToolsWithWebUi();
    const badge = document.getElementById("badgeWebuiCount");
    if (badge) {
        badge.textContent = String(tools.length);
        badge.classList.toggle("active", tools.length > 0);
    }

    const tabsEl = document.getElementById("webuiTabsContainer");
    const toolbarEl = document.getElementById("webuiToolbar");
    const viewportEl = document.getElementById("webuiViewport");
    if (!tabsEl || !toolbarEl || !viewportEl) return;

    if (!tools.length) {
        tabsEl.innerHTML = "";
        toolbarEl.innerHTML = `<span style="font-size:12px; color:var(--text-secondary);">暂无已配置 Web 地址的脚本</span>`;
        viewportEl.innerHTML = `
        <div style="flex:1; display:flex; align-items:center; justify-content:center; padding:24px;">
            <div style="background:var(--bg-card); border:1px solid var(--border-subtle); padding:20px 24px; max-width:460px;">
                <div style="font-size:14px; font-weight:700; margin-bottom:6px;">尚未配置 WebUI 地址</div>
                <div style="font-size:12.5px; color:var(--text-secondary); line-height:1.6;">
                    请在「脚本库」中对应脚本卡片的「基础属性 → Web 地址」填入网页地址并保存，即可在此直接内嵌打开。
                </div>
            </div>
        </div>`;
        return;
    }

    let active = tools.find(t => t.id === activeWebuiToolId);
    if (!active) {
        active = tools[0];
        activeWebuiToolId = active.id;
        localStorage.setItem("gab_active_webui_tool_id", activeWebuiToolId);
    }

    tabsEl.innerHTML = tools.map(t => {
        const isAct = t.id === active.id;
        return `
        <div class="game-tab-item ${isAct ? "active" : ""}" onclick="selectSimpleWebuiTab('${t.id}')" title="${escapeHtml(getEffectiveWebUiUrl(t) || t.web_ui_start_cmd || '')}">
            ${getToolAvatarHtml(t)}
            <span class="game-tab-name">${escapeHtml(t.name)}</span>
        </div>`;
    }).join("");

    const configuredUrl = normalizeWebUiUrl(active.web_ui_url);
    const targetUrl = getEffectiveWebUiUrl(active);
    const hasStartCmd = Boolean((active.web_ui_start_cmd || "").trim());
    const isUsingSessionUrl = Boolean(webuiSessionUrls[active.id] && configuredUrl && webuiSessionUrls[active.id] !== configuredUrl);

    toolbarEl.innerHTML = `
    <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap; min-width:0;">
        <span style="font-size:13px; font-weight:700; color:var(--text-primary);">${escapeHtml(active.name)}</span>
        ${targetUrl ? `<code style="font-size:11.5px; color:var(--text-secondary); user-select:text;">${escapeHtml(targetUrl)}</code>` : `<span class="tag">待启动服务</span>`}
    </div>
    <div style="display:flex; align-items:center; gap:7px;">
        <button id="btnWebuiLaunchClient" class="btn btn-primary btn-sm" onclick="launchToolClientFromWebui('${escapeHtml(active.id)}')" title="后台拉起该脚本客户端并在就绪后自动刷新页面">
            ${ICONS.play}
            <span>后台启动客户端</span>
        </button>
        <button class="btn btn-sm" onclick="reloadSimpleWebuiFrame()">
            ${ICONS.refresh}
            <span>刷新</span>
        </button>
        <a href="${escapeHtml(targetUrl)}" target="_blank" class="btn btn-sm" style="text-decoration:none;">
            ${ICONS.externalLink}
            <span>外部打开</span>
        </a>
    </div>`;

    if (!targetUrl) {
        viewportEl.innerHTML = `
        <div style="flex:1; display:flex; align-items:center; justify-content:center; padding:24px;">
            <div style="background:var(--bg-card); border:1px solid var(--border-subtle); padding:20px 24px; max-width:460px;">
                <div style="font-size:14px; font-weight:700; margin-bottom:6px;">${escapeHtml(active.name)} 尚未填写 Web 地址</div>
                <div style="font-size:12.5px; color:var(--text-secondary); line-height:1.6; margin-bottom:12px;">
                    可点击上方「启动 Web 服务」拉起独立服务，或在「脚本库 → 基础属性」填写 Web 地址。
                </div>
                ${hasStartCmd ? `<button class="btn btn-primary btn-sm" onclick="startAndOpenToolWebService('${active.id}')">${ICONS.zap} <span>启动 Web 服务</span></button>` : ""}
            </div>
        </div>`;
        return;
    }

    const existing = document.getElementById("simpleWebuiFrame");
    if (existing && existing.getAttribute("data-tool-id") === active.id && existing.getAttribute("data-url") === targetUrl) {
        return;
    }
    viewportEl.innerHTML = `<iframe id="simpleWebuiFrame" class="webui-iframe" data-tool-id="${escapeHtml(active.id)}" data-url="${escapeHtml(targetUrl)}" src="${escapeHtml(targetUrl)}"></iframe>`;
}


