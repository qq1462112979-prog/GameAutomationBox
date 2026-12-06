// GameAutomationBox (GAB) - 前端 ES Modules 主入口与受控全局事件桥接
import * as stateMod from "./core/state.js";
import * as apiMod from "./core/api.js";
import * as utilsMod from "./core/utils.js";
import * as selectMod from "./ui/select.js";
import * as flowPickerMod from "./ui/flow_picker.js";
import * as timepickerMod from "./ui/timepicker.js";
import * as dashboardMod from "./views/dashboard.js";
import * as toolsMod from "./views/tools.js";
import * as diagMod from "./views/diagnostics.js";
import * as settingsMod from "./views/settings_modals.js";
import * as webuiMod from "./views/webui.js";
import { installInputAutofillGuard } from "./shared/input_guard.js";
import { initGlobalContextMenu } from "./views/global_context_menu.js";
import { mountAppModalsShell } from "./views/modals_shell.js";

// 优先挂载全局静态模态框与设置页 DOM 模板，确保后续监听器与选择器初始化可定位全部 ID
mountAppModalsShell();
settingsMod.mountSettingsView();
installInputAutofillGuard(document);

// 仅将静态 HTML 与模板事件属性实际引用的处理器绑定至 window，防止隐式全局掩盖缺失 import
const HTML_EVENT_HANDLER_NAMES = new Set([
    "addNewSchedule", "addToolToActiveGame", "addToolToGame", "allowRemoteFirewallNow", "applyGabSelfUpdateFromUI",
    "applyAdapterSelectionFromModal", "applyPresetFromEl", "applySuggestedPcPresetForGame", "cancelShutdownFromPc",
    "captureToolBlackboxProfile", "checkAllToolsUpdate", "checkGabSelfUpdateFromUI", "checkSingleToolUpdate",
    "clearAllAnomalies",
    "clearTerminalLogs", "clearToolBlackboxProfile", "clearToolCardPresetOverride",
    "cloneToolConfig", "closeAllTabsPopovers", "closeConfigFileSlotPreview",
    "closeDesktopWindow", "closeModal", "closeWebuiTab",
    "confirmAddStep", "confirmImportLocalTools", "confirmSaveGameModal", "copyConfigFileSlotContent",
    "copyCurrentHistoryLog", "copyRemoteMobileUrl", "copyToolArgsToAddStepInput",
    "deleteActiveAdapter", "deleteGame", "deleteSchedule", "deleteTool", "discardAdapterDraft", "dismissLocalToolsDiscoveryBanner",
    "executeSingleToolUpdate", "exitGabCompletelyFromUI", "fillStepWithToolArgs",
    "focusRightSection", "getGabSelectVal", "killAllGamesDialog", "launchGameClient",
    "launchToolGuiOnly", "loadAdaptersList", "manuallyTriggerSchedule",
    "minimizeDesktopWindow", "moveConfigTaskItem", "onAdapterYamlInput", "onCardDrawerClick",
    "onFlowPickerIconError", "onGabTimePickerBlur", "onGabTimePickerKeydown", "onGameExeIconError",
    "onEmulatorResInput", "onEmulatorSyncToggle", "onLocalDiscoveryNameInput",
    "onModalGameExecPathInput", "onPcResolutionInput", "onPcWin32EnforceToggle", "onRemoteFieldPreviewChange", "onStepArgsInput", "onStepInputBlur", "onStepPointerDown", "onToolAvatarError",
    "onWatchdogLogEvToggle", "onWatchdogMasterToggle", "onWatchdogMonGameToggle",
    "onWatchdogRetriesChange", "openAdapterCenterModal", "openAdapterSettings",
    "openAddStepModal", "openConfigFileSlotPreview", "openCreateGameModal",
    "openCurrentHistoryLogInEditor", "openEditGameModal", "openGabReleasePageFromUI", "openGabSelfUpdateSection", "openGabTimePickerMenu",
    "openHistoryLogInEditor", "openLocalToolsDiscoveryModal", "openLocalToolsFolder", "openRemotePortalModal",
    "openToolConfigModal", "openToolGithubVersion", "openToolWebUiInGab",
    "openWebuiTab", "pickFileFromBtn", "pickFolderForField", "pickGameExecForModal",
    "previewMobilePortalLocally", "probeEmulatorWindowForGame", "probeGameProcessesForModal", "probePcLaunchForGame", "promptCreateAdapter",
    "refreshCliOptionsForTool", "refreshModalGameIconPreview",
    "refreshProcessStatus", "refreshSelectedRemoteQr", "refreshState",
    "refreshToolSummaryLive", "refreshTrayStatus", "regenerateRemotePinNow",
    "reloadSimpleWebuiFrame", "removeStep", "rescanLocalToolsDirectory", "resolveConfirmDialog",
    "restartGabBackendFromSettings", "restartGabRemoteBinding", "restoreToolConfigBackupSnapshot",
    "runAdapterDirectoryTest", "runSingleTool", "saveActiveAdapterYaml",
    "saveCustomTriggerRules", "saveGlobalSettingsFromUI", "saveQueueChanges", "saveWindowControlSettings",
    "saveRemotePortalConfig", "saveScheduleIdx", "saveToolConfigFromCard",
    "saveToolConfigSequenceModal", "scanEmulatorPackagesForModal",
    "selectAdapter", "selectGameTab", "selectPolicyFromDropdown", "selectScannedPackage",
    "selectSimpleWebuiTab", "selectTacticalPill", "sendStdinCommand",
    "setScheduleMonthPreset", "setScheduleWeekdaysPreset", "setStepParamMode",
    "showScheduleContextMenu", "showToolContextMenu", "startMainQueue", "stopActiveQueue", "stopCurrentActiveTask",
    "stopRunningSchedule", "stopSingleTool", "stopToolWebServiceFromWebui", "submitCreateAdapterDraft",
    "switchAdapterTab", "switchRightFilter", "switchToolConfigInstance",
    "switchToolConfigModalTab", "switchView", "syncCheckboxesFromInput",
    "syncToolConfigFromDisk", "takeoverToolNativeWindow", "takeoverToolWebService", "testEmulatorWindowForGame", "testPcWindowForGame",
    "toggleAllConfigTasks", "toggleAllToolCards", "toggleArgFlag", "toggleCollapsible",
    "toggleConfigTaskItem", "toggleFlowPickerSegment", "toggleGabSelectMenu", "toggleGabTimePickerMenu", "toggleGameWindowSubPanel",
    "toggleGameTabsOverflowMenu", "toggleLocalDiscoveryItem", "toggleLocalDiscoverySelectAll", "toggleLocalDiscoveryShowManaged", "toggleMaximizeDesktopWindow", "togglePolicyDropdown",
    "toggleProbedGameProcess", "toggleRightSidebar", "toggleRightSidebarWidth",
    "toggleScheduleMonthDay", "toggleScheduleMonthLastDay", "toggleScheduleWeekday",
    "toggleSidebarCollapse", "toggleStepEnabled", "toggleToolsViewMode",
    "toggleWebuiTabsMenu", "updateScheduleField", "updateScheduleIntervalValue",
    "updateScheduleOnceDate",
    "updateStepField", "viewHistoryLog",
]);

