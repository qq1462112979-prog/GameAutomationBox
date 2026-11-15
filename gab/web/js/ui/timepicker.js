// 通用扁平暗色时间选择器组件 (GABTimePicker) - 替代浏览器原生 <input type="time">
import { escapeHtml } from "../core/utils.js";
import { closeAllGabSelects } from "./select.js";

const gabTimePickerRegistry = {};
let activeTimePickerId = null;

/**
 * 将任意输入规范化为 "HH:MM" 格式，非法输入返回 null
 * 支持 "05:40"、"5:4"、"0540" 等常见格式
 */
export function normalizeTimeStr(raw) {
    if (raw === undefined || raw === null) return null;
    const s = String(raw).trim();
    if (!s) return null;

    let hh = -1;
    let mm = -1;

    const colonMatch = s.match(/^(\d{1,2})\s*[:：]\s*(\d{1,2})$/);
    if (colonMatch) {
        hh = parseInt(colonMatch[1], 10);
        mm = parseInt(colonMatch[2], 10);
    } else if (/^\d{4}$/.test(s)) {
        hh = parseInt(s.slice(0, 2), 10);
        mm = parseInt(s.slice(2, 4), 10);
    }

    if (Number.isNaN(hh) || Number.isNaN(mm) || hh < 0 || hh > 23 || mm < 0 || mm > 59) {
        return null;
    }
    return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
}

function pad2(n) {
    return String(n).padStart(2, "0");
}

export function renderGabTimePickerHtml(id, value, onChangeFn, extraClass = "") {
    const normalized = normalizeTimeStr(value) || "08:00";
    gabTimePickerRegistry[id] = {
        value: normalized,
        onChange: typeof onChangeFn === "function" ? onChangeFn : null
    };

    return `
    <div id="${escapeHtml(id)}" class="gab-timepicker ${extraClass}" data-val="${escapeHtml(normalized)}">
        <input type="text"
               class="input input-sm gab-timepicker-input"
               value="${escapeHtml(normalized)}"
               maxlength="5"
               placeholder="08:00"
               autocomplete="off"
               onclick="openGabTimePickerMenu('${escapeHtml(id)}', event)"
               onblur="onGabTimePickerBlur('${escapeHtml(id)}', this)"
               onkeydown="onGabTimePickerKeydown('${escapeHtml(id)}', this, event)">
        <button type="button"
                class="gab-timepicker-btn"
                tabindex="-1"
                title="选择时间"
                onclick="toggleGabTimePickerMenu('${escapeHtml(id)}', event)">
            <svg class="icon icon-sm" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>
        </button>
    </div>`;
}

export function setGabTimePickerVal(id, val, silent = false) {
    const reg = gabTimePickerRegistry[id];
    const normalized = normalizeTimeStr(val);
    if (!normalized) return;

    if (reg) reg.value = normalized;
    const el = document.getElementById(id);
    if (el) {
        el.setAttribute("data-val", normalized);
        const inputEl = el.querySelector(".gab-timepicker-input");
        if (inputEl && inputEl.value !== normalized) {
            inputEl.value = normalized;
        }
    }
    if (!silent && reg && typeof reg.onChange === "function") {
        reg.onChange(normalized);
    }
}

export function onGabTimePickerBlur(id, inputEl) {
    const reg = gabTimePickerRegistry[id];
    const fallback = reg?.value || "08:00";
    const normalized = normalizeTimeStr(inputEl.value);
    if (!normalized) {
        inputEl.value = fallback;
        return;
    }
    if (normalized !== fallback) {
        setGabTimePickerVal(id, normalized, false);
    } else {
        inputEl.value = normalized;
    }
}

export function onGabTimePickerKeydown(id, inputEl, event) {
    if (event.key === "Enter") {
        event.preventDefault();
        onGabTimePickerBlur(id, inputEl);
        closeAllGabTimePickers();
        inputEl.blur();
    } else if (event.key === "Escape") {
        closeAllGabTimePickers();
    }
}

