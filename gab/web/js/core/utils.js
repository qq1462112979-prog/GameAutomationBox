// GameAutomationBox (GAB) - 通用工具函数、Toast 通知与弹窗管理器
import {
    appState,
    uiState,
    cliInspectionCache,
    getCliInspectionFromStorage,
    saveCliInspectionToStorage,
    clearCliInspectionCacheForAdapter,
} from "./state.js";
import { apiCall } from "./api.js";
import { ICONS } from "../ui/icons.js";
import {
    buildGameIconUrl,
    buildToolIconUrl,
    buildToolIconVersion,
    escapeHtml,
    escapeRegex,
    fmtSecClock,
} from "../shared/formatters.js";

export {
    escapeHtml,
    escapeRegex,
    fmtSecClock,
    cliInspectionCache,
    getCliInspectionFromStorage,
    saveCliInspectionToStorage,
    clearCliInspectionCacheForAdapter,
};

export function getAdapterSummary(adapterId) {
    const aid = adapterId || "generic";
    return (appState.adapters || []).find(a => a.adapter_id === aid) || null;
}

export function getAdapterDisplayName(adapterId) {
    const aid = adapterId || "generic";
    const found = getAdapterSummary(aid);
    if (found) return found.name;
    return aid === "generic" ? "通用标准脚本适配器" : aid;
}

export function resolveToolExecutionMode(tool) {
    if (!tool) return "cli";
    const override = String(tool.execution_mode_override || "").trim().toLowerCase();
    if (override === "cli" || override === "config_driven" || override === "gui_observe") {
        return override;
    }
    const effective = String(tool.effective_execution_mode || "").trim().toLowerCase();
    if (effective === "cli" || effective === "config_driven" || effective === "gui_observe") {
        return effective;
    }
    const ad = getAdapterSummary(tool.adapter_id || "generic");
    const declared = String(ad?.execution_mode || "cli").trim().toLowerCase();
    if (declared === "cli" || declared === "config_driven" || declared === "gui_observe") {
        return declared;
    }
    if ((tool.cli_args || "").trim() || ad?.has_cli_flags) {
        return "cli";
    }
    if (!(tool.cli_exec_path || "").trim() && (tool.gui_exec_path || "").trim()) {
        return "gui_observe";
    }
    return "cli";
}

export function buildCliCacheKey(tool) {
    if (!tool) return "";
    return `${tool.id || ""}_${tool.cli_exec_path || ""}_${tool.adapter_id || ""}_${tool.root_dir || ""}_${tool.execution_mode_override || ""}`;
}

export function getExecutionModeMeta(mode) {
    const norm = String(mode || "cli").trim().toLowerCase();
    if (norm === "gui_observe") {
        return {
            mode: "gui_observe",
            shortLabel: "GUI 观测",
            label: "纯 GUI 观测模式 (gui_observe)",
            tagClass: "tag-gui",
            emptyArgsLabel: "(纯 GUI 启动 · 无参)"
        };
    }
    if (norm === "config_driven") {
        return {
            mode: "config_driven",
            shortLabel: "配置驱动",
            label: "配置文件驱动模式 (config_driven)",
            tagClass: "tag-active",
            emptyArgsLabel: "(配置驱动 · 无参)"
        };
    }
    if (norm === "auto") {
        return {
            mode: "auto",
            shortLabel: "自动识别",
            label: "自动识别 (auto)",
            tagClass: "",
            emptyArgsLabel: "(未配置参数)"
        };
    }
    return {
        mode: "cli",
        shortLabel: "CLI",
        label: "命令行驱动模式 (cli)",
        tagClass: "tag-primary",
        emptyArgsLabel: "(未配置参数)"
    };
}

export function resolveToolTakeoverMode(tool) {
    if (!tool) return "none";
    const ad = getAdapterSummary(tool.adapter_id || "generic");
    const declared = String(ad?.takeover_mode || "auto").trim().toLowerCase();
    if (declared === "webui" || declared === "native_window" || declared === "none") {
        return declared;
    }
    if ((tool.web_ui_url || "").trim() || ad?.web_enabled) {
        return "webui";
    }
    if ((tool.gui_exec_path || "").trim() || (tool.cli_exec_path || "").trim()) {
        return "native_window";
    }
    return "none";
}

export function getGameIconUrl(game, size = 64) {
    const execPath = (game?.game_exec_path || "").trim();
    const androidPkg = (game?.android_package || "").trim();
    const emuDir = (game?.emulator_dir || "").trim();
    if (!execPath && !androidPkg) return "";
    return buildGameIconUrl(execPath, androidPkg, emuDir, size, String(uiState.gameIconRevision || 0));
}

export function getToolAvatarHtml(tool) {
    if (!tool) {
        return `<span class="game-avatar tool-avatar-fallback">${ICONS.window}</span>`;
    }
    const rev = (uiState.toolIconRevisions?.[tool.id] || 0) + (uiState.globalToolIconRevision || 0);
    const iconVersion = buildToolIconVersion(tool, appState.config?.games || [], rev);
    const iconUrl = buildToolIconUrl(tool.id, 48, iconVersion);
    return `<img class="game-avatar" src="${iconUrl}" alt="" onerror="onToolAvatarError(this)">`;
}

export function onToolAvatarError(imgEl) {
    if (!imgEl || !imgEl.parentNode) return;
    const span = document.createElement("span");
    span.className = "game-avatar tool-avatar-fallback";
    span.innerHTML = ICONS.window;
    imgEl.replaceWith(span);
}

