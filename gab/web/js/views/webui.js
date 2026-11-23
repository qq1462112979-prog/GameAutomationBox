import { appState, uiState } from "../core/state.js";
import { apiCall, refreshState } from "../core/api.js";
import { escapeHtml, showToast, getToolAvatarHtml, resolveToolTakeoverMode } from "../core/utils.js";
import { ICONS } from "../ui/icons.js";
import { syncTabsTray, toggleTabsPopover, closeAllTabsPopovers } from "../ui/tabs_tray.js";
import { animateTabEnter } from "../ui/motion.js";

const nativeChildState = {
    unsupported: false,
    desiredVisible: false,
    targetUrl: "",
    mountedUrl: "",
    visible: false,
    lastRectKey: "",
    syncRaf: 0,
    syncTimer: 0,
    observersReady: false,
    mountPromise: null
};

function getTauriInvokeFn() {
    if (typeof window === "undefined") return null;
    if (typeof window.__TAURI_INTERNALS__?.invoke === "function") {
        return window.__TAURI_INTERNALS__.invoke;
    }
    if (typeof window.__TAURI__?.core?.invoke === "function") {
        return window.__TAURI__.core.invoke;
    }
    return null;
}

export function canUseNativeChildWebview() {
    return !nativeChildState.unsupported && Boolean(getTauriInvokeFn());
}

function isWebuiViewActive() {
    return Boolean(document.getElementById("view-webui")?.classList.contains("active"));
}

function hasBlockingOverlay() {
    return Boolean(document.querySelector(".modal-backdrop.open, .gab-context-menu.open, .tabs-tray-popover.open"));
}

function measureViewportBounds() {
    const vp = document.getElementById("webuiViewport");
    if (!vp) return null;
    const rect = vp.getBoundingClientRect();
    const x = Math.max(0, Math.round(rect.left));
    const y = Math.max(0, Math.round(rect.top));
    const width = Math.round(rect.width);
    const height = Math.round(rect.height);
    if (width < 40 || height < 40) return null;
    return { x, y, width, height, key: `${x},${y},${width},${height}` };
}

async function hideNativeChildImmediate() {
    const invoke = getTauriInvokeFn();
    if (!invoke || !nativeChildState.mountedUrl || !nativeChildState.visible) return;
    nativeChildState.visible = false;
    try {
        await invoke("set_child_webview_visible", { visible: false });
    } catch (_) {}
}

export async function closeNativeWebuiChild() {
    nativeChildState.desiredVisible = false;
    nativeChildState.targetUrl = "";
    nativeChildState.mountedUrl = "";
    nativeChildState.visible = false;
    nativeChildState.lastRectKey = "";
    const invoke = getTauriInvokeFn();
    if (!invoke || nativeChildState.unsupported) return;
    try {
        await invoke("close_child_webview");
    } catch (_) {}
}

