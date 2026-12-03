// 游戏窗口控制公共工具：配置归一化、显示器列表、共享外壳 HTML、按钮锁与开关态管理
import { appState, uiState } from "../core/state.js";
import { apiCall } from "../core/api.js";
import { escapeHtml, showToast } from "../core/utils.js";
import { ICONS } from "../ui/icons.js";
import { getGabSelectVal, mountGabSelect, renderGabSelectHtml } from "../ui/select.js";

export const SCOPE_OPTIONS = [
    { value: "automation_only", label: "仅任务自动" },
    { value: "always", label: "始终生效" },
    { value: "off", label: "关闭" },
];

export const POST_STATE_OPTIONS = [
    { value: "normal", label: "保持正常", title: "游戏启动后保持正常窗口显示" },
    { value: "focus", label: "保持焦点", title: "启动就绪后自动恢复并前置聚焦窗口" },
    { value: "no_activate", label: "不抢焦点", title: "GAB 调整窗口尺寸与位置时不额外抢占当前焦点" },
    { value: "minimize", label: "最小化", title: "警告：多数 PC 游戏最小化后会停止渲染导致截图/OCR 脚本黑屏失败，仅支持后台句柄截图的游戏适用" },
];

export function getNormalizedWinCfg(game) {
    const raw = (game && typeof game.window_control === "object" && game.window_control) || {};
    return {
        apply_scope: raw.apply_scope || "automation_only",
        engine_hint: raw.engine_hint || "auto",
        launch_args_mode: raw.launch_args_mode || "preset",
        window_mode: raw.window_mode || "keep",
        target_width: Number(raw.target_width || 0) || 0,
        target_height: Number(raw.target_height || 0) || 0,
        target_monitor: Number(raw.target_monitor || 0) || 0,
        custom_launch_args: raw.custom_launch_args || "",
        win32_enforce: Boolean(raw.win32_enforce),
        post_launch_state: raw.post_launch_state || "normal",
        pos_x: raw.pos_x !== null && raw.pos_x !== undefined ? raw.pos_x : null,
        pos_y: raw.pos_y !== null && raw.pos_y !== undefined ? raw.pos_y : null,
        emu_sync_resolution: Boolean(raw.emu_sync_resolution),
        emu_android_width: Number(raw.emu_android_width || 0) || 0,
        emu_android_height: Number(raw.emu_android_height || 0) || 0,
        emu_android_dpi: Number(raw.emu_android_dpi || 0) || 0,
        emu_lock_window: raw.emu_lock_window || "keep",
    };
}

export function buildMonitorSelectOptions(selectedIdx = 0) {
    const opts = [{ value: "0", label: "跟随系统默认" }];
    const seen = new Set(["0"]);
    for (const m of (uiState.monitors || [])) {
        const idxStr = String(m.index || "");
        if (!idxStr || seen.has(idxStr)) continue;
        seen.add(idxStr);
        opts.push({
            value: idxStr,
            label: m.label || `显示器 ${idxStr}`,
        });
    }
    const selStr = String(selectedIdx || 0);
    if (selectedIdx > 0 && !seen.has(selStr)) {
        opts.push({ value: selStr, label: `显示器 ${selStr}` });
    }
    return opts;
}

export async function ensureWindowMonitorsLoaded(gameId = "", force = false) {
    if (uiState.monitorsLoaded && !force) {
        if (gameId) {
            const curVal = getGabSelectVal(`winctrl_monitor_${gameId}`) || "0";
            mountGabSelect(`winctrl_monitor_${gameId}`, buildMonitorSelectOptions(Number(curVal) || 0), curVal);
        }
        return;
    }
    try {
        const res = await apiCall("/api/window/monitors", "GET");
        if (res && res.success && Array.isArray(res.monitors)) {
            uiState.monitors = res.monitors;
            uiState.monitorsLoaded = true;
            if (gameId) {
                const curVal = getGabSelectVal(`winctrl_monitor_${gameId}`) || "0";
                mountGabSelect(`winctrl_monitor_${gameId}`, buildMonitorSelectOptions(Number(curVal) || 0), curVal);
            }
        }
    } catch {
        // 忽略后台刷新异常
    }
}

export function renderPostStatePillsHtml(gid, postState, isEmulator = false) {
    return `
    <div class="tactical-pill-group cols-4" id="winctrl_post_${gid}" data-val="${escapeHtml(postState)}">
        ${POST_STATE_OPTIONS.map(opt => {
            const titleText = (isEmulator && opt.value === "minimize")
                ? "走 ADB 截图的脚本通常仍可后台运行；若脚本依赖桌面 GDI 抓屏则会黑屏失败"
                : opt.title;
            return `<button type="button" class="tactical-pill ${postState === opt.value ? "active" : ""}" data-val="${opt.value}" title="${escapeHtml(titleText)}" onclick="selectTacticalPill('winctrl_post_${gid}', '${opt.value}')">${opt.label}</button>`;
        }).join("")}
    </div>`;
}

