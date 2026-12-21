// GameAutomationBox (GAB) - PC 与移动端共享 WebSocket / HTTP 轮询自动降级通道

export function buildWebSocketUrl(token = "") {
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    const qs = token ? `?token=${encodeURIComponent(token)}` : "";
    return `${proto}//${location.host}/ws${qs}`;
}

export function createRealtimeSync(config) {
    let ws = null;
    let wsFailCount = 0;
    let wsReconnectTimer = null;
    let pollTimer = null;
    let pollEpoch = 0;
    let pollInFlight = false;

    function stopPoll() {
        if (pollTimer) {
            clearInterval(pollTimer);
            pollTimer = null;
        }
        pollEpoch += 1;
        pollInFlight = false;
    }

    function startPollFallback() {
        if (pollTimer) return;
        if (typeof config.onFallbackStart === "function") {
            config.onFallbackStart();
        }
        pollEpoch += 1;
        const epoch = pollEpoch;
        pollInFlight = false;
        const pollMs = Number(config.pollMs || 3000);
        pollTimer = setInterval(async () => {
            if (pollInFlight) return;
            pollInFlight = true;
            try {
                const data = await config.fetchPollData();
                if (epoch !== pollEpoch || !pollTimer) return;
                if (typeof config.onPollData === "function") {
                    config.onPollData(data);
                }
            } catch (e) {
                if (epoch !== pollEpoch || !pollTimer) return;
                if (typeof config.onPollError === "function") {
                    config.onPollError(e);
                }
            } finally {
                if (epoch === pollEpoch) {
                    pollInFlight = false;
                }
            }
        }, pollMs);
    }

    function connect() {
        if (config.stopReconnectWhenPolling && pollTimer) {
            return;
        }
        if (wsReconnectTimer) {
            clearTimeout(wsReconnectTimer);
            wsReconnectTimer = null;
        }
        if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
            return;
        }

        const tok = typeof config.getToken === "function" ? (config.getToken() || "") : "";
        try {
            ws = new WebSocket(buildWebSocketUrl(tok));
        } catch (e) {
            startPollFallback();
            return;
        }

        ws.onopen = () => {
            wsFailCount = 0;
            if (!config.keepPollWhenConnected) {
                stopPoll();
            }
            if (typeof config.onOpen === "function") {
                config.onOpen();
            }
        };

        ws.onclose = (ev) => {
            ws = null;
            if (ev && ev.code === 4401 && typeof config.onAuthExpired === "function") {
                config.onAuthExpired();
                return;
            }
            wsFailCount += 1;
            if (wsFailCount >= 2) {
                startPollFallback();
                if (config.stopReconnectWhenPolling) {
                    return;
                }
            } else if (typeof config.onReconnecting === "function") {
                config.onReconnecting();
            }
            if (!wsReconnectTimer) {
                wsReconnectTimer = setTimeout(() => {
                    wsReconnectTimer = null;
                    connect();
                }, 2500);
            }
        };

        ws.onmessage = (evt) => {
            try {
                const msg = JSON.parse(evt.data);
                if (typeof config.onMessage === "function") {
                    config.onMessage(msg);
                }
            } catch (e) {}
        };
    }

    function disconnect() {
        wsFailCount = 0;
        if (wsReconnectTimer) {
            clearTimeout(wsReconnectTimer);
            wsReconnectTimer = null;
        }
        if (ws) {
            ws.onopen = null;
            ws.onclose = null;
            ws.onmessage = null;
            ws.onerror = null;
            try {
                ws.close();
            } catch (e) {}
            ws = null;
        }
        stopPoll();
    }

    return {
        connect,
        disconnect,
        startPollFallback,
    };
}
