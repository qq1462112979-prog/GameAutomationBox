import test from "node:test";
import assert from "node:assert/strict";

import { animateCollapsibleToggle, animateDrawerToggle } from "../../gab/web/js/ui/motion.js";

function createClassList(initial = []) {
    const set = new Set(initial);
    return {
        add(...names) { names.forEach(n => set.add(n)); },
        remove(...names) { names.forEach(n => set.delete(n)); },
        contains(name) { return set.has(name); },
        toggle(name, force) {
            if (force === undefined) {
                if (set.has(name)) { set.delete(name); return false; }
                set.add(name); return true;
            }
            if (force) { set.add(name); return true; }
            set.delete(name); return false;
        },
    };
}

function createFakeEl({ classes = [], height = 120, body = null } = {}) {
    const animCalls = [];
    const el = {
        classList: createClassList(classes),
        style: {},
        _height: height,
        _animCalls: animCalls,
        querySelector(sel) {
            if (sel.includes(".collapsible-body")) return body;
            return null;
        },
        getBoundingClientRect() {
            return { height: el._height };
        },
        getClientRects() {
            return el.classList.contains("u-hidden") ? [] : [{ height: el._height }];
        },
        animate(keyframes, options) {
            const anim = {
                keyframes,
                options,
                canceled: false,
                onfinish: null,
                oncancel: null,
                cancel() {
                    this.canceled = true;
                    this.oncancel?.();
                },
                finish() {
                    this.onfinish?.();
                },
            };
            animCalls.push(anim);
            return anim;
        },
    };
    return el;
}

function withDomMotionMocks(reduced, fn) {
    const origWindow = globalThis.window;
    const origDocument = globalThis.document;
    const origGetComputedStyle = globalThis.getComputedStyle;
    try {
        globalThis.window = {
            matchMedia: () => ({ matches: reduced }),
        };
        globalThis.document = {
            documentElement: {},
        };
        globalThis.getComputedStyle = (target) => {
            if (target === globalThis.document.documentElement) {
                return {
                    getPropertyValue(name) {
                        if (name === "--duration-collapse") return "200ms";
                        if (name === "--ease-out-expo") return "cubic-bezier(0.16, 1, 0.3, 1)";
                        return "";
                    },
                };
            }
            return {
                paddingTop: "16px",
                paddingBottom: "16px",
                borderTopWidth: "1px",
                opacity: "1",
            };
        };
        return fn();
    } finally {
        globalThis.window = origWindow;
        globalThis.document = origDocument;
        globalThis.getComputedStyle = origGetComputedStyle;
    }
}

test("animateCollapsibleToggle drives collapse and expand animations with is-collapsing guard", () => {
    withDomMotionMocks(false, () => {
        const body = createFakeEl({ height: 140 });
        const card = createFakeEl({ body });

        animateCollapsibleToggle(card, true);
        assert.equal(card.classList.contains("is-collapsed"), true);
        assert.equal(card.classList.contains("is-collapsing"), true);
        assert.equal(body._animCalls.length, 1);
        assert.equal(body._animCalls[0].keyframes[0].height, "140px");
        assert.equal(body._animCalls[0].keyframes[1].height, "0px");
        assert.equal(body.style.overflow, "hidden");

        // 中途反向展开打断：onBeforeExpand 移除 is-collapsed 后应重新量取完整目标高度 140px
        body.getBoundingClientRect = () => ({ height: card.classList.contains("is-collapsed") ? 60 : 140 });
        animateCollapsibleToggle(card, false);
        assert.equal(body._animCalls[0].canceled, true);
        assert.equal(card.classList.contains("is-collapsed"), false);
        assert.equal(card.classList.contains("is-collapsing"), false);
        assert.equal(body._animCalls.length, 2);
        assert.equal(body._animCalls[1].keyframes[0].height, "60px");
        assert.equal(body._animCalls[1].keyframes[1].height, "140px");

        body._animCalls[1].finish();
        assert.equal(body.style.overflow, "");
        assert.equal(body._disclosureAnim, null);
    });
});

test("animateDrawerToggle manages u-hidden, openDisplay, and reduced-motion fallback", () => {
    withDomMotionMocks(false, () => {
        const drawer = createFakeEl({ classes: ["u-hidden"], height: 96 });

        animateDrawerToggle(drawer, false, "grid");
        assert.equal(drawer.classList.contains("u-hidden"), false);
        assert.equal(drawer.style.display, "grid");
        assert.equal(drawer._animCalls.length, 1);
        assert.equal(drawer._animCalls[0].keyframes[0].height, "0px");
        assert.equal(drawer._animCalls[0].keyframes[1].height, "96px");
        drawer._animCalls[0].finish();

        animateDrawerToggle(drawer, true, "grid");
        assert.equal(drawer.classList.contains("u-hidden"), false);
        assert.equal(drawer._animCalls.length, 2);
        assert.equal(drawer._animCalls[1].keyframes[1].height, "0px");

        drawer._animCalls[1].finish();
        assert.equal(drawer.classList.contains("u-hidden"), true);
        assert.equal(drawer.style.display, "");
    });

    withDomMotionMocks(true, () => {
        const body = createFakeEl({ height: 100 });
        const card = createFakeEl({ body });
        animateCollapsibleToggle(card, true);
        assert.equal(body._animCalls.length, 0);
        assert.equal(card.classList.contains("is-collapsed"), true);
        assert.equal(card.classList.contains("is-collapsing"), false);
    });
});
