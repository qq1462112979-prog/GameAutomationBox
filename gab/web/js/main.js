// GameAutomationBox (GAB) - 前端 ES Modules 主入口与全局事件桥接
import * as stateMod from "./core/state.js";
import * as apiMod from "./core/api.js";
import * as utilsMod from "./core/utils.js";
import * as selectMod from "./ui/select.js";
import * as timepickerMod from "./ui/timepicker.js";
import * as tabsTrayMod from "./ui/tabs_tray.js";
import * as dashboardMod from "./views/dashboard.js";
import * as toolsMod from "./views/tools.js";
import * as diagMod from "./views/diagnostics.js";
import * as settingsMod from "./views/settings_modals.js";
import * as webuiMod from "./views/webui.js";

// 桥接模块间全局交互函数至 window，兼容静态 HTML 及动态模板字符串中的事件绑定
const modulesToExpose = [
    stateMod,
    apiMod,
    utilsMod,
    selectMod,
    timepickerMod,
    tabsTrayMod,
    dashboardMod,
    toolsMod,
    diagMod,
    settingsMod,
    webuiMod
];

for (const mod of modulesToExpose) {
    for (const [key, val] of Object.entries(mod)) {
        if (typeof val === "function") {
            window[key] = val;
        }
    }
}

// 注入 API/WebSocket 状态更新回调，避免循环依赖
apiMod.registerApiHandlers({
    onApplyGlobalSettings: settingsMod.applyGlobalSettingsToDOM,
    onRenderAll: dashboardMod.renderAll,
    onRenderLiveCockpit: dashboardMod.renderLiveCockpit,
    onRenderPipeline: dashboardMod.renderPipeline,
    onRenderSchedules: dashboardMod.renderSchedules,
    onRenderHistoryTable: dashboardMod.renderHistoryTable,
    onRenderHeaderAndBadges: dashboardMod.renderHeaderAndBadges,
    onRenderToolsGrid: toolsMod.renderToolsGrid,
    onSyncToolRunningStates: toolsMod.syncToolCardsRunningState,
    onSyncScheduleRunningStates: dashboardMod.syncScheduleRunningStates,
    onRenderAnomaliesOnly: diagMod.renderAnomaliesOnly,
    onRenderTerminalLogs: diagMod.renderTerminalLogs,
    onAppendLogLine: diagMod.appendSingleLogLine,
    onRefreshProcessStatus: toolsMod.refreshProcessStatus
});

// 初始化全局监听器与启动流程
utilsMod.initConfirmModalKeybindings();
selectMod.initGabSelectGlobalListeners();
timepickerMod.initGabTimePickerGlobalListeners();

window.addEventListener("DOMContentLoaded", () => {
    tabsTrayMod.initTabsTrayListeners();
    toolsMod.initToolsGlobalListeners();
    if (localStorage.getItem("gab_sidebar_collapsed") === "1") {
        const sb = document.getElementById("leftAppSidebar");
        if (sb) sb.classList.add("is-collapsed");
    }
    stateMod.restoreStaticCollapsibleStates();
    toolsMod.initStaticGabSelects();
    diagMod.initRightSidebarState();
    toolsMod.initToolsViewMode();
    webuiMod.initWebuiViewportSync();
    apiMod.connectWebSocket();
    toolsMod.startProcessMonitorAutoPolling();
});