export function buildWindowControlStatusMeta(game, preNormalizedCfg = null) {
    if (!game || (game.platform !== "pc" && game.platform !== "emulator")) {
        return { active: false, text: "未启用" };
    }
    const cfg = preNormalizedCfg || getNormalizedWinCfg(game);
    if (cfg.apply_scope === "off") {
        return { active: false, text: "已关闭" };
    }
    const scopeLabel = cfg.apply_scope === "always" ? "始终生效" : "仅任务自动";
    const details = [];
    if (game.platform === "emulator") {
        if (cfg.emu_sync_resolution && cfg.emu_android_width > 0 && cfg.emu_android_height > 0) {
            details.push(`安卓 ${cfg.emu_android_width}×${cfg.emu_android_height}`);
        }
        if (cfg.emu_lock_window === "lock") details.push("锁定窗口");
        else if (cfg.emu_lock_window === "unlock") details.push("允许缩放");
        if (cfg.win32_enforce) {
            details.push(cfg.target_width > 0 && cfg.target_height > 0 ? `宿主 ${cfg.target_width}×${cfg.target_height}` : "宿主定位");
        }
    } else {
        const modeMap = { borderless: "无边框", windowed: "窗口化", fullscreen: "全屏" };
        if (modeMap[cfg.window_mode]) details.push(modeMap[cfg.window_mode]);
        if (cfg.target_width > 0 && cfg.target_height > 0) {
            details.push(`${cfg.target_width}×${cfg.target_height}`);
        }
        if (cfg.win32_enforce) details.push("Win32校准");
    }
    if (cfg.post_launch_state === "focus") details.push("保持焦点");
    else if (cfg.post_launch_state === "no_activate") details.push("不抢焦点");
    else if (cfg.post_launch_state === "minimize") details.push("最小化");

    return {
        active: true,
        text: details.length > 0 ? `${scopeLabel} · ${details.join(" · ")}` : scopeLabel,
    };
}

export function renderWin32BoxShellHtml({ gid, title, switchTitle, enabled, bodyHtml }) {
    return `
        <div id="winctrl_win32_box_${gid}" class="trigger-rule-box ${enabled ? "is-win32-active" : ""}">
            <div class="win32-card-head">
                <div class="trigger-rule-box-title">
                    ${ICONS.sliders}
                    <span>${escapeHtml(title)}</span>
                </div>
                <label class="wd-switch-inline" title="${escapeHtml(switchTitle)}">
                    <input type="checkbox" class="gab-switch" id="winctrl_enforce_${gid}" ${enabled ? "checked" : ""} onchange="onPcWin32EnforceToggle('${gid}')">
                    <span id="winctrl_enforce_state_${gid}" class="tag ${enabled ? "tag-active" : ""}">${enabled ? "已启用" : "未启用"}</span>
                </label>
            </div>
            <div id="winctrl_win32_sub_${gid}" class="win32-sub-fields ${enabled ? "" : "is-disabled"}">
                ${bodyHtml}
            </div>
        </div>`;
}

export function renderWindowPanelShellHtml({
    gid,
    isCollapsedFlag,
    headerTitle,
    headerTagHtml,
    statusMeta,
    toolbarTitle,
    toolbarButtonsHtml,
    envFieldsHtml,
    rulesGridHtml,
}) {
    return `
    <div id="sub_game_window_${gid}" class="collapsible-sub ${isCollapsedFlag ? "is-collapsed" : ""}">
        <div class="collapsible-sub-header" onclick="toggleGameWindowSubPanel('${gid}')" title="${escapeHtml(headerTitle)}">
            <div class="flex-row gap-sm">
                ${ICONS.chevron}
                ${ICONS.window}
                <span>窗口控制</span>
            </div>
            <div class="flex-row gap-sm">
                ${headerTagHtml}
                <span class="tag ${statusMeta.active ? "tag-active" : ""}">${escapeHtml(statusMeta.text)}</span>
            </div>
        </div>

        <div class="collapsible-sub-body flex-col gap-25">
            <div class="env-section-card">
                <div class="win-sub-toolbar">
                    <span class="trigger-rule-box-title">${ICONS.sliders} <span>${escapeHtml(toolbarTitle)}</span></span>
                    <div class="flex-row gap-2">
                        ${toolbarButtonsHtml}
                    </div>
                </div>
                ${envFieldsHtml}
            </div>

            <div class="trigger-rules-grid">
                ${rulesGridHtml}
            </div>

            <div id="winCtrlProbeBox_${gid}" class="pc-win-probe-box u-hidden"></div>
            <div id="winCtrlTestBar_${gid}" class="pc-win-test-bar u-hidden"></div>

            <div class="cockpit-foot-bar">
                <button type="button" class="btn btn-sm btn-primary" onclick="saveWindowControlSettings('${gid}')">
                    ${ICONS.save}
                    <span>保存窗口配置</span>
                </button>
            </div>
        </div>
    </div>`;
}

export function renderScopeSelectHtml(gid, applyScope) {
    return renderGabSelectHtml(`winctrl_scope_${gid}`, SCOPE_OPTIONS, applyScope, "", "u-w-full compact");
}