const modulesToExpose = [
    stateMod,
    apiMod,
    utilsMod,
    selectMod,
    flowPickerMod,
    timepickerMod,
    dashboardMod,
    toolsMod,
    diagMod,
    settingsMod,
    webuiMod,
];

for (const mod of modulesToExpose) {
    for (const [key, val] of Object.entries(mod)) {
        if (typeof val === "function" && HTML_EVENT_HANDLER_NAMES.has(key)) {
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
    onRefreshProcessStatus: toolsMod.refreshProcessStatus,
});

// 初始化全局监听器与启动流程
utilsMod.initConfirmModalKeybindings();
selectMod.initGabSelectGlobalListeners();
flowPickerMod.initFlowPickerGlobalListeners();
timepickerMod.initGabTimePickerGlobalListeners();
initGlobalContextMenu();

window.addEventListener("DOMContentLoaded", () => {
    mountAppModalsShell();
    installInputAutofillGuard(document);
    document.body.classList.toggle("is-tauri-shell", Boolean(window.__TAURI__ || window.__TAURI_INTERNALS__));
    utilsMod.initTabsPopoverGlobalListener();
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
    settingsMod.syncGabSelfUpdateStatus();
    toolsMod.refreshLocalToolsDiscoverySummary({ silent: true });
});
