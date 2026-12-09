import { appState, uiState, setCollapsibleState } from "../core/state.js";
import { apiCall, refreshState } from "../core/api.js";
import { showToast, showConfirmDialog } from "../core/utils.js";
import { getGabSelectVal, setGabSelectVal } from "../ui/select.js";
import { isAutoScrollEnabled } from "./diagnostics.js";

export * from "./adapter_center.js";
export * from "./remote_portal.js";

const _useIcon = (name, cls = "") =>
    `<svg class="icon${cls ? ` ${cls}` : ""}"><use href="#icon-${name}"></use></svg>`;

const SETTINGS_GROUPS_SCHEMA = [
    {
        id: "set_group_ui",
        icon: "window",
        title: "界面外观",
        rows: [
            {
                label: "界面排版密度",
                sub: "切换标准或紧凑布局",
                controlHtml: `<div id="setUiDensity" class="gab-select w-155" data-val="standard"></div>`,
            },
            {
                label: "终端字号与日志缓存",
                sub: "终端文字大小与保留行数",
                controlHtml: `<div id="setTerminalFontSize" class="gab-select w-105" data-val="13"></div>
                    <input type="number" id="setMaxLogLines" class="input input-w-md" value="1500" title="最大日志行数">
                    <span class="text-muted-sm">行</span>`,
            },
            {
                label: "删除二次确认",
                sub: "防止误删工具或序列步骤",
                controlHtml: `<input type="checkbox" id="setConfirmBeforeDelete" checked>`,
            },
        ],
    },
    {
        id: "set_group_tray",
        icon: "tray",
        title: "系统托盘与后台保活",
        tagHtml: `<span id="trayStatusTag" class="tag">检测中</span>`,
        bannerHtml: `<div class="display-metrics-banner">
            <span id="trayStatusBannerText">正在读取系统托盘与后端常驻状态...</span>
            <button class="btn btn-sm btn-xs-compact" onclick="refreshTrayStatus()">刷新状态</button>
        </div>`,
        rows: [
            {
                label: "点击关闭按钮 (×) 时的默认行为",
                sub: "最小化到托盘后将彻底释放桌面前端窗口内存，后端继续驻留并支持托盘右键快捷控制",
                controlHtml: `<div id="setCloseToTrayBehavior" class="gab-select w-155" data-val="minimize_to_tray"></div>`,
            },
            {
                label: "手动启动 GAB 时直接静默驻留托盘",
                sub: "不自动弹出主窗口，需要查看日志或调整配置时双击托盘图标即可按需唤起",
                controlHtml: `<input type="checkbox" id="setStartMinimizedToTray">`,
            },
            {
                label: "定时计划唤醒保持静默（不弹主窗口）",
                sub: "Windows 任务计划冷启动触发日常时仅在后台托盘运行，避免打断桌面或无谓拉起前端",
                controlHtml: `<input type="checkbox" id="setSilentScheduleWakeup" checked>`,
            },
            {
                label: "启用系统托盘气泡通知",
                sub: "首次收起至托盘、异常卡死拦截、任务序列完成或触发自动关机倒计时时发送系统提醒",
                controlHtml: `<input type="checkbox" id="setTrayNotificationsEnabled" checked>`,
            },
            {
                label: "Windows 登录时开机静默自启",
                sub: "通过系统任务计划程序在登录后静默拉起 GAB 后端并驻留托盘（支持高权限免 UAC 拦截）",
                controlHtml: `<span id="autostartStatusTag" class="tag">未注册</span>
                    <input type="checkbox" id="setAutoStartOnBoot">`,
            },
            {
                label: "后台服务控制",
                sub: "可直接平滑重启或彻底停止 GAB 后台常驻服务与托盘进程",
                controlHtml: `<button class="btn btn-sm" onclick="restartGabBackendFromSettings()">平滑重启后台</button>
                    <button class="btn btn-sm btn-danger" onclick="exitGabCompletelyFromUI()">彻底退出 GAB</button>`,
            },
        ],
    },
    {
        id: "set_group_sys",
        icon: "activity",
        title: "自动化与日志策略",
        collapsed: true,
        tagHtml: `<span class="tag">终端与日志偏好</span>`,
        rows: [
            {
                label: "启动新任务前自动清空旧日志",
                sub: "保持实时终端仅显示当前任务或序列的最新运行输出",
                controlHtml: `<input type="checkbox" id="setAutoClearLogsOnRun">`,
            },
            {
                label: "启动任务时自动最小化 GAB 到后台",
                sub: "放行子窗口前台焦点并收起桌面端主窗口，避免遮挡或窗口激活回退异常",
                controlHtml: `<input type="checkbox" id="setAutoMinimizeOnRun" checked>`,
            },
        ],
    },
    {
        id: "set_group_net",
        icon: "globe",
        title: "脚本更新与网络代理",
        collapsed: true,
        tagHtml: `<span class="tag">Release 下载源与网络代理</span>`,
        rows: [
            {
                label: "启动 GAB 时自动检测更新",
                sub: "后台静默比对各工具 GitHub Release 与远端最新版本",
                controlHtml: `<input type="checkbox" id="setCheckUpdatesOnStartup">`,
            },
            {
                label: "GitHub Release 下载加速镜像",
                sub: "国内高速下载 Release 压缩包的前缀镜像源，留空则直连官方 GitHub",
                controlHtml: `<input type="text" id="setGithubProxyPrefix" class="input w-260" placeholder="https://ghfast.top/">`,
            },
            {
                label: "网络代理 (HTTP / SOCKS5)",
                sub: "例如 http://127.0.0.1:7890，留空则自动跟随系统环境代理",
                controlHtml: `<input type="text" id="setHttpProxy" class="input w-260" placeholder="留空使用系统代理">`,
            },
        ],
    },
    {
        id: "set_group_self_update",
        icon: "download",
        title: "GAB 本体版本与升级",
        tagHtml: `<span id="gabSelfUpdateStatusTag" class="tag">待检测</span>`,
        rows: [
            {
                label: "当前版本状态与升级渠道",
                subId: "gabSelfUpdateSummary",
                sub: "支持比对 GitHub Release 新版本并在便携版下保留 data/ 配置平滑升级",
                controlHtml: `<button id="btnCheckGabSelfUpdate" type="button" class="btn btn-sm" onclick="checkGabSelfUpdateFromUI(true)">检查新版本</button>
                    <button id="btnApplyGabSelfUpdate" type="button" class="btn btn-sm btn-primary u-hidden" onclick="applyGabSelfUpdateFromUI()">下载并升级</button>
                    <button id="btnOpenGabReleasePage" type="button" class="btn btn-sm" onclick="openGabReleasePageFromUI()">查看 Release</button>`,
            },
        ],
        footerHtml: `<div id="gabSelfUpdateNotesWrap" class="self-update-notes-wrap u-hidden">
            <div class="setting-sub">更新日志摘要</div>
            <pre id="gabSelfUpdateNotes" class="self-update-notes"></pre>
        </div>`,
    },
];