export function showToast(msg, color = "#3b82f6") {
    const container = document.getElementById("toastContainer");
    if (!container) return;
    const el = document.createElement("div");
    el.className = "toast";
    el.style.borderLeftColor = color;
    el.textContent = msg;
    container.appendChild(el);
    setTimeout(() => el.remove(), 3200);
}

let confirmDialogResolver = null;
let confirmDialogReturnAction = false;

export function showConfirmDialog({
    title = "请确认操作",
    message = "确定要执行此操作吗？",
    confirmText = "确认",
    cancelText = "取消",
    altText = "",
    altStyle = "primary",
    isDanger = true
} = {}) {
    return new Promise((resolve) => {
        confirmDialogResolver = resolve;
        confirmDialogReturnAction = Boolean(altText);
        const modal = document.getElementById("confirmModal");
        const titleEl = document.getElementById("confirmModalTitle");
        const msgEl = document.getElementById("confirmModalMessage");
        const okBtn = document.getElementById("confirmModalOkBtn");
        const altBtn = document.getElementById("confirmModalAltBtn");
        const cancelBtn = document.getElementById("confirmModalCancelBtn");
        const iconEl = document.getElementById("confirmModalIcon");

        if (titleEl) titleEl.textContent = title;
        if (msgEl) msgEl.textContent = message;
        if (okBtn) {
            okBtn.textContent = confirmText;
            okBtn.className = isDanger ? "btn btn-danger" : "btn btn-primary";
        }
        if (altBtn) {
            if (altText) {
                altBtn.textContent = altText;
                altBtn.className = altStyle === "primary" ? "btn btn-primary" : "btn";
                altBtn.style.display = "";
            } else {
                altBtn.style.display = "none";
            }
        }
        if (cancelBtn) cancelBtn.textContent = cancelText;
        if (iconEl) {
            iconEl.className = isDanger ? "confirm-modal-icon" : "confirm-modal-icon info";
        }

        if (modal) {
            modal.classList.add("open");
            setTimeout(() => (isDanger ? cancelBtn : okBtn)?.focus(), 50);
        }
    });
}

export function resolveConfirmDialog(result) {
    const modal = document.getElementById("confirmModal");
    if (modal) modal.classList.remove("open");
    if (confirmDialogResolver) {
        const fn = confirmDialogResolver;
        const useAction = confirmDialogReturnAction;
        confirmDialogResolver = null;
        confirmDialogReturnAction = false;
        if (result === "alt") {
            fn("alt");
        } else if (useAction) {
            fn(result ? "confirm" : false);
        } else {
            fn(Boolean(result));
        }
    }
}

export function openModal(id) {
    const el = document.getElementById(id);
    if (el) el.classList.add("open");
}

export function closeModal(id) {
    const el = document.getElementById(id);
    if (el) el.classList.remove("open");
}

export async function pickFolderForField(fieldId, fallbackInitDir = "") {
    const curVal = document.getElementById(fieldId)?.value;
    const initDir = curVal || fallbackInitDir || "";
    const pick = await apiCall("/api/dialog/pick", "POST", { mode: "folder", initial_dir: initDir });
    if (pick.success && pick.path) {
        const el = document.getElementById(fieldId);
        if (el) el.value = pick.path;
    }
}

export async function pickFileForField(fieldId, fallbackInitDir = "") {
    const curVal = document.getElementById(fieldId)?.value;
    const initDir = curVal ? curVal.substring(0, curVal.lastIndexOf("\\")) : fallbackInitDir;
    const pick = await apiCall("/api/dialog/pick", "POST", { mode: "file", initial_dir: initDir || "" });
    if (pick.success && pick.path) {
        const el = document.getElementById(fieldId);
        if (el) el.value = pick.path;
    }
}

export async function pickFileFromBtn(btn) {
    if (!btn) return;
    return pickFileForField(btn.dataset.field || "", btn.dataset.initDir || "");
}

export function initConfirmModalKeybindings() {
    window.addEventListener("keydown", (e) => {
        const confirmModal = document.getElementById("confirmModal");
        if (confirmModal && confirmModal.classList.contains("open")) {
            if (e.key === "Escape") {
                e.preventDefault();
                resolveConfirmDialog(false);
            } else if (
                e.key === "Enter" &&
                document.activeElement !== document.getElementById("confirmModalCancelBtn") &&
                document.activeElement !== document.getElementById("confirmModalAltBtn")
            ) {
                e.preventDefault();
                resolveConfirmDialog(true);
            }
        }
    });
}

export function playTabFadeEnter(targets) {
    const list = (Array.isArray(targets) ? targets : [targets]).filter(Boolean);
    list.forEach(el => {
        el.classList.remove("u-fade-enter");
        void el.offsetWidth;
        el.classList.add("u-fade-enter");
    });
}

let tabsPopoverListenerBound = false;
export function initTabsPopoverGlobalListener() {
    if (tabsPopoverListenerBound) return;
    tabsPopoverListenerBound = true;
    document.addEventListener("click", (e) => {
        if (!e.target.closest(".tabs-tray-popover")) {
            closeAllTabsPopovers();
        }
    });
}

export function closeAllTabsPopovers() {
    document.querySelectorAll(".tabs-tray-popover.open").forEach(el => {
        el.classList.remove("open");
    });
}

export function toggleTabsPopover(menuId, html, event = null, modeKey = "") {
    if (event) event.stopPropagation();
    const menu = document.getElementById(menuId);
    if (!menu) return;
    const wasOpen = menu.classList.contains("open") && (!modeKey || menu.dataset.mode === modeKey);
    closeAllTabsPopovers();
    if (wasOpen) return;
    menu.dataset.mode = modeKey || "";
    menu.innerHTML = html;
    menu.classList.add("open");
}
