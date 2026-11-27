// 游戏环境层级：PC / 模拟器启动参数与桌面窗口控制子面板（沿用脚本卡片 .collapsible-sub 规范）
import { appState, uiState, isCollapsed, toggleCollapsible } from "../core/state.js";
import { apiCall, refreshState } from "../core/api.js";
import { escapeHtml, showToast } from "../core/utils.js";
import { ICONS } from "../ui/icons.js";
import { getGabSelectVal, mountGabSelect, renderGabSelectHtml, setGabSelectVal } from "../ui/select.js";
import { selectTacticalPill } from "./diagnostics.js";

const SCOPE_OPTIONS = [
    { value: "automation_only", label: "仅任务自动" },
    { value: "always", label: "始终生效" },
    { value: "off", label: "关闭" },
];

const POST_STATE_OPTIONS = [
    { value: "normal", label: "保持正常", title: "游戏启动后保持正常窗口显示" },
    { value: "focus", label: "保持焦点", title: "启动就绪后自动恢复并前置聚焦窗口" },
    { value: "no_activate", label: "不抢焦点", title: "GAB 调整窗口尺寸与位置时不额外抢占当前焦点" },
    { value: "minimize", label: "最小化", title: "警告：多数 PC 游戏最小化后会停止渲染导致截图/OCR 脚本黑屏失败，仅支持后台句柄截图的游戏适用" },
];

const WINDOW_MODE_OPTIONS = [
    { value: "keep", label: "不干预窗口模式" },
    { value: "borderless", label: "无边框窗口" },
    { value: "windowed", label: "标准窗口化" },
    { value: "fullscreen", label: "全屏" },
];

const ENGINE_OPTIONS = [
    { value: "auto", label: "自动识别 (推荐)" },
    { value: "unity", label: "Unity 引擎" },
    { value: "unreal", label: "Unreal (UE) 引擎" },
    { value: "custom", label: "自定义 / 不套模板" },
];

const ARGS_MODE_OPTIONS = [
    { value: "preset", label: "引擎预设 + 附加参数" },
    { value: "custom", label: "仅使用自定义参数" },
    { value: "none", label: "不注入 CLI 参数" },
];

const RES_PRESET_OPTIONS = [
    { value: "0x0", label: "不限制" },
    { value: "1280x720", label: "1280×720" },
    { value: "1600x900", label: "1600×900" },
    { value: "1920x1080", label: "1920×1080" },
    { value: "custom", label: "自定义尺寸" },
];

const EMU_RES_PRESET_OPTIONS = [
    { value: "0x0x0", label: "保持当前 (不改)" },
    { value: "1280x720x240", label: "1280×720 · 240 DPI" },
    { value: "1920x1080x280", label: "1920×1080 · 280 DPI" },
    { value: "720x1280x320", label: "720×1280 · 320 DPI (竖屏)" },
    { value: "custom", label: "自定义" },
];

const EMU_LOCK_OPTIONS = [
    { value: "keep", label: "不干预窗口锁定" },
    { value: "lock", label: "锁定窗口大小" },
    { value: "unlock", label: "允许缩放窗口" },
];

function resolveResPresetValue(w, h) {
    const nw = Number(w || 0) || 0;
    const nh = Number(h || 0) || 0;
    if (nw <= 0 && nh <= 0) return "0x0";
    const key = `${nw}x${nh}`;
    return RES_PRESET_OPTIONS.some(o => o.value === key) ? key : "custom";
}

function resolveEmuResPresetValue(w, h, dpi) {
    const nw = Number(w || 0) || 0;
    const nh = Number(h || 0) || 0;
    const nd = Number(dpi || 0) || 0;
    if (nw <= 0 && nh <= 0) return "0x0x0";
    const key = `${nw}x${nh}x${nd}`;
    if (EMU_RES_PRESET_OPTIONS.some(o => o.value === key)) return key;
    if (nd === 0) {
        const matchNoDpi = EMU_RES_PRESET_OPTIONS.find(o => o.value.startsWith(`${nw}x${nh}x`));
        if (matchNoDpi) return matchNoDpi.value;
    }
    return "custom";
}