async function syncNativeChildNow(forceReload = false) {
    const invoke = getTauriInvokeFn();
    if (!invoke || nativeChildState.unsupported) return;

    const shouldShow = Boolean(
        nativeChildState.desiredVisible &&
        nativeChildState.targetUrl &&
        isWebuiViewActive() &&
        !hasBlockingOverlay()
    );

    if (!shouldShow) {
        await hideNativeChildImmediate();
        return;
    }

    const bounds = measureViewportBounds();
    if (!bounds) {
        await hideNativeChildImmediate();
        return;
    }

    const needMountOrNav = !nativeChildState.mountedUrl ||
        nativeChildState.mountedUrl !== nativeChildState.targetUrl ||
        forceReload;

    if (needMountOrNav) {
        if (nativeChildState.mountPromise) return;
        const targetUrl = nativeChildState.targetUrl;
        nativeChildState.mountPromise = (async () => {
            try {
                await invoke("mount_child_webview", {
                    url: targetUrl,
                    x: bounds.x,
                    y: bounds.y,
                    width: bounds.width,
                    height: bounds.height,
                    forceReload: Boolean(forceReload)
                });
                nativeChildState.mountedUrl = targetUrl;
                nativeChildState.lastRectKey = bounds.key;
                nativeChildState.visible = true;
                if (!isWebuiViewActive() || hasBlockingOverlay() || !nativeChildState.desiredVisible) {
                    await hideNativeChildImmediate();
                }
            } catch (e) {
                nativeChildState.unsupported = true;
                nativeChildState.mountedUrl = "";
                nativeChildState.visible = false;
                renderSimpleWebuiView();
            } finally {
                nativeChildState.mountPromise = null;
            }
        })();
        await nativeChildState.mountPromise;
        return;
    }

    try {
        if (nativeChildState.lastRectKey !== bounds.key) {
            await invoke("resize_child_webview", {
                x: bounds.x,
                y: bounds.y,
                width: bounds.width,
                height: bounds.height
            });
            nativeChildState.lastRectKey = bounds.key;
        }
        if (!nativeChildState.visible) {
            await invoke("set_child_webview_visible", { visible: true });
            nativeChildState.visible = true;
        }
    } catch (_) {}
}

export function scheduleNativeWebuiSync(delayMs = 0) {
    if (!canUseNativeChildWebview()) return;
    if (!isWebuiViewActive() || hasBlockingOverlay() || !nativeChildState.desiredVisible) {
        hideNativeChildImmediate();
    }
    if (nativeChildState.syncRaf) cancelAnimationFrame(nativeChildState.syncRaf);
    nativeChildState.syncRaf = requestAnimationFrame(() => {
        nativeChildState.syncRaf = 0;
        syncNativeChildNow(false);
    });
    if (delayMs > 0) {
        clearTimeout(nativeChildState.syncTimer);
        nativeChildState.syncTimer = setTimeout(() => {
            syncNativeChildNow(false);
        }, delayMs);
    }
}

export function initWebuiViewportSync() {
    if (nativeChildState.observersReady) return;
    nativeChildState.observersReady = true;

    const vp = document.getElementById("webuiViewport");
    if (vp && typeof ResizeObserver !== "undefined") {
        const ro = new ResizeObserver(() => scheduleNativeWebuiSync(0));
        ro.observe(vp);
    }

    window.addEventListener("resize", () => scheduleNativeWebuiSync(60));

    if (typeof MutationObserver !== "undefined" && document.body) {
        const mo = new MutationObserver((mutations) => {
            for (const m of mutations) {
                if (m.type === "attributes" && m.attributeName === "class") {
                    const target = m.target;
                    if (!(target instanceof Element)) continue;
                    if (
                        target.id === "view-webui" ||
                        target.id === "leftAppSidebar" ||
                        target.id === "rightMonitorSidebar" ||
                        target.id === "gabContextMenu" ||
                        target.classList.contains("modal-backdrop") ||
                        target.classList.contains("gab-context-menu") ||
                        target.classList.contains("tabs-tray-popover")
                    ) {
                        const needTransitionDelay =
                            target.id === "leftAppSidebar" || target.id === "rightMonitorSidebar";
                        scheduleNativeWebuiSync(needTransitionDelay ? 240 : 0);
                        break;
                    }
                }
            }
        });
        mo.observe(document.body, { attributes: true, subtree: true, attributeFilter: ["class"] });
    }
}

export function getToolsWithWebUi() {
    return (appState.config?.tools || []).filter(t => {
        const mode = resolveToolTakeoverMode(t);
        if (mode === "none") return false;
        return mode === "webui" || (t.web_ui_url || "").trim().length > 0;
    });
}

export function normalizeWebUiUrl(raw) {
    const val = (raw || "").trim();
    if (!val) return "";
    return /^https?:\/\//i.test(val) ? val : `http://${val}`;
}

