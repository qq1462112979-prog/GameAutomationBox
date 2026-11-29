import test from "node:test";
import assert from "node:assert/strict";

import { buildWebSocketUrl, createRealtimeSync } from "../../gab/web/js/shared/realtime_sync.js";

test("buildWebSocketUrl constructs ws/wss URLs with optional token", () => {
    const origLocation = globalThis.location;
    try {
        globalThis.location = { protocol: "http:", host: "127.0.0.1:8765" };
        assert.equal(buildWebSocketUrl(), "ws://127.0.0.1:8765/ws");
        assert.equal(buildWebSocketUrl("a b"), "ws://127.0.0.1:8765/ws?token=a%20b");

        globalThis.location = { protocol: "https:", host: "gab.example.com" };
        assert.equal(buildWebSocketUrl("tok"), "wss://gab.example.com/ws?token=tok");
    } finally {
        globalThis.location = origLocation;
    }
});

test("createRealtimeSync handles messages, 4401 auth expiration, and polling fallback after 2 closes", async () => {
    const origLocation = globalThis.location;
    const origWebSocket = globalThis.WebSocket;
    const origSetTimeout = globalThis.setTimeout;
    const origClearTimeout = globalThis.clearTimeout;
    const origSetInterval = globalThis.setInterval;
    const origClearInterval = globalThis.clearInterval;

    const sockets = [];
    const scheduledTimeouts = [];
    const scheduledIntervals = [];

    class FakeWebSocket {
        static CONNECTING = 0;
        static OPEN = 1;
        static CLOSED = 3;
        constructor(url) {
            this.url = url;
            this.readyState = FakeWebSocket.CONNECTING;
            this.closed = false;
            sockets.push(this);
        }
        close() {
            this.closed = true;
            this.readyState = FakeWebSocket.CLOSED;
        }
    }

    try {
        globalThis.location = { protocol: "http:", host: "127.0.0.1:8765" };
        globalThis.WebSocket = FakeWebSocket;
        globalThis.setTimeout = (fn) => {
            const handle = { fn, cleared: false };
            scheduledTimeouts.push(handle);
            return handle;
        };
        globalThis.clearTimeout = (handle) => {
            if (handle) handle.cleared = true;
        };
        globalThis.setInterval = (fn) => {
            const handle = { fn, cleared: false };
            scheduledIntervals.push(handle);
            return handle;
        };
        globalThis.clearInterval = (handle) => {
            if (handle) handle.cleared = true;
        };

        const events = [];
        const sync = createRealtimeSync({
            getToken: () => "tok123",
            pollMs: 1000,
            stopReconnectWhenPolling: true,
            onOpen: () => events.push("open"),
            onMessage: (msg) => events.push(["msg", msg]),
            onReconnecting: () => events.push("reconnecting"),
            onFallbackStart: () => events.push("fallback"),
            onAuthExpired: () => events.push("auth_expired"),
            fetchPollData: async () => ({ ok: true }),
            onPollData: (data) => events.push(["poll", data]),
        });

        // 1. Open and receive JSON message
        sync.connect();
        assert.equal(sockets.length, 1);
        assert.equal(sockets[0].url, "ws://127.0.0.1:8765/ws?token=tok123");
        sockets[0].readyState = FakeWebSocket.OPEN;
        sockets[0].onopen();
        sockets[0].onmessage({ data: JSON.stringify({ type: "ping", n: 1 }) });
        assert.deepEqual(events, ["open", ["msg", { type: "ping", n: 1 }]]);

        // 2. First close triggers reconnecting state; second close triggers polling fallback
        sockets[0].onclose({ code: 1006 });
        assert.ok(events.includes("reconnecting"));
        assert.equal(scheduledTimeouts.length, 1);
        scheduledTimeouts[0].fn();
        assert.equal(sockets.length, 2);

        sockets[1].onclose({ code: 1006 });
        assert.ok(events.includes("fallback"));
        assert.equal(scheduledIntervals.length, 1);

        // Execute one poll cycle
        await scheduledIntervals[0].fn();
        assert.deepEqual(events.at(-1), ["poll", { ok: true }]);

        // 3. Disconnect cleans up interval
        sync.disconnect();
        assert.equal(scheduledIntervals[0].cleared, true);

        // 4. 4401 triggers onAuthExpired without polling fallback
        const authEvents = [];
        const authSync = createRealtimeSync({
            onAuthExpired: () => authEvents.push("expired"),
            onFallbackStart: () => authEvents.push("fallback"),
        });
        authSync.connect();
        sockets.at(-1).onclose({ code: 4401 });
        assert.deepEqual(authEvents, ["expired"]);
    } finally {
        globalThis.location = origLocation;
        globalThis.WebSocket = origWebSocket;
        globalThis.setTimeout = origSetTimeout;
        globalThis.clearTimeout = origClearTimeout;
        globalThis.setInterval = origSetInterval;
        globalThis.clearInterval = origClearInterval;
    }
});

