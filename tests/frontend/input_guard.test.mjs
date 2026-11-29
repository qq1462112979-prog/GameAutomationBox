import test from "node:test";
import assert from "node:assert/strict";

import { applyAutofillGuard, applyAutofillGuardToElement } from "../../gab/web/js/shared/input_guard.js";

class FakeElement {
    constructor(tagName, attrs = {}) {
        this.tagName = tagName.toUpperCase();
        this.attrs = new Map(Object.entries(attrs));
    }
    getAttribute(name) {
        return this.attrs.has(name) ? this.attrs.get(name) : null;
    }
    setAttribute(name, val) {
        this.attrs.set(name, String(val));
    }
    hasAttribute(name) {
        return this.attrs.has(name);
    }
}

test("applyAutofillGuardToElement configures FORM, text INPUT, password INPUT, TEXTAREA, and skips checkbox", () => {
    const origElement = globalThis.Element;
    try {
        globalThis.Element = FakeElement;

        const form = new FakeElement("form");
        applyAutofillGuardToElement(form);
        assert.equal(form.getAttribute("autocomplete"), "off");

        const textInput = new FakeElement("input", { type: "text" });
        applyAutofillGuardToElement(textInput);
        assert.equal(textInput.getAttribute("autocomplete"), "off");
        assert.equal(textInput.getAttribute("spellcheck"), "false");

        const passInput = new FakeElement("input", { type: "password" });
        applyAutofillGuardToElement(passInput);
        assert.equal(passInput.getAttribute("autocomplete"), "one-time-code");

        const checkInput = new FakeElement("input", { type: "checkbox" });
        applyAutofillGuardToElement(checkInput);
        assert.equal(checkInput.getAttribute("autocomplete"), null);

        const textarea = new FakeElement("textarea");
        applyAutofillGuardToElement(textarea);
        assert.equal(textarea.getAttribute("autocomplete"), "off");
        assert.equal(textarea.getAttribute("spellcheck"), "false");

        const root = {
            querySelectorAll(selector) {
                assert.equal(selector, "form, input, textarea");
                return [new FakeElement("input")];
            },
        };
        applyAutofillGuard(root);
    } finally {
        globalThis.Element = origElement;
    }
});