export function getEffectiveWebUiUrl(tool) {
    if (!tool) return "";
    if (uiState.webuiSessionUrls[tool.id]) return normalizeWebUiUrl(uiState.webuiSessionUrls[tool.id]);
    return normalizeWebUiUrl(tool.web_ui_url);
}

export async function takeoverToolWebService(toolId, autoStart = true) {
    const prev = uiState.webuiStatusByTool[toolId] || {};
    uiState.webuiStatusByTool[toolId] = { ...prev, loading: true, probed: true };
    renderSimpleWebuiView();

    try {
        const res = await apiCall(
            `/api/tools/${encodeURIComponent(toolId)}/web-takeover?auto_start=${autoStart ? "true" : "false"}`,
            "POST"
        );
        if (!res.success) {
            uiState.webuiStatusByTool[toolId] = {
                ...prev,
                ready: false,
                loading: false,
                probed: true
            };
            renderSimpleWebuiView();
            if (autoStart) showToast(res.error || "拉起并接管 Web 服务失败", "#ef4444");
            return res;
        }

        if (res.url) {
            uiState.webuiSessionUrls[toolId] = res.url;
        }
        uiState.webuiStatusByTool[toolId] = {
            ready: Boolean(res.ready),
            pid: res.pid || null,
            port: res.port || null,
            embeddable: res.embeddable !== false,
            block_reason: res.block_reason || "",
            managed_by_gab: Boolean(res.managed_by_gab),
            launch_mode: res.launch_mode || "gui",
            loading: false,
            probed: true
        };

        if (autoStart) {
            await refreshState();
            showToast(res.message || "Web 服务状态已更新", res.ready ? "#10b981" : "#3b82f6");
        }
        renderSimpleWebuiView();
        return res;
    } catch (e) {
        uiState.webuiStatusByTool[toolId] = {
            ...prev,
            loading: false,
            probed: true
        };
        renderSimpleWebuiView();
        if (autoStart) showToast(`接管 Web 服务异常: ${e.message}`, "#ef4444");
        return null;
    }
}

function _persistOpenWebuiTabs() {
    try {
        localStorage.setItem("gab_open_webui_tool_ids", JSON.stringify(uiState.openWebuiToolIds || []));
        localStorage.setItem("gab_active_webui_tool_id", uiState.activeWebuiToolId || "");
    } catch (_) {}
}

function _isWebuiToolOnline(toolId) {
    const runInfo = appState.running_tools?.[toolId];
    const presence = uiState.toolPresence?.[toolId];
    const st = uiState.webuiStatusByTool?.[toolId];
    return Boolean(
        (runInfo && runInfo.run_kind === "service")
        || presence?.web_running
        || st?.ready
    );
}

export function openWebuiTab(toolId, autoStart = false) {
    if (!toolId) return;
    if (!Array.isArray(uiState.openWebuiToolIds)) uiState.openWebuiToolIds = [];
    if (!uiState.openWebuiToolIds.includes(toolId)) {
        uiState.openWebuiToolIds.push(toolId);
    }
    uiState.activeWebuiToolId = toolId;
    _persistOpenWebuiTabs();
    closeAllTabsPopovers();
    renderSimpleWebuiView();
    const st = uiState.webuiStatusByTool[toolId];
    if (autoStart || !st || !st.probed) {
        takeoverToolWebService(toolId, autoStart);
    }
}

export function closeWebuiTab(toolId, event = null) {
    if (event) event.stopPropagation();
    const list = Array.isArray(uiState.openWebuiToolIds) ? uiState.openWebuiToolIds : [];
    const idx = list.indexOf(toolId);
    if (idx === -1) return;
    list.splice(idx, 1);
    uiState.openWebuiToolIds = list;
    if (uiState.activeWebuiToolId === toolId) {
        const nextToolId = list[idx] || list[idx - 1] || "";
        uiState.activeWebuiToolId = nextToolId;
        if (!nextToolId) {
            closeNativeWebuiChild();
        }
    }
    _persistOpenWebuiTabs();
    closeAllTabsPopovers();
    renderSimpleWebuiView();
}

