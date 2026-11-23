// GameAutomationBox (GAB) - 统一展开/收起动效引擎 (对齐 tokens.css 动效设计规范)

function getCollapseMotionConfig() {
    if (typeof window === "undefined" || typeof getComputedStyle !== "function") {
        return { duration: 200, fastDuration: 150, easing: "cubic-bezier(0.16, 1, 0.3, 1)", reduced: true };
    }
    const reduced = Boolean(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
    const rootStyle = getComputedStyle(document.documentElement);
    const parseMs = (varName, fallback) => {
        const raw = rootStyle.getPropertyValue(varName).trim();
        if (raw.endsWith("ms")) {
            const parsed = parseFloat(raw);
            if (!Number.isNaN(parsed)) return parsed;
        } else if (raw.endsWith("s")) {
            const parsed = parseFloat(raw);
            if (!Number.isNaN(parsed)) return parsed * 1000;
        }
        return fallback;
    };
    const rawEase = rootStyle.getPropertyValue("--ease-out-expo").trim();
    return {
        duration: parseMs("--duration-collapse", 200),
        fastDuration: parseMs("--duration-fast", 150),
        easing: rawEase || "cubic-bezier(0.16, 1, 0.3, 1)",
        reduced
    };
}

function snapshotLiveMetrics(el) {
    const cs = getComputedStyle(el);
    return {
        height: el.getBoundingClientRect().height,
        paddingTop: cs.paddingTop,
        paddingBottom: cs.paddingBottom,
        borderTopWidth: cs.borderTopWidth,
        opacity: parseFloat(cs.opacity || "1")
    };
}

function cancelActiveAnimation(el) {
    if (el._disclosureAnim) {
        el._disclosureAnim.onfinish = null;
        el._disclosureAnim.oncancel = null;
        el._disclosureAnim.cancel();
        el._disclosureAnim = null;
    }
}

function setAnimatingHints(el, active) {
    if (active) {
        el.style.overflow = "hidden";
        el.style.contain = "layout style";
        el.style.willChange = "height, opacity";
    } else {
        el.style.overflow = "";
        el.style.contain = "";
        el.style.willChange = "";
    }
}

/**
 * 对任意可展开/收起的内容容器执行高度与透明度平滑过渡，支持中途反向打断。
 * @param {HTMLElement} contentEl
 * @param {boolean} shouldCollapse
 * @param {Object} hooks
 */
export function animateDisclosure(contentEl, shouldCollapse, hooks = {}) {
    if (!contentEl) return;
    const { onBeforeExpand, onBeforeCollapse, onAfterCollapse } = hooks;
    const { duration, easing, reduced } = getCollapseMotionConfig();
    const hasActiveAnim = Boolean(contentEl._disclosureAnim);
    const midMetrics = hasActiveAnim ? snapshotLiveMetrics(contentEl) : null;

    cancelActiveAnimation(contentEl);

    if (shouldCollapse) {
        const start = midMetrics || snapshotLiveMetrics(contentEl);
        if (reduced || start.height <= 0 || typeof contentEl.animate !== "function") {
            setAnimatingHints(contentEl, false);
            onBeforeCollapse?.();
            onAfterCollapse?.();
            return;
        }
        onBeforeCollapse?.();
        setAnimatingHints(contentEl, true);
        const anim = contentEl.animate(
            [
                {
                    height: `${start.height}px`,
                    paddingTop: start.paddingTop,
                    paddingBottom: start.paddingBottom,
                    borderTopWidth: start.borderTopWidth,
                    opacity: start.opacity
                },
                {
                    height: "0px",
                    paddingTop: "0px",
                    paddingBottom: "0px",
                    borderTopWidth: "0px",
                    opacity: 0
                }
            ],
            { duration, easing }
        );
        contentEl._disclosureAnim = anim;
        const finalize = () => {
            if (contentEl._disclosureAnim === anim) {
                contentEl._disclosureAnim = null;
            }
            setAnimatingHints(contentEl, false);
            onAfterCollapse?.();
        };
        anim.onfinish = finalize;
        anim.oncancel = () => {
            if (contentEl._disclosureAnim === anim) {
                contentEl._disclosureAnim = null;
            }
            setAnimatingHints(contentEl, false);
        };
        return;
    }

    onBeforeExpand?.();
    if (reduced || typeof contentEl.animate !== "function" || contentEl.getClientRects().length === 0) {
        setAnimatingHints(contentEl, false);
        return;
    }

    const target = snapshotLiveMetrics(contentEl);
    if (target.height <= 0) {
        setAnimatingHints(contentEl, false);
        return;
    }

    const from = midMetrics || {
        height: 0,
        paddingTop: "0px",
        paddingBottom: "0px",
        borderTopWidth: "0px",
        opacity: 0
    };

    setAnimatingHints(contentEl, true);
    const anim = contentEl.animate(
        [
            {
                height: `${from.height}px`,
                paddingTop: from.paddingTop,
                paddingBottom: from.paddingBottom,
                borderTopWidth: from.borderTopWidth,
                opacity: from.opacity
            },
            {
                height: `${target.height}px`,
                paddingTop: target.paddingTop,
                paddingBottom: target.paddingBottom,
                borderTopWidth: target.borderTopWidth,
                opacity: 1
            }
        ],
        { duration, easing }
    );
    contentEl._disclosureAnim = anim;
    const finalize = () => {
        if (contentEl._disclosureAnim === anim) {
            contentEl._disclosureAnim = null;
        }
        setAnimatingHints(contentEl, false);
    };
    anim.onfinish = finalize;
    anim.oncancel = finalize;
}

/**
 * 统一驱动 .collapsible-card 与 .collapsible-sub 的展开/收起动画。
 */
export function animateCollapsibleToggle(containerEl, shouldCollapse) {
    if (!containerEl) return;
    const bodyEl = containerEl.querySelector(":scope > .collapsible-body, :scope > .collapsible-sub-body");
    if (!bodyEl) {
        containerEl.classList.toggle("is-collapsed", Boolean(shouldCollapse));
        return;
    }

    animateDisclosure(bodyEl, Boolean(shouldCollapse), {
        onBeforeExpand: () => {
            containerEl.classList.remove("is-collapsing");
            containerEl.classList.remove("is-collapsed");
        },
        onBeforeCollapse: () => {
            containerEl.classList.add("is-collapsed");
            containerEl.classList.add("is-collapsing");
        },
        onAfterCollapse: () => {
            containerEl.classList.remove("is-collapsing");
        }
    });
}

/**
 * 统一驱动步骤参数抽屉、规则面板等 u-hidden 折叠块的展开/收起动画。
 */
export function animateDrawerToggle(drawerEl, shouldCollapse, openDisplay = "") {
    if (!drawerEl) return;
    animateDisclosure(drawerEl, Boolean(shouldCollapse), {
        onBeforeExpand: () => {
            drawerEl.classList.remove("u-hidden");
            drawerEl.style.display = openDisplay || "";
        },
        onAfterCollapse: () => {
            drawerEl.classList.add("u-hidden");
            drawerEl.style.display = "";
        }
    });
}

/**
 * 为标签页切换提供纯 GPU 合成的轻量入场动画 (仅 opacity + translateY，零重排)。
 * @param {HTMLElement|HTMLElement[]|NodeList} targets
 */
export function animateTabEnter(targets) {
    if (!targets) return;
    const { fastDuration, easing, reduced } = getCollapseMotionConfig();
    if (reduced) return;

    const list = (targets instanceof Element) ? [targets] : Array.from(targets);
    list.forEach(el => {
        if (!el || typeof el.animate !== "function" || el.getClientRects().length === 0) return;
        if (el._tabEnterAnim) {
            el._tabEnterAnim.cancel();
            el._tabEnterAnim = null;
        }
        const anim = el.animate(
            [
                { opacity: 0, transform: "translateY(5px)" },
                { opacity: 1, transform: "translateY(0)" }
            ],
            { duration: fastDuration, easing }
        );
        el._tabEnterAnim = anim;
        const clear = () => {
            if (el._tabEnterAnim === anim) el._tabEnterAnim = null;
        };
        anim.onfinish = clear;
        anim.oncancel = clear;
    });
}

