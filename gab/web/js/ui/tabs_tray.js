// 共用横向标签轨溢出滚动、滚轮支持与弹出菜单控制器（服务于脚本库与 WebUI 标签页栏）
let listenersInitialized = false;
let trayResizeObserver = null;

function _getTrayParts(trayId) {
    const tray = document.getElementById(trayId);
    if (!tray) return null;
    const track = tray.querySelector(".game-tabs-track");
    if (!track) return null;
    return {
        tray,
        track,
        prevBtn: tray.querySelector(".game-tab-nav-btn.is-prev"),
        nextBtn: tray.querySelector(".game-tab-nav-btn.is-next")
    };
}

export function syncTabsTray(trayId, scrollActive = false) {
    const parts = _getTrayParts(trayId);
    if (!parts) return;
    const { tray, track, prevBtn, nextBtn } = parts;
    if (scrollActive) {
        const activeEl = track.querySelector(".game-tab-item.active");
        if (activeEl && typeof activeEl.scrollIntoView === "function") {
            activeEl.scrollIntoView({ behavior: "smooth", inline: "nearest", block: "nearest" });
        }
    }
    const maxScroll = Math.max(0, track.scrollWidth - track.clientWidth);
    const overflowing = maxScroll > 2;
    tray.classList.toggle("is-overflowing", overflowing);
    if (prevBtn) prevBtn.disabled = track.scrollLeft <= 2;
    if (nextBtn) nextBtn.disabled = track.scrollLeft >= maxScroll - 2;
}

export function syncAllTabsTrays() {
    document.querySelectorAll("[data-tab-tray]").forEach(el => {
        if (el.id) syncTabsTray(el.id, false);
    });
}

export function scrollTabsTray(trayId, direction = 1) {
    const parts = _getTrayParts(trayId);
    if (!parts) return;
    parts.track.scrollBy({ left: direction * 220, behavior: "smooth" });
    setTimeout(() => syncTabsTray(trayId, false), 180);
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

export function initTabsTrayListeners() {
    if (listenersInitialized) return;
    listenersInitialized = true;

    document.querySelectorAll("[data-tab-tray] .game-tabs-track").forEach(track => {
        const tray = track.closest("[data-tab-tray]");
        const trayId = tray?.id || "";
        track.addEventListener("wheel", (e) => {
            if (track.scrollWidth <= track.clientWidth + 2) return;
            const delta = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
            if (!delta) return;
            e.preventDefault();
            track.scrollLeft += delta;
            if (trayId) syncTabsTray(trayId, false);
        }, { passive: false });

        track.addEventListener("scroll", () => {
            if (trayId) syncTabsTray(trayId, false);
        });

        if (typeof ResizeObserver !== "undefined" && trayId) {
            if (!trayResizeObserver) {
                trayResizeObserver = new ResizeObserver(() => syncAllTabsTrays());
            }
            trayResizeObserver.observe(track);
        }
    });

    window.addEventListener("resize", () => syncAllTabsTrays());
    document.addEventListener("click", (e) => {
        if (!e.target.closest(".tabs-tray-popover")) {
            closeAllTabsPopovers();
        }
    });
}