function getNormalizedWinCfg(game) {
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

function getEngineBadgeLabel(engineHint) {
    const map = {
        auto: "自动识别",
        unity: "Unity 引擎",
        unreal: "Unreal 引擎",
        custom: "自定义",
    };
    return map[engineHint] || "自动识别";
}

function buildMonitorSelectOptions(selectedIdx = 0) {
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

function renderPostStatePillsHtml(gid, postState, isEmulator = false) {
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

export function buildWindowControlSummaryText(game) {
    if (!game || (game.platform !== "pc" && game.platform !== "emulator")) return "";
    const meta = buildWindowControlStatusMeta(game);
    return meta.active ? `窗口控制: ${meta.text}` : "窗口控制: 已关闭";
}

function renderEmulatorWindowPanelHtml(game, isCollapsedFlag, cfg) {
    const gid = escapeHtml(game.id);
    const winSubId = `sub_game_window_${gid}`;
    const curEmuPreset = resolveEmuResPresetValue(cfg.emu_android_width, cfg.emu_android_height, cfg.emu_android_dpi);
    const emuIdx = Number(game.emulator_index || 0) || 0;
    const statusMeta = buildWindowControlStatusMeta(game, cfg);

    return `
    <div id="${winSubId}" class="collapsible-sub ${isCollapsedFlag ? "is-collapsed" : ""}">
        <div class="collapsible-sub-header" onclick="toggleGameWindowSubPanel('${gid}')">
            <div class="flex-row gap-sm">
                ${ICONS.chevron}
                ${ICONS.window}
                <span>模拟器参数与宿主窗口控制</span>
            </div>
            <div class="flex-row gap-sm">
                <span id="winCtrlEmuDriverTag_${gid}" class="tag">实例 #${emuIdx}</span>
                <span class="tag ${statusMeta.active ? "tag-active" : ""}">${escapeHtml(statusMeta.text)}</span>
            </div>
        </div>

        <div class="collapsible-sub-body flex-col gap-25">
            <div class="env-section-card">
                <div class="win-sub-toolbar">
                    <span class="trigger-rule-box-title">${ICONS.sliders} <span>全局调度与窗口检测</span></span>
                    <div class="flex-row gap-2">
                        <button type="button" id="btnProbeEmuWin_${gid}" class="btn btn-sm" onclick="probeEmulatorWindowForGame('${gid}')" title="探测控制台 CLI 能力、当前安卓内部分辨率与宿主桌面坐标">
                            <span>探测当前尺寸</span>
                        </button>
                        <button type="button" id="btnTestEmuWin_${gid}" class="btn btn-sm" onclick="testEmulatorWindowForGame('${gid}')" title="按当前参数测试启动模拟器并校准宿主窗口定位">
                            <span>测试启动与定位</span>
                        </button>
                    </div>
                </div>
                <div class="env-form-grid cols-2">
                    <div class="trigger-rule-item">
                        <label>生效范围:</label>
                        ${renderGabSelectHtml(`winctrl_scope_${gid}`, SCOPE_OPTIONS, cfg.apply_scope, "", "u-w-full compact")}
                    </div>
                    <div class="trigger-rule-item">
                        <label>目标显示器:</label>
                        ${renderGabSelectHtml(`winctrl_monitor_${gid}`, buildMonitorSelectOptions(cfg.target_monitor), String(cfg.target_monitor), "", "u-w-full compact")}
                    </div>
                </div>
                <div class="trigger-rule-item">
                    <label>模拟器启动后窗口状态:</label>
                    ${renderPostStatePillsHtml(gid, cfg.post_launch_state, true)}
                </div>
            </div>

            <div class="trigger-rules-grid">
                <div id="winctrl_emusync_box_${gid}" class="trigger-rule-box ${cfg.emu_sync_resolution ? "is-win32-active" : ""}">
                    <div class="win32-card-head">
                        <div class="trigger-rule-box-title">
                            ${ICONS.terminal}
                            <span>模拟器内部参数 (Pre-Launch CLI)</span>
                        </div>
                        <label class="wd-switch-inline" title="开启后，在冷启动模拟器前自动写入安卓内部分辨率与 DPI">
                            <input type="checkbox" class="gab-switch" id="winctrl_emusync_${gid}" ${cfg.emu_sync_resolution ? "checked" : ""} onchange="onEmulatorSyncToggle('${gid}')">
                            <span id="winctrl_emusync_state_${gid}" class="tag ${cfg.emu_sync_resolution ? "tag-active" : ""}">${cfg.emu_sync_resolution ? "已启用" : "未启用"}</span>
                        </label>
                    </div>
                    <div id="winctrl_emusync_sub_${gid}" class="win32-sub-fields ${cfg.emu_sync_resolution ? "" : "is-disabled"}">
                        <div class="trigger-rule-item">
                            <label>安卓画面分辨率 (宽 × 高 / DPI):</label>
                            <div class="emu-win-res-combo">
                                ${renderGabSelectHtml(`winctrl_emures_preset_${gid}`, EMU_RES_PRESET_OPTIONS, curEmuPreset, (val) => onEmulatorResPresetSelect(game.id, val), "u-w-full compact")}
                                <input id="winctrl_emuw_${gid}" type="number" class="input input-sm" min="0" max="7680" value="${cfg.emu_android_width > 0 ? cfg.emu_android_width : ""}" placeholder="宽" oninput="onEmulatorResInput('${gid}')" ${cfg.emu_sync_resolution ? "" : "disabled"}>
                                <span class="pc-win-res-x">×</span>
                                <input id="winctrl_emuh_${gid}" type="number" class="input input-sm" min="0" max="4320" value="${cfg.emu_android_height > 0 ? cfg.emu_android_height : ""}" placeholder="高" oninput="onEmulatorResInput('${gid}')" ${cfg.emu_sync_resolution ? "" : "disabled"}>
                                <input id="winctrl_emudpi_${gid}" type="number" class="input input-sm" min="0" max="960" value="${cfg.emu_android_dpi > 0 ? cfg.emu_android_dpi : ""}" placeholder="DPI" oninput="onEmulatorResInput('${gid}')" ${cfg.emu_sync_resolution ? "" : "disabled"}>
                            </div>
                        </div>
                        <div class="trigger-rule-item">
                            <label>模拟器窗口锁定策略 (需驱动支持):</label>
                            ${renderGabSelectHtml(`winctrl_emulock_${gid}`, EMU_LOCK_OPTIONS, cfg.emu_lock_window, "", "u-w-full compact")}
                        </div>
                        <div class="text-sub-xs">仅在实例未运行冷启动前写入生效；运行中不会强杀重启</div>
                    </div>
                </div>

                <div id="winctrl_win32_box_${gid}" class="trigger-rule-box ${cfg.win32_enforce ? "is-win32-active" : ""}">
                    <div class="win32-card-head">
                        <div class="trigger-rule-box-title">
                            ${ICONS.sliders}
                            <span>Win32 宿主窗口定位与缩放 (Post-Launch)</span>
                        </div>
                        <label class="wd-switch-inline" title="开启后，模拟器就绪时将通过 Win32 API 移至指定显示器、坐标或缩放宿主窗口">
                            <input type="checkbox" class="gab-switch" id="winctrl_enforce_${gid}" ${cfg.win32_enforce ? "checked" : ""} onchange="onPcWin32EnforceToggle('${gid}')">
                            <span id="winctrl_enforce_state_${gid}" class="tag ${cfg.win32_enforce ? "tag-active" : ""}">${cfg.win32_enforce ? "已启用" : "未启用"}</span>
                        </label>
                    </div>
                    <div id="winctrl_win32_sub_${gid}" class="win32-sub-fields ${cfg.win32_enforce ? "" : "is-disabled"}">
                        <div class="grid-cols-2">
                            <div class="trigger-rule-item">
                                <label>宿主桌面宽 (留空不改尺寸):</label>
                                <input id="winctrl_w_${gid}" type="number" class="input input-sm" min="0" max="7680" value="${cfg.target_width > 0 ? cfg.target_width : ""}" placeholder="保持现有大小" ${cfg.win32_enforce ? "" : "disabled"}>
                            </div>
                            <div class="trigger-rule-item">
                                <label>宿主桌面高 (留空不改尺寸):</label>
                                <input id="winctrl_h_${gid}" type="number" class="input input-sm" min="0" max="4320" value="${cfg.target_height > 0 ? cfg.target_height : ""}" placeholder="保持现有大小" ${cfg.win32_enforce ? "" : "disabled"}>
                            </div>
                        </div>
                        <div class="grid-cols-2">
                            <div class="trigger-rule-item">
                                <label>窗口 X 坐标 (留空居中):</label>
                                <input id="winctrl_x_${gid}" type="number" class="input input-sm" value="${cfg.pos_x !== null ? cfg.pos_x : ""}" placeholder="留空居中" ${cfg.win32_enforce ? "" : "disabled"}>
                            </div>
                            <div class="trigger-rule-item">
                                <label>窗口 Y 坐标 (留空居中):</label>
                                <input id="winctrl_y_${gid}" type="number" class="input input-sm" value="${cfg.pos_y !== null ? cfg.pos_y : ""}" placeholder="留空居中" ${cfg.win32_enforce ? "" : "disabled"}>
                            </div>
                        </div>
                        <div class="text-sub-xs">支持跨显示器多开平铺定位；宽高留空仅移动位置，不缩放画面</div>
                    </div>
                </div>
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

export function renderWindowControlPanelHtml(game) {
    if (!game) return "";
    const cfg = getNormalizedWinCfg(game);
    const winCollapsed = isCollapsed(`sub_game_window_${game.id}`, true);
    if (game.platform === "emulator") {
        return renderEmulatorWindowPanelHtml(game, winCollapsed, cfg);
    }
    if (game.platform !== "pc") return "";
    const gid = escapeHtml(game.id);
    const winSubId = `sub_game_window_${gid}`;
    const curResPreset = resolveResPresetValue(cfg.target_width, cfg.target_height);
    const statusMeta = buildWindowControlStatusMeta(game, cfg);

    return `
    <div id="${winSubId}" class="collapsible-sub ${winCollapsed ? "is-collapsed" : ""}">
        <div class="collapsible-sub-header" onclick="toggleGameWindowSubPanel('${gid}')">
            <div class="flex-row gap-sm">
                ${ICONS.chevron}
                ${ICONS.window}
                <span>PC 启动参数与窗口控制</span>
            </div>
            <div class="flex-row gap-sm">
                <span id="winCtrlEngineTag_${gid}" class="tag">${escapeHtml(getEngineBadgeLabel(cfg.engine_hint))}</span>
                <span class="tag ${statusMeta.active ? "tag-active" : ""}">${escapeHtml(statusMeta.text)}</span>
            </div>
        </div>

        <div class="collapsible-sub-body flex-col gap-25">
            <div class="env-section-card">
                <div class="win-sub-toolbar">
                    <span class="trigger-rule-box-title">${ICONS.sliders} <span>全局调度与窗口自查</span></span>
                    <div class="flex-row gap-2">
                        <button type="button" id="btnProbePcWin_${gid}" class="btn btn-sm" onclick="probePcLaunchForGame('${gid}')" title="扫描引擎目录指纹与可复用的安全窗口参数">
                            <span>自查参数</span>
                        </button>
                        <button type="button" id="btnTestPcWin_${gid}" class="btn btn-sm" onclick="testPcWindowForGame('${gid}')" title="按当前参数测试拉起游戏并校验客户区尺寸">
                            <span>测试窗口</span>
                        </button>
                    </div>
                </div>
                <div class="env-form-grid cols-3">
                    <div class="trigger-rule-item">
                        <label>生效范围:</label>
                        ${renderGabSelectHtml(`winctrl_scope_${gid}`, SCOPE_OPTIONS, cfg.apply_scope, "", "u-w-full compact")}
                    </div>
                    <div class="trigger-rule-item">
                        <label>目标窗口模式:</label>
                        ${renderGabSelectHtml(`winctrl_mode_${gid}`, WINDOW_MODE_OPTIONS, cfg.window_mode, "", "u-w-full compact")}
                    </div>
                    <div class="trigger-rule-item">
                        <label>目标显示器:</label>
                        ${renderGabSelectHtml(`winctrl_monitor_${gid}`, buildMonitorSelectOptions(cfg.target_monitor), String(cfg.target_monitor), "", "u-w-full compact")}
                    </div>
                </div>

                <div class="env-form-grid cols-2">
                    <div class="trigger-rule-item">
                        <label>目标画面分辨率 (客户区宽 × 高):</label>
                        <div class="pc-win-res-combo">
                            ${renderGabSelectHtml(`winctrl_res_preset_${gid}`, RES_PRESET_OPTIONS, curResPreset, (val) => onPcResolutionPresetSelect(game.id, val), "u-w-full compact")}
                            <input id="winctrl_w_${gid}" type="number" class="input input-sm" min="0" max="7680" value="${cfg.target_width > 0 ? cfg.target_width : ""}" placeholder="宽" oninput="onPcResolutionInput('${gid}')">
                            <span class="pc-win-res-x">×</span>
                            <input id="winctrl_h_${gid}" type="number" class="input input-sm" min="0" max="4320" value="${cfg.target_height > 0 ? cfg.target_height : ""}" placeholder="高" oninput="onPcResolutionInput('${gid}')">
                        </div>
                    </div>
                    <div class="trigger-rule-item">
                        <label>游戏启动后窗口状态:</label>
                        ${renderPostStatePillsHtml(gid, cfg.post_launch_state, false)}
                    </div>
                </div>
            </div>

            <div class="trigger-rules-grid">
                <div class="trigger-rule-box">
                    <div class="trigger-rule-box-title">
                        ${ICONS.terminal}
                        <span>CLI 参数策略 (Pre-Launch)</span>
                    </div>
                    <div class="grid-cols-2">
                        <div class="trigger-rule-item">
                            <label>引擎模板:</label>
                            ${renderGabSelectHtml(`winctrl_engine_${gid}`, ENGINE_OPTIONS, cfg.engine_hint, "", "u-w-full compact")}
                        </div>
                        <div class="trigger-rule-item">
                            <label>参数注入模式:</label>
                            ${renderGabSelectHtml(`winctrl_argsmode_${gid}`, ARGS_MODE_OPTIONS, cfg.launch_args_mode, "", "u-w-full compact")}
                        </div>
                    </div>
                    <div class="trigger-rule-item">
                        <label>附加 / 自定义 CLI 参数 (可选):</label>
                        <input id="winctrl_args_${gid}" class="input input-sm font-mono" value="${escapeHtml(cfg.custom_launch_args)}" placeholder="如 -popupwindow -nolog">
                    </div>
                </div>

                <div id="winctrl_win32_box_${gid}" class="trigger-rule-box ${cfg.win32_enforce ? "is-win32-active" : ""}">
                    <div class="win32-card-head">
                        <div class="trigger-rule-box-title">
                            ${ICONS.sliders}
                            <span>Win32 句柄兜底校准 (Post-Launch)</span>
                        </div>
                        <label class="wd-switch-inline" title="开启后，游戏窗口上线时将通过 Win32 API 校准无边框样式、客户区尺寸与屏幕坐标">
                            <input type="checkbox" class="gab-switch" id="winctrl_enforce_${gid}" ${cfg.win32_enforce ? "checked" : ""} onchange="onPcWin32EnforceToggle('${gid}')">
                            <span id="winctrl_enforce_state_${gid}" class="tag ${cfg.win32_enforce ? "tag-active" : ""}">${cfg.win32_enforce ? "已启用" : "未启用"}</span>
                        </label>
                    </div>
                    <div id="winctrl_win32_sub_${gid}" class="win32-sub-fields ${cfg.win32_enforce ? "" : "is-disabled"}">
                        <div class="grid-cols-2">
                            <div class="trigger-rule-item">
                                <label>窗口 X 坐标 (留空居中):</label>
                                <input id="winctrl_x_${gid}" type="number" class="input input-sm" value="${cfg.pos_x !== null ? cfg.pos_x : ""}" placeholder="留空不移动" ${cfg.win32_enforce ? "" : "disabled"}>
                            </div>
                            <div class="trigger-rule-item">
                                <label>窗口 Y 坐标 (留空居中):</label>
                                <input id="winctrl_y_${gid}" type="number" class="input input-sm" value="${cfg.pos_y !== null ? cfg.pos_y : ""}" placeholder="留空不移动" ${cfg.win32_enforce ? "" : "disabled"}>
                            </div>
                        </div>
                        <div class="text-sub-xs">开启后才会应用尺寸强改、跨屏定位（非 Unity）及 X/Y 坐标；关闭时仅注入 CLI 参数</div>
                    </div>
                </div>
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

export function toggleGameWindowSubPanel(gameId) {
    toggleCollapsible(`sub_game_window_${gameId}`, () => {
        ensureWindowMonitorsLoaded(gameId, !uiState.monitorsLoaded);
    });
}

export function applyPcResolutionPresetForGame(gameId, w, h) {
    const wEl = document.getElementById(`winctrl_w_${gameId}`);
    const hEl = document.getElementById(`winctrl_h_${gameId}`);
    if (wEl) wEl.value = w > 0 ? String(w) : "";
    if (hEl) hEl.value = h > 0 ? String(h) : "";
    setGabSelectVal(`winctrl_res_preset_${gameId}`, resolveResPresetValue(w, h), true);
    if (w > 0 && (getGabSelectVal(`winctrl_mode_${gameId}`) || "keep") === "keep") {
        setGabSelectVal(`winctrl_mode_${gameId}`, "borderless", true);
    }
}

export function onPcResolutionPresetSelect(gameId, val) {
    if (val === "custom") return;
    if (val === "0x0") {
        applyPcResolutionPresetForGame(gameId, 0, 0);
        return;
    }
    const parts = String(val || "").split("x");
    if (parts.length === 2) {
        const w = parseInt(parts[0], 10) || 0;
        const h = parseInt(parts[1], 10) || 0;
        applyPcResolutionPresetForGame(gameId, w, h);
    }
}

export function onPcResolutionInput(gameId) {
    const w = parseInt(document.getElementById(`winctrl_w_${gameId}`)?.value || "0", 10) || 0;
    const h = parseInt(document.getElementById(`winctrl_h_${gameId}`)?.value || "0", 10) || 0;
    setGabSelectVal(`winctrl_res_preset_${gameId}`, resolveResPresetValue(w, h), true);
}

export function onEmulatorSyncToggle(gameId) {
    const enabled = Boolean(document.getElementById(`winctrl_emusync_${gameId}`)?.checked);
    const boxEl = document.getElementById(`winctrl_emusync_box_${gameId}`);
    const subEl = document.getElementById(`winctrl_emusync_sub_${gameId}`);
    const stateEl = document.getElementById(`winctrl_emusync_state_${gameId}`);
    if (boxEl) boxEl.classList.toggle("is-win32-active", enabled);
    if (subEl) subEl.classList.toggle("is-disabled", !enabled);
    if (stateEl) {
        stateEl.textContent = enabled ? "已启用" : "未启用";
        stateEl.classList.toggle("tag-active", enabled);
    }
    for (const id of [`winctrl_emuw_${gameId}`, `winctrl_emuh_${gameId}`, `winctrl_emudpi_${gameId}`]) {
        const el = document.getElementById(id);
        if (el) el.disabled = !enabled;
    }
}

export function onEmulatorResPresetSelect(gameId, val) {
    if (val === "custom") return;
    const parts = String(val || "0x0x0").split("x");
    const w = parseInt(parts[0] || "0", 10) || 0;
    const h = parseInt(parts[1] || "0", 10) || 0;
    const dpi = parseInt(parts[2] || "0", 10) || 0;
    const wEl = document.getElementById(`winctrl_emuw_${gameId}`);
    const hEl = document.getElementById(`winctrl_emuh_${gameId}`);
    const dEl = document.getElementById(`winctrl_emudpi_${gameId}`);
    if (wEl) wEl.value = w > 0 ? String(w) : "";
    if (hEl) hEl.value = h > 0 ? String(h) : "";
    if (dEl) dEl.value = dpi > 0 ? String(dpi) : "";
    setGabSelectVal(`winctrl_emures_preset_${gameId}`, resolveEmuResPresetValue(w, h, dpi), true);
}

export function onEmulatorResInput(gameId) {
    const w = parseInt(document.getElementById(`winctrl_emuw_${gameId}`)?.value || "0", 10) || 0;
    const h = parseInt(document.getElementById(`winctrl_emuh_${gameId}`)?.value || "0", 10) || 0;
    const d = parseInt(document.getElementById(`winctrl_emudpi_${gameId}`)?.value || "0", 10) || 0;
    setGabSelectVal(`winctrl_emures_preset_${gameId}`, resolveEmuResPresetValue(w, h, d), true);
}

export function onPcWin32EnforceToggle(gameId) {
    const enabled = Boolean(document.getElementById(`winctrl_enforce_${gameId}`)?.checked);
    const boxEl = document.getElementById(`winctrl_win32_box_${gameId}`);
    const subEl = document.getElementById(`winctrl_win32_sub_${gameId}`);
    const stateEl = document.getElementById(`winctrl_enforce_state_${gameId}`);
    const xEl = document.getElementById(`winctrl_x_${gameId}`);
    const yEl = document.getElementById(`winctrl_y_${gameId}`);
    const wEl = document.getElementById(`winctrl_w_${gameId}`);
    const hEl = document.getElementById(`winctrl_h_${gameId}`);

    if (boxEl) boxEl.classList.toggle("is-win32-active", enabled);
    if (subEl) subEl.classList.toggle("is-disabled", !enabled);
    if (stateEl) {
        stateEl.textContent = enabled ? "已启用" : "未启用";
        stateEl.classList.toggle("tag-active", enabled);
    }
    if (xEl) xEl.disabled = !enabled;
    if (yEl) yEl.disabled = !enabled;
    if (wEl && subEl && subEl.contains(wEl)) wEl.disabled = !enabled;
    if (hEl && subEl && subEl.contains(hEl)) hEl.disabled = !enabled;
}

function collectWindowControlFromPanel(gameId) {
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

export function applySuggestedPcPresetForGame(gameId, mode, w, h, encodedExtraArgs = "") {
    if (mode) setGabSelectVal(`winctrl_mode_${gameId}`, mode, true);
    if (w > 0 && h > 0) {
        applyPcResolutionPresetForGame(gameId, w, h);
    }
    if (encodedExtraArgs) {
        let extra = encodedExtraArgs;
        try { extra = decodeURIComponent(extra); } catch {}
        extra = extra.trim();
        if (extra) {
            const inputEl = document.getElementById(`winctrl_args_${gameId}`);
            if (inputEl) inputEl.value = extra;
        }
    }
    showToast("已填入推荐窗口预设", "#10b981");
}

export async function probePcLaunchForGame(gameId) {
    const game = (appState.config.games || []).find(g => g.id === gameId);
    if (!game) return;
    const execPath = (game.game_exec_path || "").trim();
    const procs = (game.game_process_names || []).join(",");
    const probeBox = document.getElementById(`winCtrlProbeBox_${gameId}`);
    const engineTag = document.getElementById(`winCtrlEngineTag_${gameId}`);
    const btn = document.getElementById(`btnProbePcWin_${gameId}`);

    if (!execPath && !procs) {
        showToast("请先在「编辑游戏」中配置游戏可执行文件路径", "#f59e0b");
        return;
    }

    ensureWindowMonitorsLoaded(gameId, true);

    if (btn) {
        btn.disabled = true;
        const lbl = btn.querySelector("span");
        if (lbl) lbl.textContent = "自查中...";
    }
    try {
        const qs = new URLSearchParams({ exec_path: execPath, process_names: procs });
        const res = await apiCall(`/api/games/probe-pc-launch?${qs.toString()}`, "GET");
        if (!res.success) {
            showToast(res.error || "自查参数失败", "#ef4444");
            return;
        }
        const fp = res.fingerprint || {};
        const liveList = res.live_processes || [];
        if (engineTag) engineTag.textContent = fp.engine_label || "未识别";
        if (!probeBox) return;

        const parts = [];
        const ev = (fp.evidence || []).length ? `依据: ${escapeHtml(fp.evidence.join(", "))}` : "未命中引擎目录特征";
        parts.push(`<div><strong>引擎指纹：</strong>${escapeHtml(fp.engine_label || "未知")} <span class="text-muted-sm">(${ev})</span></div>`);

        if ((fp.warnings || []).length) {
            parts.push(`<div class="pc-win-warn">${fp.warnings.map(w => escapeHtml(w)).join("<br>")}</div>`);
        }

        const safeLive = liveList.find(lp => lp.has_safe_args && Array.isArray(lp.safe_args) && lp.safe_args.length > 0);
        if (safeLive) {
            const safeStr = safeLive.safe_args.join(" ");
            parts.push(`
                <div class="pc-win-probe-actions">
                    <span>检测到运行中进程 <code>${escapeHtml(safeLive.name)}</code> 存在可复用的安全窗口参数（已跳过运行时业务与凭据参数）</span>
                    <button type="button" class="btn btn-sm" onclick="applySuggestedPcPresetForGame('${escapeHtml(gameId)}', '', 0, 0, '${encodeURIComponent(safeStr)}')">填入安全窗口参数</button>
                </div>
            `);
        } else if (liveList.length > 0) {
            parts.push(`<div class="text-muted-sm">已探测到运行中游戏进程，未发现需要提取的额外窗口参数。</div>`);
        }

        if (fp.engine === "unity" || fp.engine === "unreal") {
            parts.push(`
                <div class="pc-win-probe-actions">
                    <button type="button" class="btn btn-sm" onclick="applySuggestedPcPresetForGame('${escapeHtml(gameId)}', 'borderless', 1280, 720)">套用 1280×720 无边框</button>
                    <button type="button" class="btn btn-sm" onclick="applySuggestedPcPresetForGame('${escapeHtml(gameId)}', 'borderless', 1920, 1080)">套用 1920×1080 无边框</button>
                </div>
            `);
        }

        probeBox.innerHTML = parts.join("");
        probeBox.classList.remove("u-hidden");
    } catch (e) {
        showToast("自查异常: " + e.message, "#ef4444");
    } finally {
        if (btn) {
            btn.disabled = false;
            const lbl = btn.querySelector("span");
            if (lbl) lbl.textContent = "自查参数";
        }
    }
}

export async function testPcWindowForGame(gameId) {
    const game = (appState.config.games || []).find(g => g.id === gameId);
    if (!game) return;
    if (!(game.game_exec_path || "").trim()) {
        showToast("请先在「编辑游戏」中配置游戏可执行文件路径", "#f59e0b");
        return;
    }

    const testBox = document.getElementById(`winCtrlTestBar_${gameId}`);
    const btn = document.getElementById(`btnTestPcWin_${gameId}`);
    if (btn) {
        btn.disabled = true;
        const lbl = btn.querySelector("span");
        if (lbl) lbl.textContent = "测试中...";
    }
    try {
        const res = await apiCall("/api/games/test-pc-window", "POST", {
            name: game.name || "PC测试",
            game_exec_path: game.game_exec_path || "",
            game_process_names: game.game_process_names || [],
            window_control: collectWindowControlFromPanel(gameId),
        });
        if (!res.success) {
            showToast(res.error || res.detail || "测试窗口失败", "#ef4444");
            return;
        }
        if (testBox) {
            testBox.textContent = res.message || "窗口测试完成";
            testBox.classList.remove("u-hidden");
        }
        showToast(res.message || "窗口测试完成", res.found ? "#10b981" : "#3b82f6");
    } catch (e) {
        showToast("测试失败: " + e.message, "#ef4444");
    } finally {
        if (btn) {
            btn.disabled = false;
            const lbl = btn.querySelector("span");
            if (lbl) lbl.textContent = "测试窗口";
        }
    }
}

export async function probeEmulatorWindowForGame(gameId) {
    const game = (appState.config.games || []).find(g => g.id === gameId);
    if (!game) return;
    const emuDir = (game.emulator_dir || "").trim();
    const emuIdx = Number(game.emulator_index || 0) || 0;
    const procs = (game.game_process_names || []).join(",");
    const probeBox = document.getElementById(`winCtrlProbeBox_${gameId}`);
    const drvTag = document.getElementById(`winCtrlEmuDriverTag_${gameId}`);
    const btn = document.getElementById(`btnProbeEmuWin_${gameId}`);

    if (!emuDir) {
        showToast("请先在「编辑游戏」中配置模拟器安装目录", "#f59e0b");
        return;
    }

    ensureWindowMonitorsLoaded(gameId, true);

    if (btn) {
        btn.disabled = true;
        const lbl = btn.querySelector("span");
        if (lbl) lbl.textContent = "探测中...";
    }
    try {
        const qs = new URLSearchParams({
            emu_dir: emuDir,
            index: String(emuIdx),
            process_names: procs,
        });
        const res = await apiCall(`/api/games/probe-emulator-window?${qs.toString()}`, "GET");
        if (!res.success) {
            showToast(res.error || "探测失败", "#ef4444");
            return;
        }
        const caps = res.capabilities || {};
        const inst = res.instance || {};
        const win = inst.window || {};
        if (drvTag) {
            drvTag.textContent = `${caps.driver_label || "模拟器"} #${emuIdx}`;
        }
        if (!probeBox) return;

        const parts = [];
        const capFlags = [
            `安卓分辨率CLI: ${caps.supports_android_resolution ? "支持" : "不支持"}`,
            `锁定窗口CLI: ${caps.supports_lock_window ? "支持" : "不支持"}`,
            `Win32宿主定位: ${caps.supports_host_win32 ? "支持" : "不支持"}`,
        ];
        parts.push(`<div><strong>驱动能力：</strong>${escapeHtml(caps.driver_label || "未识别")} <span class="text-muted-sm">(${escapeHtml(capFlags.join(" · "))})</span></div>`);

        const aw = Number(inst.android_width || 0);
        const ah = Number(inst.android_height || 0);
        const adpi = Number(inst.android_dpi || 0);
        const resTxt = aw > 0 && ah > 0 ? `${aw}×${ah}${adpi > 0 ? ` (${adpi} DPI)` : ""}` : "未读取（冷启动或运行后可查看）";
        const winTxt = win && win.hwnd
            ? `外框 ${win.window_w}×${win.window_h} (客户区 ${win.client_w}×${win.client_h}) @ (${win.window_x}, ${win.window_y})`
            : (inst.is_running ? "运行中（未匹配到可见主窗）" : "实例当前未运行");
        parts.push(`<div><strong>当前实测：</strong>安卓 ${escapeHtml(resTxt)} · 宿主窗口 ${escapeHtml(winTxt)}</div>`);

        if ((caps.warnings || []).length) {
            parts.push(`<div class="pc-win-warn">${caps.warnings.map(w => escapeHtml(w)).join("<br>")}</div>`);
        }

        probeBox.innerHTML = parts.join("");
        probeBox.classList.remove("u-hidden");
    } catch (e) {
        showToast("探测异常: " + e.message, "#ef4444");
    } finally {
        if (btn) {
            btn.disabled = false;
            const lbl = btn.querySelector("span");
            if (lbl) lbl.textContent = "探测当前尺寸";
        }
    }
}

export async function testEmulatorWindowForGame(gameId) {
    const game = (appState.config.games || []).find(g => g.id === gameId);
    if (!game) return;
    if (!(game.emulator_dir || "").trim()) {
        showToast("请先在「编辑游戏」中配置模拟器安装目录", "#f59e0b");
        return;
    }

    const testBox = document.getElementById(`winCtrlTestBar_${gameId}`);
    const btn = document.getElementById(`btnTestEmuWin_${gameId}`);
    if (btn) {
        btn.disabled = true;
        const lbl = btn.querySelector("span");
        if (lbl) lbl.textContent = "启动测试中...";
    }
    try {
        const res = await apiCall("/api/games/test-emulator-window", "POST", {
            name: game.name || "模拟器测试",
            emulator_dir: game.emulator_dir || "",
            emulator_index: Number(game.emulator_index || 0) || 0,
            game_process_names: game.game_process_names || [],
            window_control: collectWindowControlFromPanel(gameId),
        });
        if (!res.success) {
            showToast(res.error || res.detail || "测试启动失败", "#ef4444");
            return;
        }
        if (testBox) {
            testBox.textContent = res.message || "模拟器窗口测试完成";
            testBox.classList.remove("u-hidden");
        }
        showToast(res.message || "模拟器窗口测试完成", res.found ? "#10b981" : "#3b82f6");
    } catch (e) {
        showToast("测试失败: " + e.message, "#ef4444");
    } finally {
        if (btn) {
            btn.disabled = false;
            const lbl = btn.querySelector("span");
            if (lbl) lbl.textContent = "测试启动与定位";
        }
    }
}

export async function saveWindowControlSettings(gameId) {
    const game = (appState.config.games || []).find(g => g.id === gameId);
    if (!game) return;

    const payload = {
        ...game,
        window_control: collectWindowControlFromPanel(gameId),
    };
    try {
        const res = await apiCall("/api/games", "POST", payload);
        if (res.success) {
            const label = game.platform === "emulator" ? "已保存模拟器窗口控制配置" : "已保存 PC 窗口控制配置";
            showToast(label, "#10b981");
            await refreshState();
        } else {
            showToast(res.error || "保存失败", "#ef4444");
        }
    } catch (e) {
        showToast("保存失败: " + e.message, "#ef4444");
    }
}

