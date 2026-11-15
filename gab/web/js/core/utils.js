// GameAutomationBox (GAB) - 通用工具函数、Toast 通知与弹窗管理器
import { appState } from "./state.js";
import { apiCall } from "./api.js";
import { ICONS } from "../ui/icons.js";

export function escapeHtml(str) {
    if (str === null || str === undefined) return "";
    return String(str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

export function escapeRegex(str) {
    return String(str).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function fmtSecClock(sec) {
    const s = Math.max(0, Math.floor(sec || 0));
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return `${String(m).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
}

export function getAdapterDisplayName(adapterId) {
    const aid = adapterId || "generic";
    const found = (appState.adapters || []).find(a => a.adapter_id === aid);
    if (found) return found.name;
    return aid === "generic" ? "通用标准脚本适配器" : aid;
}

export function getToolAvatarHtml(tool) {
    if (!tool) {
        return `<div class="stat-icon-box" style="width:28px; height:28px;">${ICONS.window}</div>`;
    }
    const iconUrl = `/api/tools/${encodeURIComponent(tool.id)}/icon?size=48`;
    return `<img class="game-avatar" src="${iconUrl}" alt="" onerror="this.style.display='none'">`;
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
