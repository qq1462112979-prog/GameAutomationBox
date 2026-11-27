// 全局浮层选单共享引擎：统一坐标贴合、视口防溢出、背景容器滚动跟随与跨控件互斥收起

const floatingMenuClosers = new Map();

/**
 * 注册全局浮层关闭器（由 select / flow_picker / timepicker 各自登记，避免循环依赖）
 * @param {string} key
 * @param {Function} closeFn
 */
export function registerFloatingMenuCloser(key, closeFn) {
    if (key && typeof closeFn === "function") {
        floatingMenuClosers.set(key, closeFn);
    }
}

/**
 * 互斥关闭除当前控件外的其他浮层选单与弹出菜单
 * @param {string} exceptKey
 */
export function closeOtherFloatingMenus(exceptKey = "") {
    for (const [key, closeFn] of floatingMenuClosers.entries()) {
        if (key !== exceptKey) {
            try {
                closeFn();
            } catch (_) {
                // 静默兜底
            }
        }
    }
    if (exceptKey !== "policy") {
        document.querySelectorAll(".custom-policy-dropdown.open").forEach(el => el.classList.remove("open"));
    }
    if (exceptKey !== "tabs") {
        document.querySelectorAll(".tabs-tray-popover.open").forEach(el => el.classList.remove("open"));
    }
}

/**
 * 获取触发锚点所在最近滚动裁剪容器的边界矩形
 * @param {HTMLElement} anchorEl
 */
export function getAnchorClipBounds(anchorEl) {
    const clipParent = anchorEl?.closest?.(".workspace, .modal-content, .right-sidebar-scroll, .modal-scroll-pane");
    if (clipParent) {
        return clipParent.getBoundingClientRect();
    }
    return { top: 0, bottom: window.innerHeight, left: 0, right: window.innerWidth };
}

/**
 * 统一将 fixed Portal 浮层贴合到触发锚点下方/上方，对齐宽度并防止视口越界
 * @param {HTMLElement} anchorEl
 * @param {HTMLElement} portalEl
 * @param {Object} opts
 */
export function positionPortalPopover(anchorEl, portalEl, opts = {}) {
    if (!anchorEl || !portalEl) return;
    const {
        minWidth = 0,
        maxHeight = 260,
        gap = 3,
        matchAnchorWidth = true,
    } = opts;

    const rect = anchorEl.getBoundingClientRect();
    const baseWidth = matchAnchorWidth ? Math.max(rect.width, minWidth) : Math.max(portalEl.offsetWidth || 0, minWidth);
    const menuWidth = Math.min(baseWidth, window.innerWidth - 16);

    portalEl.style.width = `${menuWidth}px`;
    portalEl.style.minWidth = `${Math.min(rect.width, menuWidth)}px`;
    portalEl.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - menuWidth - 8))}px`;

    const measuredH = portalEl.scrollHeight || portalEl.offsetHeight || maxHeight;
    const menuHeight = Math.min(measuredH, maxHeight);
    const spaceBelow = window.innerHeight - rect.bottom - 8;
    if (spaceBelow < menuHeight && rect.top > menuHeight + 12) {
        portalEl.style.top = `${Math.max(8, rect.top - menuHeight - gap)}px`;
    } else {
        portalEl.style.top = `${Math.min(window.innerHeight - menuHeight - 8, rect.bottom + gap)}px`;
    }
}

/**
 * 为已挂载的 Portal 控件绑定统一的背景滚动跟随、越界收起、视口缩放跟随与 Escape 关闭
 * @param {Object} cfg
 */
export function bindPortalLifecycle(cfg) {
    const {
        isOpen,
        getPortal,
        getAnchor,
        onReposition,
        onClose,
        ignoreClickSelector = "",
    } = cfg;

    let scrollRafPending = false;

    const syncOrClose = () => {
        if (!isOpen()) return;
        const portal = getPortal();
        const anchor = getAnchor();
        if (!portal || !anchor || !portal.classList.contains("open") || !anchor.isConnected) {
            onClose();
            return;
        }
        const rect = anchor.getBoundingClientRect();
        const clip = getAnchorClipBounds(anchor);
        if (
            rect.width === 0
            || rect.height === 0
            || rect.bottom <= Math.max(0, clip.top)
            || rect.top >= Math.min(window.innerHeight, clip.bottom)
        ) {
            onClose();
            return;
        }
        onReposition(anchor, portal);
    };

    document.addEventListener("click", (e) => {
        if (!isOpen()) return;
        if (ignoreClickSelector && e.target.closest(ignoreClickSelector)) return;
        onClose();
    });

    document.addEventListener("scroll", (e) => {
        if (!isOpen()) return;
        const portal = getPortal();
        if (portal && (e.target === portal || portal.contains(e.target))) {
            return;
        }
        if (!scrollRafPending) {
            scrollRafPending = true;
            requestAnimationFrame(() => {
                scrollRafPending = false;
                syncOrClose();
            });
        }
    }, true);

    window.addEventListener("resize", () => syncOrClose());

    window.addEventListener("keydown", (e) => {
        if (e.key === "Escape" && isOpen()) {
            onClose();
        }
    });
}