export function openToolWebUiInGab(toolId, autoStart = true) {
    delete uiState.webuiSessionUrls[toolId];
    if (!Array.isArray(uiState.openWebuiToolIds)) uiState.openWebuiToolIds = [];
    if (!uiState.openWebuiToolIds.includes(toolId)) {
        uiState.openWebuiToolIds.push(toolId);
    }
    uiState.activeWebuiToolId = toolId;
    _persistOpenWebuiTabs();
    switchView("webui");
    takeoverToolWebService(toolId, autoStart);
}

export function restoreConfiguredWebUiUrl(toolId) {
    delete uiState.webuiSessionUrls[toolId];
    renderSimpleWebuiView();
}

export function selectSimpleWebuiTab(toolId) {
    const changed = uiState.activeWebuiToolId !== toolId;
    uiState.activeWebuiToolId = toolId;
    _persistOpenWebuiTabs();
    renderSimpleWebuiView();
    if (changed) {
        animateTabEnter([
            document.getElementById("webuiToolbar"),
            document.getElementById("webuiViewport")
        ]);
    }
    const st = uiState.webuiStatusByTool[toolId];
    if (!st || !st.probed) {
        takeoverToolWebService(toolId, false);
    }
}

export function toggleWebuiTabsMenu(mode = "picker", event = null) {
    const allTools = getToolsWithWebUi();
    const openSet = new Set(uiState.openWebuiToolIds || []);
    const targetTools = mode === "opened"
        ? (uiState.openWebuiToolIds || []).map(id => allTools.find(t => t.id === id)).filter(Boolean)
        : allTools;
    const title = mode === "opened"
        ? `已打开 WebUI 标签 (${targetTools.length})`
        : `按需打开 WebUI (${allTools.length})`;
    const rows = targetTools.map(t => {
        const isOnline = _isWebuiToolOnline(t.id);
        const isOpened = openSet.has(t.id);
        const isActive = mode === "opened" && t.id === uiState.activeWebuiToolId;
        const clickAction = mode === "opened"
            ? `closeAllTabsPopovers(); selectSimpleWebuiTab('${escapeHtml(t.id)}')`
            : `openWebuiTab('${escapeHtml(t.id)}', false)`;
        return `
        <button type="button" class="tabs-popover-item ${isActive ? "active" : ""}" onclick="${clickAction}" title="${escapeHtml(getEffectiveWebUiUrl(t) || "")}">
            <span class="tabs-popover-item-left">
                ${getToolAvatarHtml(t)}
                <span class="tabs-popover-item-name">${escapeHtml(t.name)}</span>
            </span>
            <span class="tag adapter-tag-sm ${isOnline ? "tag-active" : ""}">${isOnline ? "在线" : (isOpened ? "已打开" : "未启动")}</span>
        </button>`;
    });
    const html = rows.length
        ? `<div class="tabs-popover-title">${title}</div>${rows.join("")}`
        : `<div class="tabs-popover-title">暂无可选 WebUI 工具</div>`;
    toggleTabsPopover("webuiTabsMenu", html, event, mode);
}

export async function reloadSimpleWebuiFrame() {
    const tools = getToolsWithWebUi();
    const active = tools.find(t => t.id === uiState.activeWebuiToolId) || tools[0];
    if (!active) return;

    const res = await takeoverToolWebService(active.id, false);
    const url = getEffectiveWebUiUrl(active);
    if (canUseNativeChildWebview()) {
        if (url && (!res || res.ready !== false)) {
            nativeChildState.desiredVisible = true;
            nativeChildState.targetUrl = url;
            await syncNativeChildNow(true);
        }
        return;
    }

    const iframe = document.getElementById("simpleWebuiFrame");
    if (iframe && url && (!res || res.embeddable !== false)) {
        iframe.src = "about:blank";
        setTimeout(() => { iframe.src = url; }, 40);
    }
}

