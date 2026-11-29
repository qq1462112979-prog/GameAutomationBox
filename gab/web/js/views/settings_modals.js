import { appState, uiState, setCollapsibleState } from "../core/state.js";
import { apiCall, refreshState } from "../core/api.js";
import { showToast, showConfirmDialog } from "../core/utils.js";
import { getGabSelectVal, setGabSelectVal } from "../ui/select.js";
import { isAutoScrollEnabled } from "./diagnostics.js";

export * from "./adapter_center.js";
export * from "./remote_portal.js";

let _selfUpdateLatestData = null;
let _selfUpdatePollTimer = null;

function _renderGabSelfUpdateUI(statusData, checkData) {
    const badgeBtn = document.getElementById("btnGabSelfUpdateBadge");
    const statusTag = document.getElementById("gabSelfUpdateStatusTag");
    const summaryEl = document.getElementById("gabSelfUpdateSummary");
    const applyBtn = document.getElementById("btnApplyGabSelfUpdate");
    const notesWrap = document.getElementById("gabSelfUpdateNotesWrap");
    const notesEl = document.getElementById("gabSelfUpdateNotes");

    const curVer = checkData?.current_version || statusData?.current_version || "";
    const isPortable = Boolean(checkData?.is_portable ?? statusData?.is_portable);
    const task = statusData?.task || {};
    const taskActive = ["downloading", "extracting", "applying"].includes(task.status);

    if (checkData) {
        _selfUpdateLatestData = checkData;
    } else if (statusData?.last_check) {
        _selfUpdateLatestData = statusData.last_check;
    }

    const activeCheck = _selfUpdateLatestData;
    const hasUpdate = Boolean(activeCheck?.has_update);
    const latestVer = activeCheck?.latest_version || "";

    if (badgeBtn) {
        if (hasUpdate && latestVer) {
            badgeBtn.textContent = `发现新版本 ${latestVer}`;
            badgeBtn.classList.remove("u-hidden");
        } else {
            badgeBtn.classList.add("u-hidden");
        }
    }

    if (statusTag) {
        if (taskActive) {
            statusTag.className = "tag tag-primary";
            statusTag.textContent = `${task.percent || 0}%`;
        } else if (hasUpdate && latestVer) {
            statusTag.className = "tag tag-primary";
            statusTag.textContent = `可更新至 ${latestVer}`;
        } else if (activeCheck && activeCheck.success) {
            statusTag.className = "tag tag-active";
            statusTag.textContent = "已是最新";
        } else {
            statusTag.className = "tag";
            statusTag.textContent = curVer ? `v${curVer}` : "待检测";
        }
    }

    if (summaryEl) {
        if (taskActive || task.status === "failed") {
            summaryEl.textContent = task.message || task.error || "正在处理 GAB 更新...";
        } else if (hasUpdate && latestVer) {
            const sizeTxt = activeCheck?.recommended_asset?.size_mb ? ` (${activeCheck.recommended_asset.size_mb} MB)` : "";
            summaryEl.textContent = isPortable
                ? `当前 v${curVer}，发现新版本 ${latestVer}${sizeTxt}；升级时将自动保留 data/ 用户配置。`
                : `当前 v${curVer}（源码开发态），发现新版本 ${latestVer}；请使用 git pull 或点击「查看 Release」下载便携包。`;
        } else if (activeCheck?.error) {
            summaryEl.textContent = `最近检测失败：${activeCheck.error}`;
        } else if (activeCheck?.last_check_time) {
            summaryEl.textContent = `当前版本 v${curVer} 已是最新（检测时间：${activeCheck.last_check_time}）。`;
        } else {
            summaryEl.textContent = `当前版本 v${curVer || "-"}（${isPortable ? "便携版 · 支持在线保留 data/ 升级" : "源码运行模式"}）。`;
        }
    }

    if (applyBtn) {
        const canApply = hasUpdate && isPortable && Boolean(activeCheck?.recommended_asset?.url) && !taskActive;
        applyBtn.classList.toggle("u-hidden", !(hasUpdate && isPortable));
        applyBtn.disabled = !canApply;
    }

    if (notesWrap && notesEl) {
        const notes = (activeCheck?.release_notes || "").trim();
        if (notes && hasUpdate) {
            notesEl.textContent = notes;
            notesWrap.classList.remove("u-hidden");
        } else {
            notesWrap.classList.add("u-hidden");
        }
    }
}

