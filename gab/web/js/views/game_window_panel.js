// 游戏环境层级：PC 启动参数与桌面窗口控制面板（与起停规则同级）
import { appState, uiState } from "../core/state.js";
import { apiCall, refreshState } from "../core/api.js";
import { escapeHtml, showToast } from "../core/utils.js";
import { ICONS } from "../ui/icons.js";
import { animateDrawerToggle } from "../ui/motion.js";
import { getGabSelectVal, mountGabSelect, renderGabSelectHtml, setGabSelectVal } from "../ui/select.js";
import { selectTacticalPill } from "./diagnostics.js";

const SCOPE_OPTIONS = [
    { value: "automation_only", label: "仅任务自动" },
    { value: "always", label: "始终生效" },
    { value: "off", label: "关闭" },
];

const POST_STATE_OPTIONS = [
    { value: "normal", label: "保持正常", title: "游戏启动后保持正常窗口显示" },
    { value: "no_activate", label: "不抢焦点", title: "GAB 调整窗口尺寸与位置时不额外抢占当前焦点" },
    { value: "minimize", label: "最小化游戏", title: "警告：多数 PC 游戏最小化后会停止渲染导致截图/OCR 脚本黑屏失败，仅支持后台句柄截图的游戏适用" },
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

function resolveResPresetValue(w, h) {
    const nw = Number(w || 0) || 0;
    const nh = Number(h || 0) || 0;
    if (nw <= 0 && nh <= 0) return "0x0";
    const key = `${nw}x${nh}`;
    return RES_PRESET_OPTIONS.some(o => o.value === key) ? key : "custom";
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

export function renderWindowControlPanelHtml(game, isOpen = false) {
    if (!game || game.platform !== "pc") return "";
    const cfg = getNormalizedWinCfg(game);
    const gid = escapeHtml(game.id);
    const curResPreset = resolveResPresetValue(cfg.target_width, cfg.target_height);

    return `
    <div id="windowControlPanel_${gid}" class="trigger-rules-panel ${isOpen ? "" : "u-hidden"}">
        <div class="cockpit-head-bar">
            <div class="tool-header-title">
                ${ICONS.window}
                <span>PC 启动参数与窗口控制</span>
                <span id="winCtrlEngineTag_${gid}" class="tag">${escapeHtml(getEngineBadgeLabel(cfg.engine_hint))}</span>
            </div>
            <div class="flex-row gap-2">
                <button type="button" id="btnProbePcWin_${gid}" class="btn btn-sm" onclick="probePcLaunchForGame('${gid}')" title="扫描引擎目录指纹与可复用的安全窗口参数">
                    <span>自查参数</span>
                </button>
                <button type="button" id="btnTestPcWin_${gid}" class="btn btn-sm" onclick="testPcWindowForGame('${gid}')" title="按当前参数测试拉起游戏并校验客户区尺寸">
                    <span>测试窗口</span>
                </button>
            </div>
        </div>

        <div class="env-section-card">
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

            <div class="env-form-grid cols-2-wide">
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
                    <div class="tactical-pill-group cols-3" id="winctrl_post_${gid}" data-val="${escapeHtml(cfg.post_launch_state)}">
                        ${POST_STATE_OPTIONS.map(opt => `
                        <button type="button" class="tactical-pill ${cfg.post_launch_state === opt.value ? "active" : ""}" data-val="${opt.value}" title="${escapeHtml(opt.title)}" onclick="selectTacticalPill('winctrl_post_${gid}', '${opt.value}')">${opt.label}</button>
                        `).join("")}
                    </div>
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
            <button type="button" class="btn btn-sm" onclick="toggleWindowControlPanel('${gid}')">收起</button>
            <button type="button" class="btn btn-sm btn-primary" onclick="saveWindowControlSettings('${gid}')">
                ${ICONS.save}
                <span>保存窗口配置</span>
            </button>
        </div>
    </div>`;
}

export function toggleWindowControlPanel(gameId) {
    const nextOpen = !uiState.windowPanelOpenMap[gameId];
    uiState.windowPanelOpenMap[gameId] = nextOpen;

    // 与「起停规则」同级互斥收起，保持工作区头部整洁
    if (nextOpen && uiState.triggerPanelOpenMap[gameId]) {
        uiState.triggerPanelOpenMap[gameId] = false;
        const trigPanel = document.getElementById(`triggerRulesPanel_${gameId}`);
        const trigBtn = document.getElementById(`triggerRulesBtn_${gameId}`);
        if (trigPanel) animateDrawerToggle(trigPanel, true);
        if (trigBtn) {
            trigBtn.classList.remove("btn-primary");
            const lbl = trigBtn.querySelector("span");
            if (lbl) lbl.textContent = "起停规则";
        }
    }

    const panelEl = document.getElementById(`windowControlPanel_${gameId}`);
    const btnEl = document.getElementById(`windowControlBtn_${gameId}`);
    if (!panelEl) {
        return;
    }
    animateDrawerToggle(panelEl, !nextOpen);
    if (btnEl) {
        btnEl.classList.toggle("btn-primary", nextOpen);
        const labelEl = btnEl.querySelector("span");
        if (labelEl) labelEl.textContent = nextOpen ? "收起窗口" : "窗口控制";
    }
    if (nextOpen) {
        ensureWindowMonitorsLoaded(gameId, !uiState.monitorsLoaded);
    }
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

export function onPcWin32EnforceToggle(gameId) {
    const enabled = Boolean(document.getElementById(`winctrl_enforce_${gameId}`)?.checked);
    const boxEl = document.getElementById(`winctrl_win32_box_${gameId}`);
    const subEl = document.getElementById(`winctrl_win32_sub_${gameId}`);
    const stateEl = document.getElementById(`winctrl_enforce_state_${gameId}`);
    const xEl = document.getElementById(`winctrl_x_${gameId}`);
    const yEl = document.getElementById(`winctrl_y_${gameId}`);

    if (boxEl) boxEl.classList.toggle("is-win32-active", enabled);
    if (subEl) subEl.classList.toggle("is-disabled", !enabled);
    if (stateEl) {
        stateEl.textContent = enabled ? "已启用" : "未启用";
        stateEl.classList.toggle("tag-active", enabled);
    }
    if (xEl) xEl.disabled = !enabled;
    if (yEl) yEl.disabled = !enabled;
}

function collectWindowControlFromPanel(gameId) {
    const parseOptCoord = (id) => {
        const raw = (document.getElementById(id)?.value || "").trim();
        if (!raw) return null;
        const num = parseInt(raw, 10);
        return Number.isFinite(num) ? num : null;
    };
    return {
        apply_scope: getGabSelectVal(`winctrl_scope_${gameId}`) || "automation_only",
        engine_hint: getGabSelectVal(`winctrl_engine_${gameId}`) || "auto",
        launch_args_mode: getGabSelectVal(`winctrl_argsmode_${gameId}`) || "preset",
        window_mode: getGabSelectVal(`winctrl_mode_${gameId}`) || "keep",
        target_width: Math.max(0, parseInt(document.getElementById(`winctrl_w_${gameId}`)?.value || "0", 10) || 0),
        target_height: Math.max(0, parseInt(document.getElementById(`winctrl_h_${gameId}`)?.value || "0", 10) || 0),
        target_monitor: Math.max(0, parseInt(getGabSelectVal(`winctrl_monitor_${gameId}`) || "0", 10) || 0),
        custom_launch_args: (document.getElementById(`winctrl_args_${gameId}`)?.value || "").trim(),
        win32_enforce: Boolean(document.getElementById(`winctrl_enforce_${gameId}`)?.checked),
        post_launch_state: document.getElementById(`winctrl_post_${gameId}`)?.getAttribute("data-val") || "normal",
        pos_x: parseOptCoord(`winctrl_x_${gameId}`),
        pos_y: parseOptCoord(`winctrl_y_${gameId}`),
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
            showToast("已保存 PC 窗口控制配置", "#10b981");
            await refreshState();
        } else {
            showToast(res.error || "保存失败", "#ef4444");
        }
    } catch (e) {
        showToast("保存失败: " + e.message, "#ef4444");
    }
}