export async function stopToolWebServiceFromWebui(toolId) {
    try {
        const res = await apiCall(`/api/tools/${encodeURIComponent(toolId)}/stop-web-service`, "POST");
        if (res.success) {
            await closeNativeWebuiChild();
            showToast(res.message || "已停止 Web 服务", "#10b981");
            uiState.webuiStatusByTool[toolId] = {
                ...(uiState.webuiStatusByTool[toolId] || {}),
                ready: false,
                pid: null,
                managed_by_gab: false,
                loading: false,
                probed: true
            };
            await refreshState();
            renderSimpleWebuiView();
        } else {
            showToast(res.error || "停止 Web 服务失败", "#ef4444");
        }
    } catch (e) {
        showToast(`停止服务异常: ${e.message}`, "#ef4444");
    }
}

export function renderSimpleWebuiView(forceRender = false) {
    const allTools = getToolsWithWebUi();
    const validIds = new Set(allTools.map(t => t.id));
    uiState.openWebuiToolIds = (uiState.openWebuiToolIds || []).filter(id => validIds.has(id));
    const openTools = uiState.openWebuiToolIds.map(id => allTools.find(t => t.id === id)).filter(Boolean);

    const badge = document.getElementById("badgeWebuiCount");
    if (badge) {
        badge.textContent = String(openTools.length);
        badge.classList.toggle("active", openTools.length > 0);
    }

    if (!forceRender && !isWebuiViewActive()) {
        return;
    }

    const tabsEl = document.getElementById("webuiTabsContainer");
    const toolbarEl = document.getElementById("webuiToolbar");
    const viewportEl = document.getElementById("webuiViewport");
    if (!tabsEl || !toolbarEl || !viewportEl) return;

    if (!allTools.length) {
        nativeChildState.desiredVisible = false;
        nativeChildState.targetUrl = "";
        scheduleNativeWebuiSync(0);
        tabsEl.innerHTML = "";
        syncTabsTray("webuiTabsTray", false);
        toolbarEl.innerHTML = `<span class="webui-toolbar-hint">暂无已配置 Web 地址的脚本</span>`;
        viewportEl.innerHTML = `
        <div class="webui-empty-wrap">
            <div class="webui-empty-card">
                <div class="webui-empty-title">暂无可用 WebUI</div>
                <div class="webui-empty-desc">
                    请在「脚本库 → 基础属性」填写或探测脚本的 Web 地址。
                </div>
            </div>
        </div>`;
        return;
    }

    if (!openTools.length) {
        nativeChildState.desiredVisible = false;
        nativeChildState.targetUrl = "";
        scheduleNativeWebuiSync(0);
        tabsEl.innerHTML = "";
        syncTabsTray("webuiTabsTray", false);
        toolbarEl.innerHTML = `
        <div class="webui-toolbar-left">
            <span class="webui-toolbar-title">WebUI 工具列表</span>
            <span class="webui-toolbar-hint">共 ${allTools.length} 个可用工具</span>
        </div>`;
        viewportEl.innerHTML = `
        <div class="webui-launcher-wrap">
            <div class="webui-launcher-grid">
                ${allTools.map(t => {
                    const url = getEffectiveWebUiUrl(t);
                    const isOnline = _isWebuiToolOnline(t.id);
                    return `
                    <div class="webui-launcher-card">
                        <div class="webui-launcher-head">
                            <div class="webui-launcher-title-wrap">
                                ${getToolAvatarHtml(t)}
                                <span class="webui-launcher-title" title="${escapeHtml(t.name)}">${escapeHtml(t.name)}</span>
                            </div>
                            <span class="tag adapter-tag-sm ${isOnline ? "tag-active" : ""}">${isOnline ? "在线" : "未启动"}</span>
                        </div>
                        <code class="webui-url-code">${escapeHtml(url || "等待探测端口")}</code>
                        <div class="webui-launcher-actions">
                            <button type="button" class="btn btn-sm u-flex-1" onclick="openWebuiTab('${escapeHtml(t.id)}', false)">仅打开标签</button>
                            <button type="button" class="btn btn-primary btn-sm u-flex-1" onclick="openWebuiTab('${escapeHtml(t.id)}', true)">${ICONS.play}<span>拉起并接管</span></button>
                        </div>
                    </div>`;
                }).join("")}
            </div>
        </div>`;
        return;
    }

    let active = openTools.find(t => t.id === uiState.activeWebuiToolId);
    if (!active) {
        active = openTools[0];
        uiState.activeWebuiToolId = active.id;
        _persistOpenWebuiTabs();
    }

    tabsEl.innerHTML = openTools.map(t => {
        const isAct = t.id === active.id;
        const isOnline = _isWebuiToolOnline(t.id);
        return `
        <div class="game-tab-item ${isAct ? "active" : ""}" onclick="selectSimpleWebuiTab('${escapeHtml(t.id)}')" title="${escapeHtml(getEffectiveWebUiUrl(t) || "")}">
            ${getToolAvatarHtml(t)}
            <span class="game-tab-name">${escapeHtml(t.name)}</span>
            ${isOnline ? `<span class="webui-tab-dot" title="服务在线"></span>` : ""}
            <button type="button" class="game-tab-close-btn" onclick="closeWebuiTab('${escapeHtml(t.id)}', event)" title="关闭此标签页" aria-label="关闭标签">${ICONS.close}</button>
        </div>`;
    }).join("");
    syncTabsTray("webuiTabsTray", true);

    const targetUrl = getEffectiveWebUiUrl(active);
    const status = uiState.webuiStatusByTool[active.id] || {
        ready: false,
        pid: null,
        embeddable: true,
        block_reason: "",
        loading: false,
        probed: false
    };

    if (!status.probed && !status.loading && targetUrl) {
        setTimeout(() => {
            const cur = uiState.webuiStatusByTool[active.id];
            if (!cur || (!cur.probed && !cur.loading)) {
                takeoverToolWebService(active.id, false);
            }
        }, 0);
    }

    const useNative = canUseNativeChildWebview();
    const pillClass = status.loading ? "is-loading" : (status.ready ? "is-online" : "");
    const pillText = status.loading
        ? "正在检测 / 拉起服务..."
        : (status.ready
            ? (status.pid
                ? `${useNative ? "原生接管" : "已接管"} (PID=${status.pid})`
                : (useNative ? "原生接管在线" : "服务在线"))
            : "服务未启动");

    toolbarEl.innerHTML = `
    <div class="webui-toolbar-left">
        <span class="webui-toolbar-title">${escapeHtml(active.name)}</span>
        ${targetUrl ? `<code class="webui-url-code">${escapeHtml(targetUrl)}</code>` : ""}
        <span class="webui-status-pill ${pillClass}">
            <span class="webui-status-dot"></span>
            <span>${escapeHtml(pillText)}</span>
        </span>
    </div>
    <div class="webui-toolbar-actions">
        ${!status.ready ? `
            <button id="btnWebuiTakeover" class="btn btn-primary btn-sm" onclick="takeoverToolWebService('${escapeHtml(active.id)}', true)" ${status.loading ? "disabled" : ""}>
                ${ICONS.play}
                <span>拉起并接管服务</span>
            </button>
        ` : `
            <button class="btn btn-danger btn-sm" onclick="stopToolWebServiceFromWebui('${escapeHtml(active.id)}')">
                ${ICONS.stop}
                <span>停止服务</span>
            </button>
        `}
        <button class="btn btn-sm" onclick="reloadSimpleWebuiFrame()" ${status.loading ? "disabled" : ""}>
            ${ICONS.refresh}
            <span>刷新</span>
        </button>
        <a href="${escapeHtml(targetUrl)}" target="_blank" class="btn btn-sm webui-ext-link">
            ${ICONS.externalLink}
            <span>外部打开</span>
        </a>
    </div>`;

    if (!targetUrl) {
        nativeChildState.desiredVisible = false;
        nativeChildState.targetUrl = "";
        scheduleNativeWebuiSync(0);
        viewportEl.innerHTML = `
        <div class="webui-empty-wrap">
            <div class="webui-empty-card">
                <div class="webui-empty-title">${escapeHtml(active.name)} 尚未填写 Web 地址</div>
                <div class="webui-empty-desc">
                    请在「脚本库 → 基础属性」填写 Web 地址或重新执行适配器探测。
                </div>
            </div>
        </div>`;
        return;
    }

    if (!status.ready) {
        nativeChildState.desiredVisible = false;
        nativeChildState.targetUrl = "";
        scheduleNativeWebuiSync(0);
        viewportEl.innerHTML = `
        <div class="webui-empty-wrap">
            <div class="webui-empty-card">
                <div class="webui-empty-title">${escapeHtml(active.name)} 服务尚未运行</div>
                <div class="webui-empty-desc">
                    目标地址: <code>${escapeHtml(targetUrl)}</code>
                </div>
                <div class="webui-empty-actions">
                    <button class="btn btn-primary btn-sm" onclick="takeoverToolWebService('${escapeHtml(active.id)}', true)" ${status.loading ? "disabled" : ""}>
                        ${ICONS.play}
                        <span>${status.loading ? "正在启动..." : "启动并接管"}</span>
                    </button>
                </div>
            </div>
        </div>`;
        return;
    }

    if (useNative) {
        const existingHost = viewportEl.querySelector(".webui-native-host");
        if (!existingHost ||
            existingHost.getAttribute("data-tool-id") !== active.id ||
            existingHost.getAttribute("data-url") !== targetUrl) {
            viewportEl.innerHTML = `
            <div class="webui-empty-wrap webui-native-host" data-tool-id="${escapeHtml(active.id)}" data-url="${escapeHtml(targetUrl)}">
                <div class="webui-empty-card">
                    <div class="webui-empty-title">${escapeHtml(active.name)} 已接管</div>
                    <div class="webui-empty-desc">
                        地址: <code>${escapeHtml(targetUrl)}</code>
                    </div>
                </div>
            </div>`;
        }
        nativeChildState.desiredVisible = true;
        nativeChildState.targetUrl = targetUrl;
        scheduleNativeWebuiSync(0);
        return;
    }

    nativeChildState.desiredVisible = false;
    nativeChildState.targetUrl = "";
    if (status.embeddable === false) {
        viewportEl.innerHTML = `
        <div class="webui-empty-wrap">
            <div class="webui-empty-card">
                <div class="webui-empty-title">${escapeHtml(active.name)} 已接管运行${status.pid ? ` (PID=${escapeHtml(String(status.pid))})` : ""}</div>
                <div class="webui-empty-desc">
                    ${escapeHtml(status.block_reason || "目标页面禁止 iframe 内嵌展示")}。当前服务已在后台运行（浏览器模式下无法跨源内嵌），请使用桌面端原生壳或在外部浏览器打开。
                </div>
                <div class="webui-empty-actions">
                    <a href="${escapeHtml(targetUrl)}" target="_blank" class="btn btn-primary btn-sm webui-ext-link">
                        ${ICONS.externalLink}
                        <span>浏览器打开</span>
                    </a>
                    <button class="btn btn-danger btn-sm" onclick="stopToolWebServiceFromWebui('${escapeHtml(active.id)}')">
                        ${ICONS.stop}
                        <span>停止服务</span>
                    </button>
                </div>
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