export function mountSettingsView() {
    const viewEl = document.getElementById("view-settings");
    if (!viewEl || viewEl.dataset.mounted === "1") return;
    const groupsHtml = SETTINGS_GROUPS_SCHEMA.map((group) => {
        const rowsHtml = group.rows.map((r) => `
            <div class="setting-row">
                <div class="setting-info">
                    <div class="setting-label">${r.label}</div>
                    <div${r.subId ? ` id="${r.subId}"` : ""} class="setting-sub">${r.sub}</div>
                </div>
                <div class="setting-control">${r.controlHtml}</div>
            </div>`).join("");
        return `
            <div id="${group.id}" class="collapsible-card${group.collapsed ? " is-collapsed" : ""}">
                <div class="collapsible-header" onclick="toggleCollapsible('${group.id}')">
                    <div class="collapsible-title">
                        ${_useIcon("chevron", "chevron-icon")}
                        ${_useIcon(group.icon)}
                        <span>${group.title}</span>
                    </div>
                    ${group.tagHtml || ""}
                </div>
                <div class="collapsible-body">
                    ${group.bannerHtml || ""}${rowsHtml}${group.footerHtml || ""}
                </div>
            </div>`;
    }).join("");

    viewEl.innerHTML = `
        <div class="section-header">
            <div class="section-header-top">
                <div class="section-title">全局设置</div>
                <div class="section-desc">配置界面外观、模拟器联动参数及自动化默认策略。</div>
            </div>
            <div class="section-actions">
                <button class="btn btn-primary" onclick="saveGlobalSettingsFromUI()">
                    ${_useIcon("save")}
                    <span>保存设置</span>
                </button>
            </div>
        </div>${groupsHtml}`;
    viewEl.dataset.mounted = "1";
}

let _selfUpdateLatestData = null;
let _selfUpdatePollTimer = null;

