// 游戏环境层级：PC 桌面客户端启动参数、分辨率预设与 Win32 句柄校准子面板
import { appState } from "../core/state.js";
import { apiCall } from "../core/api.js";
import { escapeHtml, showToast } from "../core/utils.js";
import { ICONS } from "../ui/icons.js";
import { getGabSelectVal, renderGabSelectHtml, setGabSelectVal } from "../ui/select.js";
import {
    buildWindowControlStatusMeta,
    collectWindowControlFromPanel,
    ensureWindowMonitorsLoaded,
    renderMonitorSelectHtml,
    renderPostStatePillsHtml,
    renderScopeSelectHtml,
    renderWin32BoxShellHtml,
    renderWindowPanelShellHtml,
    showWindowTestBarResult,
    withWindowActionLock,
} from "./game_window_shared.js";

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

const pcProbeBoundBoxes = new WeakSet();

function bindPcProbeDelegation(probeBox) {
    if (!probeBox || pcProbeBoundBoxes.has(probeBox)) return;
    pcProbeBoundBoxes.add(probeBox);
    probeBox.addEventListener("click", (e) => {
        const btn = e.target && typeof e.target.closest === "function"
            ? e.target.closest("button[data-pc-preset-action]")
            : null;
        if (!btn || !probeBox.contains(btn)) return;
        const mode = btn.dataset.mode || "";
        const width = Number(btn.dataset.width || "0") || 0;
        const height = Number(btn.dataset.height || "0") || 0;
        applySuggestedPcPresetForGame(
            btn.dataset.gameId || "",
            mode,
            width,
            height,
            btn.dataset.extraArgs || ""
        );
    });
}

