import test from "node:test";
import assert from "node:assert/strict";

import { buildKillProcessPayload, extractApiErrorMessage, requestJson } from "../../gab/web/js/shared/api_client.js";

test("extractApiErrorMessage handles strings, FastAPI validation arrays, objects, and fallback", () => {
    assert.equal(extractApiErrorMessage({ detail: "直接错误" }), "直接错误");
    assert.equal(
        extractApiErrorMessage({ detail: [{ msg: "字段必填" }, "额外错误"] }),
        "字段必填; 额外错误",
    );
    assert.equal(extractApiErrorMessage({ error: { message: "嵌套消息" } }), "嵌套消息");
    assert.equal(extractApiErrorMessage({}, "兜底错误"), "兜底错误");
});

test("requestJson sends JSON body, token header, and handles 401 and error payloads", async () => {
    const origFetch = globalThis.fetch;
    try {
        let captured = null;
        globalThis.fetch = async (url, opts) => {
            captured = { url, opts };
            return {
                ok: true,
                status: 200,
                json: async () => ({ status: "ok", value: 42 }),
            };
        };

        const okRes = await requestJson("/api/test", {
            method: "POST",
            body: { hello: "world" },
            token: "secret-tok",
        });
        assert.deepEqual(okRes, { status: "ok", value: 42 });
        assert.equal(captured.url, "/api/test");
        assert.equal(captured.opts.method, "POST");
        assert.equal(captured.opts.headers["X-GAB-Token"], "secret-tok");
        assert.equal(captured.opts.body, JSON.stringify({ hello: "world" }));

        let unauthorizedCalled = false;
        globalThis.fetch = async () => ({ ok: false, status: 401, statusText: "Unauthorized" });
        await assert.rejects(
            () =>
                requestJson("/api/protected", {
                    onUnauthorized: () => {
                        unauthorizedCalled = true;
                    },
                }),
            /需要访问口令认证/,
        );
        assert.equal(unauthorizedCalled, true);

        globalThis.fetch = async () => ({
            ok: false,
            status: 422,
            statusText: "Unprocessable Entity",
            json: async () => ({ detail: [{ msg: "端口范围非法" }] }),
        });
        await assert.rejects(() => requestJson("/api/bad"), /端口范围非法/);
    } finally {
        globalThis.fetch = origFetch;
    }
});

test("buildKillProcessPayload includes ADB fields only when both address and package are provided", () => {
    assert.deepEqual(
        buildKillProcessPayload({ pid: 123, name: "game.exe", adbAddress: "127.0.0.1:5555", androidPackage: "" }),
        { pid: 123, name: "game.exe" },
    );
    assert.deepEqual(
        buildKillProcessPayload({
            pid: 0,
            name: "com.game",
            adbAddress: "127.0.0.1:5555",
            androidPackage: "com.game",
            emuDir: "D:\\Emu",
        }),
        {
            pid: 0,
            name: "com.game",
            adb_address: "127.0.0.1:5555",
            android_package: "com.game",
            emu_dir: "D:\\Emu",
        },
    );
});

