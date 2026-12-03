// 游戏环境层级：窗口控制子面板统一门面（聚合共享工具、PC 面板与模拟器面板）
import { appState, uiState, isCollapsed, toggleCollapsible } from "../core/state.js";
import { apiCall, refreshState } from "../core/api.js";
import { showToast } from "../core/utils.js";
import {
    applyToggleSwitchGroup,
    collectWindowControlFromPanel,
    ensureWindowMonitorsLoaded,
    getNormalizedWinCfg,
} from "./game_window_shared.js";
import { renderPcWindowPanelHtml } from "./game_window_pc.js";
import { renderEmulatorWindowPanelHtml } from "./game_window_emulator.js";

export { buildWindowControlStatusMeta, ensureWindowMonitorsLoaded } from "./game_window_shared.js";
export {
    applyPcResolutionPresetForGame,
    applySuggestedPcPresetForGame,
    onPcResolutionInput,
    onPcResolutionPresetSelect,
    probePcLaunchForGame,
    testPcWindowForGame,
} from "./game_window_pc.js";
export {
    onEmulatorResInput,
    onEmulatorResPresetSelect,
    onEmulatorSyncToggle,
    probeEmulatorWindowForGame,
    testEmulatorWindowForGame,
} from "./game_window_emulator.js";

export function renderWindowControlPanelHtml(game) {
    if (!game) return "";
    const cfg = getNormalizedWinCfg(game);
    const winCollapsed = isCollapsed(`sub_game_window_${game.id}`, true);
    if (game.platform === "emulator") {
        return renderEmulatorWindowPanelHtml(game, winCollapsed, cfg);
    }
    if (game.platform === "pc") {
        return renderPcWindowPanelHtml(game, winCollapsed, cfg);
    }
    return "";
}

export function toggleGameWindowSubPanel(gameId) {
    toggleCollapsible(`sub_game_window_${gameId}`, () => {
        ensureWindowMonitorsLoaded(gameId, !uiState.monitorsLoaded);
    });
}

export function onPcWin32EnforceToggle(gameId) {
    const enabled = Boolean(document.getElementById(`winctrl_enforce_${gameId}`)?.checked);
    applyToggleSwitchGroup({
        enabled,
        boxId: `winctrl_win32_box_${gameId}`,
        subId: `winctrl_win32_sub_${gameId}`,
        stateId: `winctrl_enforce_state_${gameId}`,
        disabledIds: [`winctrl_x_${gameId}`, `winctrl_y_${gameId}`, `winctrl_w_${gameId}`, `winctrl_h_${gameId}`],
        containCheckSub: true,
    });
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