function _renderGabSelfUpdateUI(statusData, checkData) {
    const badgeBtn = document.getElementById("btnGabSelfUpdateBadge");
    const statusTag = document.getElementById("gabSelfUpdateStatusTag");
    const summaryEl = document.getElementById("gabSelfUpdateSummary");
    const applyBtn = document.getElementById("btnApplyGabSelfUpdate");
    const openPageBtn = document.getElementById("btnOpenGabReleasePage");
    const notesWrap = document.getElementById("gabSelfUpdateNotesWrap");
    const notesEl = document.getElementById("gabSelfUpdateNotes");

    const curVer = checkData?.current_version || statusData?.current_version || "";
    const isPortable = Boolean(checkData?.is_portable ?? statusData?.is_portable);
    const isGitSource = Boolean(checkData?.is_git_source ?? statusData?.is_git_source);
    const task = statusData?.task || {};
    const taskActive = ["downloading", "extracting", "applying"].includes(task.status);

    if (checkData) {
        _selfUpdateLatestData = checkData;
    } else if (statusData?.last_check) {
        _selfUpdateLatestData = statusData.last_check;
    }

    const finalCheck = _selfUpdateLatestData;
    const finalGitInfo = finalCheck?.git_info || null;
    const hasUpdate = Boolean(finalCheck?.has_update);
    const latestVer = finalCheck?.latest_version || "";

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
            statusTag.textContent = isGitSource ? `有新提交 ${latestVer}` : `可更新至 ${latestVer}`;
        } else if (finalCheck && finalCheck.success) {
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
            if (isPortable) {
                const sizeTxt = finalCheck?.recommended_asset?.size_mb ? ` (${finalCheck.recommended_asset.size_mb} MB)` : "";
                summaryEl.textContent = `当前 v${curVer}，发现新版本 ${latestVer}${sizeTxt}；升级时将自动保留 data/ 用户配置。`;
            } else if (isGitSource) {
                const behind = finalGitInfo?.behind || 0;
                const upstream = finalGitInfo?.upstream || "origin";
                const dirtyWarn = finalGitInfo?.dirty ? "（检测到未提交修改，更新前需先提交或清理）" : "";
                summaryEl.textContent = `当前 v${curVer}（Git 源码），${upstream} 有 ${behind} 个新提交 (${latestVer})；点击「拉取并重启」可同步最新代码并保留 data/${dirtyWarn}。`;
            } else {
                summaryEl.textContent = `当前 v${curVer}（源码开发态），发现新版本 ${latestVer}；请使用 git pull 或点击「查看 Release」下载便携包。`;
            }
        } else if (finalCheck?.error) {
            summaryEl.textContent = `最近检测失败：${finalCheck.error}`;
        } else if (finalCheck?.last_check_time) {
            const gitTag = isGitSource && finalGitInfo?.local_commit ? ` (${finalGitInfo.branch || "git"}@${finalGitInfo.local_commit})` : "";
            summaryEl.textContent = `当前版本 v${curVer}${gitTag} 已是最新（检测时间：${finalCheck.last_check_time}）。`;
        } else {
            const modeDesc = isPortable
                ? "便携版 · 支持在线保留 data/ 升级"
                : (isGitSource ? "Git 源码模式 · 支持拉取最新提交并平滑重启" : "源码运行模式");
            summaryEl.textContent = `当前版本 v${curVer || "-"}（${modeDesc}）。`;
        }
    }

    if (applyBtn) {
        const canShow = hasUpdate && (isPortable || isGitSource);
        const canApply = !taskActive && (
            (isPortable && Boolean(finalCheck?.recommended_asset?.url))
            || (isGitSource && !finalGitInfo?.dirty)
        );
        applyBtn.textContent = isGitSource ? "拉取并重启" : "下载并升级";
        applyBtn.classList.toggle("u-hidden", !canShow);
        applyBtn.disabled = !canApply;
    }

    if (openPageBtn) {
        openPageBtn.textContent = isGitSource ? "查看提交记录" : "查看 Release";
    }

    if (notesWrap && notesEl) {
        const notes = (finalCheck?.release_notes || "").trim();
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
    const isGitSource = Boolean(_selfUpdateLatestData?.is_git_source);
    const gitInfo = _selfUpdateLatestData?.git_info || {};

    let confirmTitle = `升级 GAB 至 ${targetVer}`;
    let confirmMsg = "将后台下载便携更新包，随后自动关闭窗口并在退出后覆盖安装（严格保留您的 data/ 配置与适配器），升级完成会自动重启 GAB。确定继续吗？";
    let confirmBtn = "下载并升级";

    if (isGitSource) {
        confirmTitle = `更新 GAB 源码至 ${targetVer}`;
        const extras = [];
        if (gitInfo.requirements_changed) {
            extras.push("检测到 requirements.txt 有变更，重启时将自动同步 Python 依赖。");
        }
        if (gitInfo.desktop_changed) {
            extras.push("检测到桌面壳/启动器源码有变更，如需更新原生 exe 请在重启后运行 py scripts/build_desktop.py。");
        }
        confirmMsg = `将执行 git pull --ff-only 拉取远端最新代码（严格保留 data/ 与 tools/），随后自动平滑重启 GAB。${extras.length ? "\n\n" + extras.join("\n") : ""}确定继续吗？`;
        confirmBtn = "拉取并重启";
    }

    const ok = await showConfirmDialog({
        title: confirmTitle,
        message: confirmMsg,
        cancelText: "取消",
        confirmText: confirmBtn,
        isDanger: false,
    });
    if (!ok) return;

    try {
        const res = await apiCall("/api/system/self-update/apply", "POST");
        if (!res?.success) {
            showToast(res?.error || "无法启动 GAB 升级", "#f59e0b");
            return;
        }
        showToast(res.message || (isGitSource ? "已开始拉取源码更新..." : "已开始下载 GAB 更新包..."), "#3b82f6");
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
        }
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
        }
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
        window.close();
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
