// 通用扁平定制下拉组件 (GABSelect) - 彻底替代浏览器原生 <select>
import { escapeHtml } from "../core/utils.js";

const gabSelectRegistry = {};
let activeGabSelectId = null;

export function registerGabSelect(id, options, value, onChangeFn) {
    gabSelectRegistry[id] = {
        options: options || [],
        value: value !== undefined && value !== null ? String(value) : "",
        onChange: onChangeFn || null
    };
}

export function getGabSelectVal(id) {
    const el = document.getElementById(id);
    if (el && el.hasAttribute("data-val")) {
        return el.getAttribute("data-val") || "";
    }
    return gabSelectRegistry[id]?.value || "";
}

export function setGabSelectVal(id, val, silent = true) {
    const strVal = val !== undefined && val !== null ? String(val) : "";
    const reg = gabSelectRegistry[id];
    if (reg) reg.value = strVal;
    const el = document.getElementById(id);
    if (el) {
        el.setAttribute("data-val", strVal);
        const labelEl = el.querySelector(".gab-select-label");
        if (labelEl && reg) {
            const matched = reg.options.find(o => String(o.value) === strVal);
            labelEl.textContent = matched ? matched.label : (reg.options[0]?.label || strVal || "请选择");
        }
    }
    if (!silent && reg && typeof reg.onChange === "function") {
        reg.onChange(strVal);
    }
}

export function mountGabSelect(id, options, value, onChangeFn) {
    const el = document.getElementById(id);
    if (!el) return;
    const valStr = value !== undefined && value !== null ? String(value) : (el.getAttribute("data-val") || (options[0]?.value ?? ""));
    registerGabSelect(id, options, valStr, onChangeFn);
    const matched = options.find(o => String(o.value) === valStr) || options[0];
    el.setAttribute("data-val", matched ? String(matched.value) : valStr);
    el.innerHTML = `
        <button type="button" class="gab-select-trigger" onclick="toggleGabSelectMenu('${escapeHtml(id)}', event)">
            <span class="gab-select-label">${escapeHtml(matched ? matched.label : (valStr || "请选择"))}</span>
            <svg class="gab-select-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><polyline points="6 9 12 15 18 9"></polyline></svg>
        </button>`;
}

export function renderGabSelectHtml(id, options, value, onChangeCode, extraClassOrLegacyStyle = "", maybeExtraClass = "") {
    const valStr = value !== undefined && value !== null ? String(value) : (options[0]?.value ?? "");
    const matched = options.find(o => String(o.value) === valStr) || options[0];
    const finalVal = matched ? String(matched.value) : valStr;
    registerGabSelect(id, options, finalVal, (newVal) => {
        if (typeof onChangeCode === "function") {
            onChangeCode(newVal);
        }
    });
    const classParts = [];
    if (extraClassOrLegacyStyle === "width:100%;") {
        classParts.push("u-w-full");
    } else if (extraClassOrLegacyStyle) {
        classParts.push(extraClassOrLegacyStyle);
    }
    if (maybeExtraClass) {
        classParts.push(maybeExtraClass);
    }
    const clsSuffix = classParts.join(" ").trim();
    return `
    <div id="${escapeHtml(id)}" class="gab-select ${clsSuffix}" data-val="${escapeHtml(finalVal)}">
        <button type="button" class="gab-select-trigger" onclick="toggleGabSelectMenu('${escapeHtml(id)}', event)">
            <span class="gab-select-label">${escapeHtml(matched ? matched.label : (finalVal || "请选择"))}</span>
            <svg class="gab-select-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><polyline points="6 9 12 15 18 9"></polyline></svg>
        </button>
    </div>`;
}

export function closeAllGabSelects() {
    document.querySelectorAll(".gab-select.open").forEach(el => el.classList.remove("open"));
    const portal = document.getElementById("gabSelectPortalMenu");
    if (portal) portal.classList.remove("open");
    activeGabSelectId = null;
}

export function toggleGabSelectMenu(id, event) {
    if (event) event.stopPropagation();
    const portal = document.getElementById("gabSelectPortalMenu");
    const el = document.getElementById(id);
    if (!portal || !el) return;

    const wasSame = activeGabSelectId === id && portal.classList.contains("open");
    closeAllGabSelects();
    document.querySelectorAll(".gab-timepicker.open").forEach(n => n.classList.remove("open"));
    const tpPortal = document.getElementById("gabTimePickerPortalMenu");
    if (tpPortal) tpPortal.classList.remove("open");
    if (wasSame) return;

    const reg = gabSelectRegistry[id];
    if (!reg || !reg.options || reg.options.length === 0) return;

    const curVal = getGabSelectVal(id);
    activeGabSelectId = id;
    el.classList.add("open");

    portal.innerHTML = reg.options.map(opt => {
        const isAct = String(opt.value) === curVal;
        return `<div class="gab-select-option ${isAct ? 'active' : ''}" data-opt-val="${escapeHtml(String(opt.value))}" title="${escapeHtml(opt.label)}">${escapeHtml(opt.label)}</div>`;
    }).join("");

    portal.querySelectorAll(".gab-select-option").forEach(optEl => {
        optEl.onclick = (e) => {
            e.stopPropagation();
            const chosen = optEl.getAttribute("data-opt-val") || "";
            const chosenId = activeGabSelectId;
            closeAllGabSelects();
            setGabSelectVal(chosenId, chosen, false);
        };
    });

    const rect = el.getBoundingClientRect();
    portal.style.width = `${rect.width}px`;
    portal.style.minWidth = `${rect.width}px`;
    portal.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - rect.width - 8))}px`;
    portal.classList.add("open");

    const menuHeight = Math.min(portal.scrollHeight, 260);
    const spaceBelow = window.innerHeight - rect.bottom - 8;
    if (spaceBelow < menuHeight && rect.top > menuHeight + 12) {
        portal.style.top = `${rect.top - menuHeight - 3}px`;
    } else {
        portal.style.top = `${rect.bottom + 3}px`;
    }
}

export function initGabSelectGlobalListeners() {
    document.addEventListener("click", (e) => {
        if (!e.target.closest(".gab-select") && !e.target.closest("#gabSelectPortalMenu")) {
            closeAllGabSelects();
        }
    });
    window.addEventListener("resize", closeAllGabSelects);
}

