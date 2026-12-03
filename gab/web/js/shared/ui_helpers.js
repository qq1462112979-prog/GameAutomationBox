// GameAutomationBox (GAB) - PC 与移动端共享交互控制器

/**
 * 创建自动关机倒计时横幅控制器（双端复用：自动启停定时器、统一切换 .u-hidden）。
 */
export function createShutdownBannerController({
    bannerId,
    textId,
    getSeconds,
    setSeconds,
    onCancelPost,
    onCancelSuccess,
    onCancelError,
}) {
    let tickTimer = null;

    function stop() {
        if (tickTimer) {
            clearInterval(tickTimer);
            tickTimer = null;
        }
    }

    function render() {
        const banner = document.getElementById(bannerId);
        const txt = document.getElementById(textId);
        if (!banner || !txt) return;
        const rem = Math.max(0, Number(getSeconds() || 0));
        if (rem > 0) {
            banner.classList.remove("u-hidden");
            txt.textContent = `电脑将在 ${rem} 秒后自动关机`;
            if (!tickTimer) {
                tickTimer = setInterval(() => {
                    const cur = Math.max(0, Number(getSeconds() || 0));
                    if (cur > 0) {
                        setSeconds(Math.max(0, cur - 1));
                        render();
                    } else {
                        stop();
                    }
                }, 1000);
            }
        } else {
            banner.classList.add("u-hidden");
            stop();
        }
    }

    async function cancel() {
        try {
            const res = await onCancelPost();
            setSeconds(0);
            render();
            if (typeof onCancelSuccess === "function") {
                onCancelSuccess(res);
            }
        } catch (e) {
            if (typeof onCancelError === "function") {
                onCancelError(e);
            }
        }
    }

    return { render, cancel, stop };
}
