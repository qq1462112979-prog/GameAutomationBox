// 游戏环境层级：模拟器内部分辨率/DPI 预同步与宿主 Win32 窗口校准子面板
import { appState } from "../core/state.js";
import { apiCall } from "../core/api.js";
import { escapeHtml, showToast } from "../core/utils.js";
import { ICONS } from "../ui/icons.js";
import { renderGabSelectHtml, setGabSelectVal } from "../ui/select.js";
import {
    applyToggleSwitchGroup,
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

export function renderEmulatorWindowPanelHtml(game, isCollapsedFlag, cfg) {
    const gid = escapeHtml(game.id);
    const curEmuPreset = resolveEmuResPresetValue(cfg.emu_android_width, cfg.emu_android_height, cfg.emu_android_dpi);
    const emuIdx = Number(game.emulator_index || 0) || 0;
    const statusMeta = buildWindowControlStatusMeta(game, cfg);

    const toolbarButtonsHtml = `
        <button type="button" id="btnProbeEmuWin_${gid}" class="btn btn-sm" onclick="probeEmulatorWindowForGame('${gid}')" title="探测控制台 CLI 能力、当前安卓内部分辨率与宿主桌面坐标">
            <span>探测当前尺寸</span>
        </button>
        <button type="button" id="btnTestEmuWin_${gid}" class="btn btn-sm" onclick="testEmulatorWindowForGame('${gid}')" title="按当前参数测试启动模拟器并校准宿主窗口定位">
            <span>测试启动与定位</span>
        </button>`;

    const envFieldsHtml = `
        <div class="env-form-grid cols-2">
            <div class="trigger-rule-item">
                <label>生效范围:</label>
                ${renderScopeSelectHtml(gid, cfg.apply_scope)}
            </div>
            <div class="trigger-rule-item">
                <label>目标显示器:</label>
                ${renderMonitorSelectHtml(gid, cfg.target_monitor)}
            </div>
        </div>
        <div class="trigger-rule-item">
            <label>模拟器启动后窗口状态:</label>
            ${renderPostStatePillsHtml(gid, cfg.post_launch_state, true)}
        </div>`;

    const emuCliBoxHtml = `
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
        </div>`;

    const win32BoxHtml = renderWin32BoxShellHtml({
        gid,
        title: "Win32 宿主窗口定位与缩放 (Post-Launch)",
        switchTitle: "开启后，模拟器就绪时将通过 Win32 API 移至指定显示器、坐标或缩放宿主窗口",
        enabled: cfg.win32_enforce,
        bodyHtml: `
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
            <div class="text-sub-xs">支持跨显示器多开平铺定位；宽高留空仅移动位置，不缩放画面</div>`,
    });

    return renderWindowPanelShellHtml({
        gid,
        isCollapsedFlag,
        headerTitle: "模拟器分辨率/DPI 同步与宿主桌面窗口定位",
        headerTagHtml: `<span id="winCtrlEmuDriverTag_${gid}" class="tag">实例 #${emuIdx}</span>`,
        statusMeta,
        toolbarTitle: "全局调度与窗口检测",
        toolbarButtonsHtml,
        envFieldsHtml,
        rulesGridHtml: `${emuCliBoxHtml}${win32BoxHtml}`,
    });
}

export function onEmulatorSyncToggle(gameId) {
    const enabled = Boolean(document.getElementById(`winctrl_emusync_${gameId}`)?.checked);
    applyToggleSwitchGroup({
        enabled,
        boxId: `winctrl_emusync_box_${gameId}`,
        subId: `winctrl_emusync_sub_${gameId}`,
        stateId: `winctrl_emusync_state_${gameId}`,
        disabledIds: [`winctrl_emuw_${gameId}`, `winctrl_emuh_${gameId}`, `winctrl_emudpi_${gameId}`],
    });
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

export async function probeEmulatorWindowForGame(gameId) {
    const game = (appState.config.games || []).find(g => g.id === gameId);
    if (!game) return;
    const emuDir = (game.emulator_dir || "").trim();
    const emuIdx = Number(game.emulator_index || 0) || 0;
    const procs = (game.game_process_names || []).join(",");
    if (!emuDir) {
        showToast("请先在「编辑游戏」中配置模拟器安装目录", "#f59e0b");
        return;
    }

    ensureWindowMonitorsLoaded(gameId, true);

    await withWindowActionLock({
        btnId: `btnProbeEmuWin_${gameId}`,
        loadingLabel: "探测中...",
        idleLabel: "探测当前尺寸",
        errorPrefix: "探测异常",
        fn: async () => {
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
            const drvTag = document.getElementById(`winCtrlEmuDriverTag_${gameId}`);
            if (drvTag) {
                drvTag.textContent = `${caps.driver_label || "模拟器"} #${emuIdx}`;
            }
            const probeBox = document.getElementById(`winCtrlProbeBox_${gameId}`);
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
        },
    });
}

export async function testEmulatorWindowForGame(gameId) {
    const game = (appState.config.games || []).find(g => g.id === gameId);
    if (!game) return;
    if (!(game.emulator_dir || "").trim()) {
        showToast("请先在「编辑游戏」中配置模拟器安装目录", "#f59e0b");
        return;
    }

    await withWindowActionLock({
        btnId: `btnTestEmuWin_${gameId}`,
        loadingLabel: "启动测试中...",
        idleLabel: "测试启动与定位",
        errorPrefix: "测试失败",
        fn: async () => {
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
            showWindowTestBarResult(gameId, res, "模拟器窗口测试完成");
        },
    });
}