export async function syncGabSelfUpdateStatus() {
    try {
        const statusRes = await apiCall("/api/system/self-update/status");
        _renderGabSelfUpdateUI(statusRes, statusRes?.last_check || null);
        return statusRes;
    } catch (e) {
        return null;
    }
}

export async function checkGabSelfUpdateFromUI(showToastFlag = true) {
    const btn = document.getElementById("btnCheckGabSelfUpdate");
    if (btn) btn.disabled = true;
    try {
        const res = await apiCall("/api/system/self-update/check?force=true");
        const statusRes = await apiCall("/api/system/self-update/status");
        _renderGabSelfUpdateUI(statusRes, res);
        if (showToastFlag) {
            if (res.has_update) {
                showToast(`发现 GAB 新版本 ${res.latest_version}`, "#3b82f6");
            } else if (res.error) {
                showToast(`检查更新失败: ${res.error}`, "#f59e0b");
            } else {
                showToast(`当前 v${res.current_version} 已是最新版本`, "#10b981");
            }
        }
    } catch (e) {
        if (showToastFlag) showToast("检查 GAB 更新失败: " + e.message, "#ef4444");
    } finally {
        if (btn) btn.disabled = false;
    }
}

function _startSelfUpdateProgressPoll() {
    if (_selfUpdatePollTimer) return;
    _selfUpdatePollTimer = setInterval(async () => {
        const statusRes = await syncGabSelfUpdateStatus();
        const st = statusRes?.task?.status;
        if (!st || st === "idle" || st === "failed" || st === "completed") {
            clearInterval(_selfUpdatePollTimer);
            _selfUpdatePollTimer = null;
            if (st === "failed" && statusRes?.task?.error) {
                showToast(`GAB 升级失败: ${statusRes.task.error}`, "#ef4444");
            }
        }
    }, 1000);
}

export async function applyGabSelfUpdateFromUI() {
    const targetVer = _selfUpdateLatestData?.latest_version || "最新版本";
    const ok = await showConfirmDialog({
        title: `升级 GAB 至 ${targetVer}`,
        message: "将后台下载便携更新包，随后自动关闭窗口并在退出后覆盖安装（严格保留您的 data/ 配置与适配器），升级完成会自动重启 GAB。确定继续吗？",
        cancelText: "取消",
        confirmText: "下载并升级",
        isDanger: false,
    });
    if (!ok) return;

    try {
        const res = await apiCall("/api/system/self-update/apply", "POST");
        if (!res?.success) {
            showToast(res?.error || "无法启动 GAB 升级", "#f59e0b");
            return;
        }
        showToast(res.message || "已开始下载 GAB 更新包...", "#3b82f6");
        await syncGabSelfUpdateStatus();
        _startSelfUpdateProgressPoll();
    } catch (e) {
        showToast("触发 GAB 升级失败: " + e.message, "#ef4444");
    }
}

export async function openGabReleasePageFromUI() {
    const url = _selfUpdateLatestData?.release_url || "https://github.com/qq1462112979-prog/GameAutomationBox/releases";
    try {
        await apiCall("/api/system/open-url", "POST", { url });
    } catch (e) {
        showToast("打开 Release 页面失败: " + e.message, "#ef4444");
    }
}

export function openGabSelfUpdateSection() {
    document.querySelectorAll(".nav-item").forEach(el => {
        el.classList.toggle("active", el.getAttribute("data-view") === "settings");
    });
    document.querySelectorAll(".view-panel").forEach(el => {
        el.classList.toggle("active", el.id === "view-settings");
    });
    const card = document.getElementById("set_group_self_update");
    if (card && card.classList.contains("is-collapsed")) {
        card.classList.remove("is-collapsed");
        setCollapsibleState("set_group_self_update", false);
    }
    syncGabSelfUpdateStatus();
    card?.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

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
            autoTag.className = auto.registered ? "tag tag-active" : "tag";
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

function getTauriWindowLabel() {
    return window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label || "main";
}

export async function minimizeDesktopWindow() {
    try {
        if (window.__TAURI__?.window) {
            await window.__TAURI__.window.getCurrentWindow().minimize();
            return;
        }
        if (typeof window.__TAURI_INTERNALS__?.invoke === "function") {
            await window.__TAURI_INTERNALS__.invoke("plugin:window|minimize", { label: getTauriWindowLabel() });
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
        http_proxy: document.getElementById("setHttpProxy") ? document.getElementById("setHttpProxy").value.trim() : ""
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
