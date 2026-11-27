import { appState, uiState } from "../core/state.js";
import { apiCall, refreshState } from "../core/api.js";
import { escapeHtml, showToast, showConfirmDialog, openModal, closeModal } from "../core/utils.js";
import { mountGabSelect, getGabSelectVal, setGabSelectVal } from "../ui/select.js";
import { ICONS } from "../ui/icons.js";
import { renderAdapterContractHtml } from "../ui/adapter_contract.js";
import { animateTabEnter } from "../ui/motion.js";

export function applyGlobalSettingsToDOM() {
    const s = appState.config.settings || {};
    document.body.classList.toggle("density-compact", s.ui_density === "compact");
    document.documentElement.style.setProperty("--terminal-font-size", `${s.terminal_font_size || 13}px`);
    const autoScrollChk = document.getElementById("chkTerminalAutoScroll");
    if (autoScrollChk && s.auto_scroll_terminal !== undefined) {
        autoScrollChk.checked = Boolean(s.auto_scroll_terminal);
    }
}

export function previewUiCustomizations() {
    const density = getGabSelectVal("setUiDensity") || "standard";
    const fontSize = getGabSelectVal("setTerminalFontSize") || "13";
    document.body.classList.toggle("density-compact", density === "compact");
    document.documentElement.style.setProperty("--terminal-font-size", `${fontSize}px`);
}

export function openGlobalSettingsModal() {
    switchView("settings");
    refreshDisplayMetrics();
    refreshTrayStatus();
}

export async function refreshTrayStatus() {
    try {
        const res = await apiCall("/api/system/tray-status");
        const tray = res?.tray || {};
        const auto = res?.autostart || {};
        appState.tray_status = tray;

        const banner = document.getElementById("trayStatusBannerText");
        if (banner) {
            const permText = tray.is_admin ? "管理员权限" : "普通权限";
            if (tray.active) {
                banner.textContent = `系统托盘常驻中 (${permText}) · ${tray.tooltip || "关闭窗口后后端持续保活"}`;
            } else if (tray.supported) {
                banner.textContent = `系统托盘当前未启用 (${permText}) · 仅前端直连模式`;
            } else {
                banner.textContent = `当前运行环境不支持 Windows 系统托盘 (${permText})`;
            }
        }

        const trayTag = document.getElementById("trayStatusTag");
        if (trayTag) {
            trayTag.className = tray.active ? "tag tag-active" : "tag";
            trayTag.textContent = tray.active ? "托盘常驻中" : (tray.supported ? "未启用" : "不支持");
        }

        const autoTag = document.getElementById("autostartStatusTag");
        if (autoTag) {
            autoTag.className = auto.registered ? "tag tag-success" : "tag";
            autoTag.textContent = auto.state_label || (auto.registered ? "已注册" : "未注册");
        }
    } catch (e) {
        console.warn("读取系统托盘状态失败", e);
    }
}