export function closeAllGabTimePickers() {
    document.querySelectorAll(".gab-timepicker.open").forEach(el => el.classList.remove("open"));
    const portal = document.getElementById("gabTimePickerPortalMenu");
    if (portal) portal.classList.remove("open");
    activeTimePickerId = null;
}

export function toggleGabTimePickerMenu(id, event) {
    if (event) event.stopPropagation();
    const portal = document.getElementById("gabTimePickerPortalMenu");
    if (activeTimePickerId === id && portal && portal.classList.contains("open")) {
        closeAllGabTimePickers();
        return;
    }
    openGabTimePickerMenu(id, event);
}

export function openGabTimePickerMenu(id, event) {
    if (event) event.stopPropagation();
    const portal = document.getElementById("gabTimePickerPortalMenu");
    const el = document.getElementById(id);
    if (!portal || !el) return;

    closeAllGabSelects();
    document.querySelectorAll(".gab-timepicker.open").forEach(node => {
        if (node.id !== id) node.classList.remove("open");
    });

    activeTimePickerId = id;
    el.classList.add("open");

    const curVal = normalizeTimeStr(el.getAttribute("data-val") || gabTimePickerRegistry[id]?.value) || "08:00";
    let [curH, curM] = curVal.split(":");

    const hoursHtml = Array.from({ length: 24 }, (_, h) => {
        const hh = pad2(h);
        return `<div class="gab-timepicker-option ${hh === curH ? "active" : ""}" data-part="h" data-val="${hh}">${hh}</div>`;
    }).join("");

    const minsHtml = Array.from({ length: 60 }, (_, m) => {
        const mm = pad2(m);
        return `<div class="gab-timepicker-option ${mm === curM ? "active" : ""}" data-part="m" data-val="${mm}">${mm}</div>`;
    }).join("");

    portal.innerHTML = `
        <div class="gab-timepicker-columns">
            <div class="gab-timepicker-col" data-col="h">
                <div class="gab-timepicker-col-head">时</div>
                <div class="gab-timepicker-col-list">${hoursHtml}</div>
            </div>
            <div class="gab-timepicker-col" data-col="m">
                <div class="gab-timepicker-col-head">分</div>
                <div class="gab-timepicker-col-list">${minsHtml}</div>
            </div>
        </div>`;

    portal.onclick = (e) => e.stopPropagation();

    portal.querySelectorAll(".gab-timepicker-option").forEach(optEl => {
        optEl.onclick = (e) => {
            e.stopPropagation();
            const part = optEl.getAttribute("data-part");
            const val = optEl.getAttribute("data-val");
            if (!part || !val || !activeTimePickerId) return;

            if (part === "h") curH = val;
            if (part === "m") curM = val;

            const col = optEl.closest(".gab-timepicker-col-list");
            if (col) {
                col.querySelectorAll(".gab-timepicker-option.active").forEach(n => n.classList.remove("active"));
            }
            optEl.classList.add("active");

            setGabTimePickerVal(activeTimePickerId, `${curH}:${curM}`, false);
        };
    });

    const rect = el.getBoundingClientRect();
    const menuWidth = Math.max(rect.width, 136);
    portal.style.width = `${menuWidth}px`;
    portal.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - menuWidth - 8))}px`;
    portal.classList.add("open");

    const menuHeight = portal.offsetHeight || 228;
    const spaceBelow = window.innerHeight - rect.bottom - 8;
    if (spaceBelow < menuHeight && rect.top > menuHeight + 12) {
        portal.style.top = `${Math.max(8, rect.top - menuHeight - 4)}px`;
    } else {
        portal.style.top = `${rect.bottom + 4}px`;
    }

    // 展开时将当前选中的时/分滚动至可视区居中
    portal.querySelectorAll(".gab-timepicker-option.active").forEach(activeOpt => {
        activeOpt.scrollIntoView({ block: "center" });
    });
}

export function initGabTimePickerGlobalListeners() {
    document.addEventListener("click", () => {
        closeAllGabTimePickers();
    });
    document.addEventListener("keydown", (e) => {
        if (e.key === "Escape") closeAllGabTimePickers();
    });
    window.addEventListener("resize", closeAllGabTimePickers);
}
