// 全局统一上下文右键菜单组件 (对齐 shadcn/ui Modern Dark Tokens 与 portal_utils 互斥)
import { escapeHtml } from "../core/utils.js";
import { closeOtherFloatingMenus, registerFloatingMenuCloser } from "./portal_utils.js";

const NON_TEXT_CONTEXT_INPUT_TYPES = new Set([
    "checkbox",
    "radio",
    "button",
    "submit",
    "reset",
    "file",
    "hidden",
    "image",
    "range",
    "color",
]);

let activeContextMenuMeta = { key: "", targetId: "" };
let activeContextHandlers = [];
let lifecycleBound = false;

function ensureContextMenuEl() {
    let menuEl = document.getElementById("gabContextMenu");
    if (!menuEl) {
        menuEl = document.createElement("div");
        menuEl.id = "gabContextMenu";
        menuEl.className = "gab-context-menu";
        menuEl.setAttribute("role", "menu");
        document.body.appendChild(menuEl);
    }

    if (!lifecycleBound) {
        lifecycleBound = true;
        registerFloatingMenuCloser("contextMenu", closeGabContextMenu);

        menuEl.addEventListener("click", (e) => {
            const btn = e.target.closest(".gab-context-menu-item[data-ctx-idx]");
            if (!btn || btn.disabled || btn.classList.contains("is-disabled")) return;
            const idx = Number(btn.getAttribute("data-ctx-idx"));
            const handler = activeContextHandlers[idx];
            closeGabContextMenu();
            if (typeof handler === "function") {
                handler();
            }
        });

        menuEl.addEventListener("contextmenu", (e) => {
            e.preventDefault();
            e.stopPropagation();
        });

        document.addEventListener("pointerdown", (e) => {
            if (activeContextMenuMeta.key && menuEl && !menuEl.contains(e.target)) {
                closeGabContextMenu();
            }
        });
        window.addEventListener("scroll", () => closeGabContextMenu(), true);
        window.addEventListener("resize", () => closeGabContextMenu());
        window.addEventListener("blur", () => closeGabContextMenu());
        window.addEventListener("keydown", (e) => {
            if (e.key === "Escape" && activeContextMenuMeta.key) {
                closeGabContextMenu();
            }
        });
    }
    return menuEl;
}

export function isEditableContextTarget(target) {
    if (!(target instanceof Element)) return false;
    if (target.isContentEditable) return true;
    if (target.tagName === "TEXTAREA") return true;
    if (target.tagName === "INPUT") {
        const type = String(target.getAttribute("type") || "text").toLowerCase();
        return !NON_TEXT_CONTEXT_INPUT_TYPES.has(type);
    }
    return false;
}

export function getActiveContextMenuMeta() {
    return { ...activeContextMenuMeta };
}

export function openGabContextMenu(cfg) {
    const {
        key = "default",
        targetId = "",
        title = "",
        subtitle = "",
        iconHtml = "",
        sections = [],
        event,
    } = cfg || {};
    if (!event) return;

    closeOtherFloatingMenus("contextMenu");
    const menuEl = ensureContextMenuEl();
    activeContextMenuMeta = { key, targetId };
    activeContextHandlers = [];

    const validSections = (sections || []).filter(sec => Array.isArray(sec) && sec.length > 0);
    const bodyHtml = validSections.map((items, secIdx) => {
        const itemsHtml = items.map((item) => {
            const idx = activeContextHandlers.length;
            activeContextHandlers.push(item.onClick);
            const isDisabled = Boolean(item.disabled);
            const variantCls = item.variant ? ` ${escapeHtml(item.variant)}` : "";
            const disabledCls = isDisabled ? " is-disabled" : "";
            const disabledAttr = isDisabled ? ` disabled aria-disabled="true"` : "";
            const hintHtml = item.hint
                ? `<span class="gab-context-menu-hint">${escapeHtml(item.hint)}</span>`
                : "";
            return `
                <button type="button" role="menuitem" class="gab-context-menu-item${variantCls}${disabledCls}" data-ctx-idx="${idx}"${disabledAttr}>
                    ${item.iconHtml || ""}
                    <span class="gab-context-menu-label">${escapeHtml(item.label || "")}</span>
                    ${hintHtml}
                </button>`;
        }).join("");
        const divider = secIdx < validSections.length - 1 ? `<div class="gab-context-menu-divider"></div>` : "";
        return `${itemsHtml}${divider}`;
    }).join("");

    const hasHeader = Boolean(title || subtitle);
    const headerHtml = hasHeader
        ? `
        <div class="gab-context-menu-header">
            ${title ? `
                <div class="gab-context-menu-title">
                    ${iconHtml ? `<span class="gab-context-menu-badge">${iconHtml}</span>` : ""}
                    <span class="gab-context-menu-title-text">${escapeHtml(title)}</span>
                </div>
            ` : ""}
            ${subtitle ? `<div class="gab-context-menu-sub">${escapeHtml(subtitle)}</div>` : ""}
        </div>`
        : "";

    menuEl.innerHTML = `
        ${headerHtml}
        <div class="gab-context-menu-list">${bodyHtml}</div>
    `;

    menuEl.classList.add("open");

    const measuredW = menuEl.offsetWidth || 228;
    const measuredH = menuEl.offsetHeight || 220;
    const margin = 10;
    let posX = event.clientX;
    let posY = event.clientY;

    if (posX + measuredW > window.innerWidth - margin) {
        posX = Math.max(margin, window.innerWidth - measuredW - margin);
    }
    if (posY + measuredH > window.innerHeight - margin) {
        posY = Math.max(margin, window.innerHeight - measuredH - margin);
    }

    menuEl.style.left = `${posX}px`;
    menuEl.style.top = `${posY}px`;
}

export function closeGabContextMenu() {
    const menuEl = document.getElementById("gabContextMenu");
    if (menuEl) {
        menuEl.classList.remove("open");
    }
    activeContextMenuMeta = { key: "", targetId: "" };
    activeContextHandlers = [];
}