export async function refreshDisplayMetrics() {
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

export async function applyWindowSizeNow() {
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

function getTauriWindowLabel() {
    return window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label || "main";
}

export async function prepareBackgroundLaunchForTask(minimize = false) {
    try {
        if (typeof window.__TAURI_INTERNALS__?.invoke === "function") {
            await window.__TAURI_INTERNALS__.invoke("prepare_background_launch", {
                minimize: Boolean(minimize)
            });
            return;
        }
        if (minimize) {
            await minimizeDesktopWindow();
        }
    } catch (e) {
        if (minimize) {
            await minimizeDesktopWindow();
        }
    }
}

export async function minimizeDesktopWindow() {
    try {
        if (typeof window.__TAURI_INTERNALS__?.invoke === "function") {
            try {
                await window.__TAURI_INTERNALS__.invoke("prepare_background_launch", { minimize: true });
                return;
            } catch (_) {
                await window.__TAURI_INTERNALS__.invoke("plugin:window|minimize", { label: getTauriWindowLabel() });
                return;
            }
        }
        if (window.__TAURI__?.window) {
            await window.__TAURI__.window.getCurrentWindow().minimize();
            return;
        }
        await apiCall("/api/window/minimize", "POST");
    } catch (e) {
        showToast("最小化失败: " + e.message, "#ef4444");
    }
}

export async function toggleMaximizeDesktopWindow() {
    try {
        if (window.__TAURI__?.window) {
            await window.__TAURI__.window.getCurrentWindow().toggleMaximize();
            return;
        }
        if (typeof window.__TAURI_INTERNALS__?.invoke === "function") {
            await window.__TAURI_INTERNALS__.invoke("plugin:window|toggle_maximize", { label: getTauriWindowLabel() });
            return;
        }
        await apiCall("/api/window/maximize", "POST");
    } catch (e) {
        showToast("窗口状态切换失败: " + e.message, "#ef4444");
    }
}

async function _closeCurrentDesktopWindowOnly() {
    try {
        if (window.__TAURI__?.window) {
            await window.__TAURI__.window.getCurrentWindow().close();
            return;
        }
        if (typeof window.__TAURI_INTERNALS__?.invoke === "function") {
            await window.__TAURI_INTERNALS__.invoke("plugin:window|close", { label: getTauriWindowLabel() });
            return;
        }
        await apiCall("/api/window/close", "POST");
    } catch (e) {
        window.close();
    }
}

function _hasActiveBackgroundTasks() {
    const runningMap = appState.running_tools || {};
    const hasTasks = Object.values(runningMap).some(it => it && it.run_kind !== "service");
    return hasTasks || Boolean(appState.queue_state?.running);
}

export async function closeDesktopWindow() {
    const behavior = appState.config?.settings?.close_to_tray_behavior || "minimize_to_tray";
    const trayActive = Boolean(appState.tray_status?.active);

    // 1. 托盘常驻且策略设为直接最小化到托盘：静默关闭前端释放内存，不弹冗余确认框
    if (behavior === "minimize_to_tray" && trayActive) {
        apiCall("/api/system/tray-notify", "POST", { kind: "minimized_to_tray" }).catch(() => { });
        await _closeCurrentDesktopWindowOnly();
        return;
    }

    // 2. 策略设为直接彻底退出：若存在运行中任务先二次确认防误杀
    if (behavior === "exit") {
        let stopTools = false;
        if (_hasActiveBackgroundTasks()) {
            const ok = await showConfirmDialog({
                title: "确认彻底退出 GAB",
                message: "当前仍有自动化任务或序列正在运行。确定要中止任务并彻底退出 GameAutomationBox 吗？",
                cancelText: "取消",
                confirmText: "停止任务并退出",
                isDanger: true
            });
            if (!ok) return;
            stopTools = true;
        }
        try {
            await apiCall(`/api/system/exit?stop_running_tools=${stopTools ? "true" : "false"}`, "POST");
        } catch (e) { }
        await _closeCurrentDesktopWindowOnly();
        return;
    }

    // 3. 询问模式（或未启用系统托盘时的安全降级）
    const choice = await showConfirmDialog({
        title: "关闭 GameAutomationBox",
        message: trayActive
            ? "关闭窗口后可最小化到系统托盘继续运行（释放前端内存，支持双击恢复与右键控制），或彻底退出 GAB 后台服务。"
            : "后台服务当前以静默模式运行。您可以选择“仅关闭窗口”（后台继续驻留以支持定时任务与手机远程），或“彻底退出 GAB”。",
        cancelText: "取消",
        altText: trayActive ? "最小化到托盘" : "仅关闭窗口",
        confirmText: "彻底退出 GAB",
        isDanger: true
    });
    if (!choice) return;

    if (choice === "confirm") {
        try {
            await apiCall("/api/system/exit", "POST");
        } catch (e) { }
    } else if (choice === "alt" && trayActive) {
        apiCall("/api/system/tray-notify", "POST", { kind: "minimized_to_tray" }).catch(() => { });
    }

    await _closeCurrentDesktopWindowOnly();
}

export async function exitGabCompletelyFromUI() {
    const busy = _hasActiveBackgroundTasks();
    const ok = await showConfirmDialog({
        title: "彻底退出 GameAutomationBox",
        message: busy
            ? "当前仍有自动化任务或队列正在运行。彻底退出将中止运行中的任务并停止系统托盘与后端服务，是否继续？"
            : "彻底退出将关闭系统托盘、停止内置定时调度与远程访问服务，是否继续？",
        cancelText: "取消",
        confirmText: busy ? "停止任务并退出" : "彻底退出 GAB",
        isDanger: true
    });
    if (!ok) return;
    try {
        await apiCall(`/api/system/exit?stop_running_tools=${busy ? "true" : "false"}`, "POST");
    } catch (e) { }
    await _closeCurrentDesktopWindowOnly();
}

export async function restartGabBackendFromSettings() {
    if (_hasActiveBackgroundTasks()) {
        const ok = await showConfirmDialog({
            title: "重启后台服务提醒",
            message: "当前有自动化任务正在运行，重启后台服务可能导致正在执行的监控中断。确认继续吗？",
            cancelText: "取消",
            confirmText: "仍要重启",
            isDanger: true
        });
        if (!ok) return;
    }
    await restartGabRemoteBinding();
    refreshTrayStatus();
}

export function renderGlobalSettingsForm() {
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

    setGabSelectVal("setCloseToTrayBehavior", s.close_to_tray_behavior || "minimize_to_tray", true);
    setChk("setStartMinimizedToTray", s.start_minimized_to_tray ?? false);
    setChk("setSilentScheduleWakeup", s.silent_schedule_wakeup ?? true);
    setChk("setTrayNotificationsEnabled", s.tray_notifications_enabled ?? true);
    setChk("setAutoStartOnBoot", s.auto_start_on_boot ?? false);

    setChk("setCheckUpdatesOnStartup", s.check_updates_on_startup ?? false);
    setChk("setAutoClearLogsOnRun", s.auto_clear_logs_on_run ?? false);
    setChk("setAutoMinimizeOnRun", s.auto_minimize_on_run ?? true);
    setVal("setGithubProxyPrefix", s.github_proxy_prefix ?? "https://ghfast.top/");
    setVal("setHttpProxy", s.http_proxy ?? "");
}

export async function saveGlobalSettingsFromUI() {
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

        close_to_tray_behavior: getGabSelectVal("setCloseToTrayBehavior") || "minimize_to_tray",
        start_minimized_to_tray: document.getElementById("setStartMinimizedToTray") ? document.getElementById("setStartMinimizedToTray").checked : false,
        silent_schedule_wakeup: document.getElementById("setSilentScheduleWakeup") ? document.getElementById("setSilentScheduleWakeup").checked : true,
        tray_notifications_enabled: document.getElementById("setTrayNotificationsEnabled") ? document.getElementById("setTrayNotificationsEnabled").checked : true,
        auto_start_on_boot: document.getElementById("setAutoStartOnBoot") ? document.getElementById("setAutoStartOnBoot").checked : false,

        check_updates_on_startup: document.getElementById("setCheckUpdatesOnStartup") ? document.getElementById("setCheckUpdatesOnStartup").checked : false,
        auto_clear_logs_on_run: document.getElementById("setAutoClearLogsOnRun") ? document.getElementById("setAutoClearLogsOnRun").checked : false,
        auto_minimize_on_run: document.getElementById("setAutoMinimizeOnRun") ? document.getElementById("setAutoMinimizeOnRun").checked : true,
        github_proxy_prefix: document.getElementById("setGithubProxyPrefix") ? document.getElementById("setGithubProxyPrefix").value.trim() : "https://ghfast.top/",
        http_proxy: document.getElementById("setHttpProxy") ? document.getElementById("setHttpProxy").value.trim() : "",
        queue_default_post_action: s.queue_default_post_action || "none"
    };

    try {
        const res = await apiCall("/api/settings", "POST", payload);
        if (res?.autostart_sync && !res.autostart_sync.success) {
            showToast(`设置已保存，但开机自启同步失败: ${res.autostart_sync.error || "权限不足"}`, "#f59e0b");
        } else if (res?.schedules_resynced) {
            showToast("已保存全局设置，并已重同步 Windows 定时计划静默参数", "#10b981");
        } else {
            showToast("已保存全局设置", "#10b981");
        }
        await refreshState();
        refreshTrayStatus();
    } catch (e) {
        showToast("保存全局设置失败: " + e.message, "#ef4444");
    }
}


export async function openAdapterCenterModal(preferredId = null) {
    if (preferredId) uiState.activeAdapterId = preferredId;
    openModal("adapterCenterModal");
    await loadAdaptersList();
}

export async function loadAdaptersList() {
    try {
        const res = await apiCall("/api/adapters");
        uiState.currentAdapters = res.adapters || [];
        appState.adapters = uiState.currentAdapters;
        const countSpan = document.getElementById("adapterCountSpan");
        if (countSpan) countSpan.textContent = uiState.currentAdapters.length;
        renderAdapterNavList();
        if (uiState.currentAdapters.length > 0) {
            const targetId = uiState.activeAdapterId && uiState.currentAdapters.some(a => a.adapter_id === uiState.activeAdapterId)
                ? uiState.activeAdapterId
                : uiState.currentAdapters[0].adapter_id;
            await selectAdapter(targetId);
        }
    } catch (e) {
        showToast("加载适配器列表失败: " + e.message, "#ef4444");
    }
}

export function renderAdapterNavList() {
    const container = document.getElementById("adapterNavList");
    if (!container) return;
    if (uiState.currentAdapters.length === 0) {
        container.innerHTML = `<div class="u-pc-a1c68c">暂无已注册适配器</div>`;
        return;
    }
    container.innerHTML = uiState.currentAdapters.map(ad => `
        <div class="adapter-nav-item ${ad.adapter_id === uiState.activeAdapterId ? 'active' : ''}" onclick="selectAdapter('${escapeHtml(ad.adapter_id)}')">
            <div class="adapter-nav-title">
                <span class="u-pc-3fa4a6">${escapeHtml(ad.name)}</span>
                <span class="tag u-pc-5cd342">${ad.is_builtin ? '内置基准' : 'YAML扩展'}</span>
            </div>
            <div class="adapter-nav-sub">
                <span>ID: ${escapeHtml(ad.adapter_id)}</span> · <span>v${escapeHtml(ad.version)}</span>
            </div>
        </div>
    `).join("");
}

export async function selectAdapter(adapterId) {
    uiState.activeAdapterId = adapterId;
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

export function switchAdapterTab(tabName) {
    const changed = uiState.currentAdapterTab !== tabName;
    uiState.currentAdapterTab = tabName;
    document.querySelectorAll(".adapter-tab-item").forEach(el => {
        el.classList.toggle("active", el.id === `atab_${tabName}`);
    });
    document.getElementById("apane_preview").style.display = tabName === "preview" ? "flex" : "none";
    document.getElementById("apane_editor").style.display = tabName === "editor" ? "flex" : "none";
    document.getElementById("apane_test").style.display = tabName === "test" ? "flex" : "none";
    if (changed) {
        animateTabEnter(document.getElementById(`apane_${tabName}`));
    }
}

export function renderAdapterVisualPreview(ad) {
    const container = document.getElementById("adapterVisualContent");
    if (!container) return;
    container.innerHTML = renderAdapterContractHtml(ad, { showHeader: false, compact: false });
}

export async function saveActiveAdapterYaml() {
    if (!uiState.activeAdapterId) return;
    const rawYaml = document.getElementById("adapterYamlTextarea")?.value;
    if (!rawYaml) {
        showToast("YAML 规则内容不可为空", "#ef4444");
        return;
    }

    try {
        const res = await apiCall(`/api/adapters/${encodeURIComponent(uiState.activeAdapterId)}`, "POST", { raw_yaml: rawYaml });
        showToast(res.message || "已保存适配器规范", "#10b981");
        await loadAdaptersList();
        await selectAdapter(uiState.activeAdapterId);
        renderToolsGrid();
    } catch (e) {
        showToast("保存失败: " + e.message, "#ef4444");
    }
}

export async function promptCreateAdapter() {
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

export async function deleteActiveAdapter() {
    if (!uiState.activeAdapterId || uiState.activeAdapterId === "generic") return;
    const ok = await showConfirmDialog({
        title: "删除适配器",
        message: `确定要删除适配器 [${uiState.activeAdapterId}] 吗？此操作将移除其 YAML 规则文件。`,
        confirmText: "删除",
        isDanger: true
    });
    if (ok) {
        try {
            await apiCall(`/api/adapters/${encodeURIComponent(uiState.activeAdapterId)}`, "DELETE");
            showToast("已删除适配器", "#ef4444");
            uiState.activeAdapterId = null;
            await loadAdaptersList();
            renderToolsGrid();
        } catch (e) {
            showToast("删除失败: " + e.message, "#ef4444");
        }
    }
}

export async function runAdapterDirectoryTest() {
    if (!uiState.activeAdapterId) return;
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
        const res = await apiCall(`/api/adapters/${uiState.activeAdapterId}/test`, "POST", { root_dir: dir });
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
            <div class="u-pc-ff6eee"><strong>命中特征文件 (${res.matched_signatures.length}/${res.total_signatures.length})：</strong> ${res.matched_signatures.map(s => `<span class="tag tag-success u-pc-643a7c">${escapeHtml(s)}</span>`).join(" ") || '无'}</div>
            <div class="u-pc-ff6eee"><strong>发现的 CLI 程序：</strong> ${res.found_cli_executables.map(e => `<code>${escapeHtml(e)}</code>`).join(" ") || '无'}</div>
            <div class="u-pc-bb680e"><strong>发现的 GUI 程序：</strong> ${res.found_gui_executables.map(e => `<code>${escapeHtml(e)}</code>`).join(" ") || '无'}</div>
        `;
    } catch (e) {
        title.textContent = "测试出错: " + e.message;
        title.style.color = "#ef4444";
    }
}

/* ==============================================================================
   安卓移动入口与远程控制管理 (Mobile PWA + LAN/Remote + QR)
   ============================================================================== */

export async function openRemotePortalModal() {
    openModal("remotePortalModal");
    await loadRemotePortalInfo();
}

export async function loadRemotePortalInfo() {
    try {
        const info = await apiCall("/api/remote/info");
        uiState.currentRemoteInfo = info;
        renderRemotePortalInfo(info);
        await refreshSelectedRemoteQr();
    } catch (e) {
        showToast("读取远程入口状态失败: " + e.message, "#ef4444");
    }
}

export function renderRemotePortalInfo(info) {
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

export function onRemoteFieldPreviewChange() {
    if (!uiState.currentRemoteInfo) return;
    const enabled = Boolean(document.getElementById("remEnabledChk")?.checked);
    const runtimeOpen = uiState.currentRemoteInfo.runtime_listen_host === "0.0.0.0";
    const notice = document.getElementById("remoteRestartNotice");
    if (notice) {
        notice.style.display = (enabled !== runtimeOpen) ? "flex" : "none";
    }
}

export async function refreshSelectedRemoteQr() {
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
        uiState.currentQrTargetUrl = res.url || "";
        qrBox.innerHTML = res.svg || "";
        if (urlText) {
            urlText.textContent = withPair
                ? `${uiState.currentQrTargetUrl}  (5分钟内免密有效)`
                : uiState.currentQrTargetUrl;
        }
    } catch (e) {
        qrBox.innerHTML = `<span class="u-pc-88f8d3">${escapeHtml(e.message)}</span>`;
    }
}

export async function saveRemotePortalConfig(andRestart = false) {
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
            token_ttl_hours: uiState.currentRemoteInfo?.token_ttl_hours || 168
        });
        uiState.currentRemoteInfo = info;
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

export async function regenerateRemotePinNow() {
    try {
        const info = await apiCall("/api/remote/generate-pin", "POST");
        uiState.currentRemoteInfo = info;
        renderRemotePortalInfo(info);
        showToast(`已生成新口令: ${info.pin_code}`, "#10b981");
    } catch (e) {
        showToast("生成口令失败: " + e.message, "#ef4444");
    }
}

export async function allowRemoteFirewallNow() {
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

export async function restartGabRemoteBinding() {
    try {
        showToast("正在平滑重启监听服务...", "#3b82f6");
        await apiCall("/api/remote/restart-server", "POST");
    } catch (e) { }

    // 等待新服务就绪后自动回刷状态
    for (let i = 0; i < 10; i++) {
        await new Promise(r => setTimeout(r, 750));
        try {
            const info = await apiCall("/api/remote/info");
            uiState.currentRemoteInfo = info;
            renderRemotePortalInfo(info);
            await refreshSelectedRemoteQr();
            await refreshState();
            showToast("监听服务已重启并生效", "#10b981");
            return;
        } catch (err) { }
    }
    showToast("请稍后手动刷新页面确认服务状态", "#f59e0b");
}

export async function copyRemoteMobileUrl() {
    const url = uiState.currentQrTargetUrl || `${getGabSelectVal("remoteEndpointSelect")}/m`;
    if (!url) return;
    try {
        await navigator.clipboard.writeText(url);
        showToast("已复制手机端访问链接", "#10b981");
    } catch (e) {
        showToast("复制失败，请手动选中链接复制", "#f59e0b");
    }
}

export function previewMobilePortalLocally() {
    const port = uiState.currentRemoteInfo?.runtime_port || 8765;
    window.open(`http://127.0.0.1:${port}/m`, "_blank", "width=430,height=860");
}