export function renderMonitorSelectHtml(gid, targetMonitor) {
    return renderGabSelectHtml(
        `winctrl_monitor_${gid}`,
        buildMonitorSelectOptions(targetMonitor),
        String(targetMonitor),
        "",
        "u-w-full compact"
    );
}

export function applyToggleSwitchGroup({ enabled, boxId, subId, stateId, disabledIds = [], containCheckSub = false }) {
    const boxEl = document.getElementById(boxId);
    const subEl = document.getElementById(subId);
    const stateEl = document.getElementById(stateId);
    if (boxEl) boxEl.classList.toggle("is-win32-active", enabled);
    if (subEl) subEl.classList.toggle("is-disabled", !enabled);
    if (stateEl) {
        stateEl.textContent = enabled ? "已启用" : "未启用";
        stateEl.classList.toggle("tag-active", enabled);
    }
    for (const id of disabledIds) {
        const el = document.getElementById(id);
        if (!el) continue;
        if (containCheckSub && subEl && !subEl.contains(el)) continue;
        el.disabled = !enabled;
    }
}

export async function withWindowActionLock({ btnId, loadingLabel, idleLabel, errorPrefix, fn }) {
    const btn = document.getElementById(btnId);
    if (btn) {
        btn.disabled = true;
        const lbl = btn.querySelector("span");
        if (lbl) lbl.textContent = loadingLabel;
    }
    try {
        await fn();
    } catch (e) {
        showToast(`${errorPrefix}: ${e.message}`, "#ef4444");
    } finally {
        if (btn) {
            btn.disabled = false;
            const lbl = btn.querySelector("span");
            if (lbl) lbl.textContent = idleLabel;
        }
    }
}

export function showWindowTestBarResult(gameId, res, fallbackMessage) {
    const testBox = document.getElementById(`winCtrlTestBar_${gameId}`);
    if (testBox) {
        testBox.textContent = res.message || fallbackMessage;
        testBox.classList.remove("u-hidden");
    }
    showToast(res.message || fallbackMessage, res.found ? "#10b981" : "#3b82f6");
}

export function collectWindowControlFromPanel(gameId) {
    const game = (appState.config.games || []).find(g => g.id === gameId);
    const prev = getNormalizedWinCfg(game);
    const parseOptCoord = (id) => {
        const el = document.getElementById(id);
        if (!el) return null;
        const raw = (el.value || "").trim();
        if (!raw) return null;
        const num = parseInt(raw, 10);
        return Number.isFinite(num) ? num : null;
    };
    const isEmulator = game && game.platform === "emulator";
    const emuSyncEl = document.getElementById(`winctrl_emusync_${gameId}`);

    return {
        apply_scope: getGabSelectVal(`winctrl_scope_${gameId}`) || prev.apply_scope,
        engine_hint: isEmulator ? prev.engine_hint : (getGabSelectVal(`winctrl_engine_${gameId}`) || prev.engine_hint),
        launch_args_mode: isEmulator ? prev.launch_args_mode : (getGabSelectVal(`winctrl_argsmode_${gameId}`) || prev.launch_args_mode),
        window_mode: isEmulator ? prev.window_mode : (getGabSelectVal(`winctrl_mode_${gameId}`) || prev.window_mode),
        target_width: Math.max(0, parseInt(document.getElementById(`winctrl_w_${gameId}`)?.value || "0", 10) || 0),
        target_height: Math.max(0, parseInt(document.getElementById(`winctrl_h_${gameId}`)?.value || "0", 10) || 0),
        target_monitor: Math.max(0, parseInt(getGabSelectVal(`winctrl_monitor_${gameId}`) || "0", 10) || 0),
        custom_launch_args: isEmulator ? prev.custom_launch_args : (document.getElementById(`winctrl_args_${gameId}`)?.value || "").trim(),
        win32_enforce: Boolean(document.getElementById(`winctrl_enforce_${gameId}`)?.checked),
        post_launch_state: document.getElementById(`winctrl_post_${gameId}`)?.getAttribute("data-val") || "normal",
        pos_x: parseOptCoord(`winctrl_x_${gameId}`),
        pos_y: parseOptCoord(`winctrl_y_${gameId}`),
        emu_sync_resolution: emuSyncEl ? Boolean(emuSyncEl.checked) : prev.emu_sync_resolution,
        emu_android_width: document.getElementById(`winctrl_emuw_${gameId}`)
            ? Math.max(0, parseInt(document.getElementById(`winctrl_emuw_${gameId}`)?.value || "0", 10) || 0)
            : prev.emu_android_width,
        emu_android_height: document.getElementById(`winctrl_emuh_${gameId}`)
            ? Math.max(0, parseInt(document.getElementById(`winctrl_emuh_${gameId}`)?.value || "0", 10) || 0)
            : prev.emu_android_height,
        emu_android_dpi: document.getElementById(`winctrl_emudpi_${gameId}`)
            ? Math.max(0, parseInt(document.getElementById(`winctrl_emudpi_${gameId}`)?.value || "0", 10) || 0)
            : prev.emu_android_dpi,
        emu_lock_window: isEmulator ? (getGabSelectVal(`winctrl_emulock_${gameId}`) || prev.emu_lock_window) : prev.emu_lock_window,
    };
}
