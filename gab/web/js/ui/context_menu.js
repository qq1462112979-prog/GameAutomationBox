// 全局统一上下文右键菜单组件 (对齐 shadcn/ui Modern Dark Tokens 与 portal_utils 互斥)
import { escapeHtml } from "../core/utils.js";
import { closeOtherFloatingMenus, registerFloatingMenuCloser } from "./portal_utils.js";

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
            if (!btn) return;
            const idx = Number(btn.getAttribute("data-ctx-idx"));
            const handler = activeContextHandlers[idx];
            closeGabContextMenu();
            if (typeof handler === "function") {
                handler();
            }
        });

        document.addEventListener("pointerdown", (e) => {
            if (activeContextMenuMeta.key && menuEl && !menuEl.contains(e.target)) {
                closeGabContextMenu();
            }
        });
        window.addEventListener("scroll", () => closeGabContextMenu(), true);
        window.addEventListener("resize", () => closeGabContextMenu());
        window.addEventListener("keydown", (e) => {
            if (e.key === "Escape" && activeContextMenuMeta.key) {
                closeGabContextMenu();
            }
        });
    }
    return menuEl;
}

export function isEditableContextTarget(target) {
    return Boolean(
        target
        && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)
    );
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
            const variantCls = item.variant ? ` ${escapeHtml(item.variant)}` : "";
            const hintHtml = item.hint
                ? `<span class="gab-context-menu-hint">${escapeHtml(item.hint)}</span>`
                : "";
            return `
                <button type="button" role="menuitem" class="gab-context-menu-item${variantCls}" data-ctx-idx="${idx}">
                    ${item.iconHtml || ""}
                    <span class="gab-context-menu-label">${escapeHtml(item.label || "")}</span>
                    ${hintHtml}
                </button>`;
        }).join("");
        const divider = secIdx < validSections.length - 1 ? `<div class="gab-context-menu-divider"></div>` : "";
        return `${itemsHtml}${divider}`;
    }).join("");

    menuEl.innerHTML = `
        <div class="gab-context-menu-header">
            <div class="gab-context-menu-title">
                ${iconHtml ? `<span class="gab-context-menu-badge">${iconHtml}</span>` : ""}
                <span class="gab-context-menu-title-text">${escapeHtml(title)}</span>
            </div>
            ${subtitle ? `<div class="gab-context-menu-sub">${escapeHtml(subtitle)}</div>` : ""}
        </div>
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