function resolveResPresetValue(w, h) {
    const nw = Number(w || 0) || 0;
    const nh = Number(h || 0) || 0;
    if (nw <= 0 && nh <= 0) return "0x0";
    const key = `${nw}x${nh}`;
    return RES_PRESET_OPTIONS.some(o => o.value === key) ? key : "custom";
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

export function renderPcWindowPanelHtml(game, isCollapsedFlag, cfg) {
    const gid = escapeHtml(game.id);
    const curResPreset = resolveResPresetValue(cfg.target_width, cfg.target_height);
    const statusMeta = buildWindowControlStatusMeta(game, cfg);

    const toolbarButtonsHtml = `
        <button type="button" id="btnProbePcWin_${gid}" class="btn btn-sm" onclick="probePcLaunchForGame('${gid}')" title="扫描引擎目录指纹与可复用的安全窗口参数">
            <span>自查参数</span>
        </button>
        <button type="button" id="btnTestPcWin_${gid}" class="btn btn-sm" onclick="testPcWindowForGame('${gid}')" title="按当前参数测试拉起游戏并校验客户区尺寸">
            <span>测试窗口</span>
        </button>`;

    const envFieldsHtml = `
        <div class="env-form-grid cols-3">
            <div class="trigger-rule-item">
                <label>生效范围:</label>
                ${renderScopeSelectHtml(gid, cfg.apply_scope)}
            </div>
            <div class="trigger-rule-item">
                <label>目标窗口模式:</label>
                ${renderGabSelectHtml(`winctrl_mode_${gid}`, WINDOW_MODE_OPTIONS, cfg.window_mode, "", "u-w-full compact")}
            </div>
            <div class="trigger-rule-item">
                <label>目标显示器:</label>
                ${renderMonitorSelectHtml(gid, cfg.target_monitor)}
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
        </div>`;

    const cliBoxHtml = `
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
        </div>`;

    const win32BoxHtml = renderWin32BoxShellHtml({
        gid,
        title: "Win32 句柄兜底校准 (Post-Launch)",
        switchTitle: "开启后，游戏窗口上线时将通过 Win32 API 校准无边框样式、客户区尺寸与屏幕坐标",
        enabled: cfg.win32_enforce,
        bodyHtml: `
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
            <div class="text-sub-xs">开启后才会应用尺寸强改、跨屏定位（非 Unity）及 X/Y 坐标；关闭时仅注入 CLI 参数</div>`,
    });

    return renderWindowPanelShellHtml({
        gid,
        isCollapsedFlag,
        headerTitle: "PC 游戏引擎分辨率启动参数与宿主桌面窗口定位",
        headerTagHtml: `<span id="winCtrlEngineTag_${gid}" class="tag">${escapeHtml(getEngineBadgeLabel(cfg.engine_hint))}</span>`,
        statusMeta,
        toolbarTitle: "全局调度与窗口自查",
        toolbarButtonsHtml,
        envFieldsHtml,
        rulesGridHtml: `${cliBoxHtml}${win32BoxHtml}`,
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
        applyPcResolutionPresetForGame(gameId, parseInt(parts[0], 10) || 0, parseInt(parts[1], 10) || 0);
    }
}

export function onPcResolutionInput(gameId) {
    const w = parseInt(document.getElementById(`winctrl_w_${gameId}`)?.value || "0", 10) || 0;
    const h = parseInt(document.getElementById(`winctrl_h_${gameId}`)?.value || "0", 10) || 0;
    setGabSelectVal(`winctrl_res_preset_${gameId}`, resolveResPresetValue(w, h), true);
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
    if (!execPath && !procs) {
        showToast("请先在「编辑游戏」中配置游戏可执行文件路径", "#f59e0b");
        return;
    }

    ensureWindowMonitorsLoaded(gameId, true);

    await withWindowActionLock({
        btnId: `btnProbePcWin_${gameId}`,
        loadingLabel: "自查中...",
        idleLabel: "自查参数",
        errorPrefix: "自查异常",
        fn: async () => {
            const qs = new URLSearchParams({ exec_path: execPath, process_names: procs });
            const res = await apiCall(`/api/games/probe-pc-launch?${qs.toString()}`, "GET");
            if (!res.success) {
                showToast(res.error || "自查参数失败", "#ef4444");
                return;
            }
            const fp = res.fingerprint || {};
            const liveList = res.live_processes || [];
            const engineTag = document.getElementById(`winCtrlEngineTag_${gameId}`);
            if (engineTag) engineTag.textContent = fp.engine_label || "未识别";

            const probeBox = document.getElementById(`winCtrlProbeBox_${gameId}`);
            if (!probeBox) return;
            bindPcProbeDelegation(probeBox);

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
                        <button type="button" class="btn btn-sm" data-pc-preset-action="apply" data-game-id="${escapeHtml(gameId)}" data-mode="" data-width="0" data-height="0" data-extra-args="${escapeHtml(encodeURIComponent(safeStr))}">填入安全窗口参数</button>
                    </div>
                `);
            } else if (liveList.length > 0) {
                parts.push(`<div class="text-muted-sm">已探测到运行中游戏进程，未发现需要提取的额外窗口参数。</div>`);
            }

            if (fp.engine === "unity" || fp.engine === "unreal") {
                parts.push(`
                    <div class="pc-win-probe-actions">
                        <button type="button" class="btn btn-sm" data-pc-preset-action="apply" data-game-id="${escapeHtml(gameId)}" data-mode="borderless" data-width="1280" data-height="720">套用 1280×720 无边框</button>
                        <button type="button" class="btn btn-sm" data-pc-preset-action="apply" data-game-id="${escapeHtml(gameId)}" data-mode="borderless" data-width="1920" data-height="1080">套用 1920×1080 无边框</button>
                    </div>
                `);
            }

            probeBox.innerHTML = parts.join("");
            probeBox.classList.remove("u-hidden");
        },
    });
}

export async function testPcWindowForGame(gameId) {
    const game = (appState.config.games || []).find(g => g.id === gameId);
    if (!game) return;
    if (!(game.game_exec_path || "").trim()) {
        showToast("请先在「编辑游戏」中配置游戏可执行文件路径", "#f59e0b");
        return;
    }

    await withWindowActionLock({
        btnId: `btnTestPcWin_${gameId}`,
        loadingLabel: "测试中...",
        idleLabel: "测试窗口",
        errorPrefix: "测试失败",
        fn: async () => {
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
            showWindowTestBarResult(gameId, res, "窗口测试完成");
        },
    });
}
