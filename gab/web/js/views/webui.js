import { appState, uiState } from "../core/state.js";
import { apiCall } from "../core/api.js";
import { escapeHtml, showToast, getToolAvatarHtml } from "../core/utils.js";
import { ICONS } from "../ui/icons.js";

export function getToolsWithWebUi() {
    return (appState.config?.tools || []).filter(t =>
        (t.web_ui_url || "").trim().length > 0 || (t.web_ui_start_cmd || "").trim().length > 0
    );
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

export function openToolWebUiInGab(toolId) {
    delete uiState.webuiSessionUrls[toolId];
    uiState.activeWebuiToolId = toolId;
    localStorage.setItem("gab_active_webui_tool_id", toolId);
    switchView("webui");
}

export function restoreConfiguredWebUiUrl(toolId) {
    delete uiState.webuiSessionUrls[toolId];
    renderSimpleWebuiView();
}

export async function startAndOpenToolWebService(toolId) {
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
            uiState.webuiSessionUrls[toolId] = res.url;
        }
        await refreshState();
        uiState.activeWebuiToolId = toolId;
        localStorage.setItem("gab_active_webui_tool_id", toolId);
        switchView("webui");
        showToast(res.message || "独立 Web 服务已就绪", "#10b981");
    } catch (e) {
        showToast(`启动 Web 服务失败: ${e.message}`, "#ef4444");
    }
}

export function selectSimpleWebuiTab(toolId) {
    uiState.activeWebuiToolId = toolId;
    localStorage.setItem("gab_active_webui_tool_id", toolId);
    renderSimpleWebuiView();
}

export function reloadSimpleWebuiFrame() {
    const tools = getToolsWithWebUi();
    const active = tools.find(t => t.id === uiState.activeWebuiToolId) || tools[0];
    if (!active) return;
    const url = getEffectiveWebUiUrl(active);
    const iframe = document.getElementById("simpleWebuiFrame");
    if (iframe && url) {
        iframe.src = "about:blank";
        setTimeout(() => { iframe.src = url; }, 40);
    }
}

export async function launchToolClientFromWebui(toolId) {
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
                    if (uiState.activeWebuiToolId === toolId) reloadSimpleWebuiFrame();
                }, 3500);
                setTimeout(() => {
                    if (uiState.activeWebuiToolId === toolId) reloadSimpleWebuiFrame();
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

export function renderSimpleWebuiView() {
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

    let active = tools.find(t => t.id === uiState.activeWebuiToolId);
    if (!active) {
        active = tools[0];
        uiState.activeWebuiToolId = active.id;
        localStorage.setItem("gab_active_webui_tool_id", uiState.activeWebuiToolId);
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
    const isUsingSessionUrl = Boolean(uiState.webuiSessionUrls[active.id] && configuredUrl && uiState.webuiSessionUrls[active.id] !== configuredUrl);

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
