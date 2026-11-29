// GameAutomationBox (GAB) - 全局禁用浏览器/WebView2 原生表单历史自动填充弹窗
const NON_TEXT_INPUT_TYPES = new Set([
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

export function applyAutofillGuardToElement(el) {
    if (!(el instanceof Element)) return;
    const tag = el.tagName;
    if (tag === "FORM") {
        if (el.getAttribute("autocomplete") !== "off") {
            el.setAttribute("autocomplete", "off");
        }
        return;
    }
    if (tag === "INPUT") {
        const type = String(el.getAttribute("type") || "text").toLowerCase();
        if (NON_TEXT_INPUT_TYPES.has(type)) return;
        const desired = type === "password" ? "one-time-code" : "off";
        if (el.getAttribute("autocomplete") !== desired) {
            el.setAttribute("autocomplete", desired);
        }
        el.setAttribute("autocorrect", "off");
        el.setAttribute("autocapitalize", "off");
        el.setAttribute("spellcheck", "false");
        return;
    }
    if (tag === "TEXTAREA") {
        if (el.getAttribute("autocomplete") !== "off") {
            el.setAttribute("autocomplete", "off");
        }
        if (!el.hasAttribute("spellcheck")) {
            el.setAttribute("spellcheck", "false");
        }
    }
}

export function applyAutofillGuard(root = document) {
    if (!root || typeof root.querySelectorAll !== "function") return;
    if (root instanceof Element) {
        applyAutofillGuardToElement(root);
    }
    root.querySelectorAll("form, input, textarea").forEach(applyAutofillGuardToElement);
}

let _autofillObserverInstalled = false;

export function installInputAutofillGuard(root = document) {
    applyAutofillGuard(root);
    if (_autofillObserverInstalled) return;
    _autofillObserverInstalled = true;

    const target = document.body || document.documentElement;
    if (target && typeof MutationObserver === "function") {
        const observer = new MutationObserver((mutations) => {
            for (const mut of mutations) {
                for (const node of mut.addedNodes) {
                    if (node instanceof Element) {
                        applyAutofillGuard(node);
                    }
                }
            }
        });
        observer.observe(target, { childList: true, subtree: true });
    }

    document.addEventListener(
        "focusin",
        (e) => {
            applyAutofillGuardToElement(e.target);
        },
        true
    );
}

