import { after, before, suite, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..", "..");

function getFreePort() {
    return new Promise((resolve, reject) => {
        const srv = net.createServer();
        srv.unref();
        srv.on("error", reject);
        srv.listen(0, "127.0.0.1", () => {
            const addr = srv.address();
            const port = typeof addr === "object" && addr ? addr.port : 0;
            srv.close(() => resolve(port));
        });
    });
}

function resolvePythonExecutable() {
    if (process.env.GAB_E2E_PYTHON) return process.env.GAB_E2E_PYTHON;
    const candidates = process.platform === "win32" ? ["py", "python"] : ["python3", "python"];
    for (const cmd of candidates) {
        const probe = spawnSync(cmd, ["--version"], { stdio: "ignore" });
        if (probe.status === 0) return cmd;
    }
    throw new Error("未找到可用的 Python 解释器用于启动 E2E 测试服务");
}

async function waitForServerReady(baseUrl, timeoutMs = 20000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        try {
            const res = await fetch(`${baseUrl}/api/state`);
            if (res.ok) return;
        } catch {
            // 服务尚未就绪，继续轮询
        }
        await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error(`等待测试后端就绪超时 (${timeoutMs}ms): ${baseUrl}`);
}

async function launchBrowser() {
    const bundledPath = chromium.executablePath();
    if (bundledPath && fs.existsSync(bundledPath)) {
        return await chromium.launch({ headless: true });
    }
    if (process.platform === "win32") {
        return await chromium.launch({ channel: "msedge", headless: true });
    }
    throw new Error("未检测到 Playwright Chromium 或可用系统浏览器，请先运行 npx playwright install chromium");
}

function stopChildProcessTree(child) {
    if (!child || child.exitCode !== null) return;
    if (process.platform === "win32" && child.pid) {
        spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    } else {
        child.kill("SIGKILL");
    }
}

suite("GAB Frontend E2E Smoke", () => {
    let tmpRoot = "";
    let baseUrl = "";
    let serverProc = null;
    let browser = null;
    let serverStderr = "";

    before(async () => {
        tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "gab-e2e-"));
        const port = await getFreePort();
        baseUrl = `http://127.0.0.1:${port}`;
        const pyExe = resolvePythonExecutable();

        serverProc = spawn(
            pyExe,
            [path.join(REPO_ROOT, "tests", "e2e", "run_e2e_server.py"), "--port", String(port), "--data-root", tmpRoot],
            { cwd: REPO_ROOT, stdio: ["ignore", "pipe", "pipe"] },
        );
        serverProc.stderr.on("data", (chunk) => {
            serverStderr += chunk.toString("utf-8");
        });

        await waitForServerReady(baseUrl);
        browser = await launchBrowser();
    });

    after(async () => {
        if (browser) await browser.close();
        stopChildProcessTree(serverProc);
        if (tmpRoot) fs.rmSync(tmpRoot, { recursive: true, force: true });
    });

    test("PC console loads without errors and completes game, adapter, schedule, and modal flows", { timeout: 30000 }, async () => {
        const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
        const page = await context.newPage();
        const errors = [];
        const unexpectedHttpErrors = [];
        const isExpectedIconFallbackUrl = (url) =>
            /\/api\/games\/icon\b/.test(url) || /\/api\/tools\/[^/]+\/icon\b/.test(url);

        page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
        page.on("response", (resp) => {
            if (resp.status() >= 400 && !isExpectedIconFallbackUrl(resp.url())) {
                unexpectedHttpErrors.push(`${resp.status()} ${resp.url()}`);
            }
        });
        page.on("console", (msg) => {
            if (msg.type() === "error") {
                const locUrl = msg.location()?.url || "";
                if (isExpectedIconFallbackUrl(locUrl) && msg.text().includes("404 (Not Found)")) {
                    return;
                }
                errors.push(`console.error: ${msg.text()} (${locUrl})`);
            }
        });

        await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
        await page.waitForFunction(() => {
            const el = document.getElementById("wsStatusText");
            return Boolean(el && el.textContent && el.textContent.includes("服务在线"));
        });

        // 1. 打开「脚本库」并验证新建游戏弹窗 + renderGabSelectHtml 下拉交互
        await page.click('.nav-item[data-view="tools"]');
        await page.waitForSelector("#view-tools.active");
        await page.click('#view-tools button:has-text("新建游戏")');
        await page.waitForSelector("#gameModal.open");

        await page.click("#modalGamePlatform .gab-select-trigger");
        await page.waitForSelector("#gabSelectPortalMenu.open");
        await page.click('#gabSelectPortalMenu .gab-select-option[data-opt-val="pc"]');
        assert.equal(await page.getAttribute("#modalGamePlatform", "data-val"), "pc");

        await page.fill("#modalGameName", "E2E测试游戏");
        await page.fill("#modalGameExecPath", "C:\\Windows\\notepad.exe");
        await page.click('#gameModal button:has-text("保存游戏")');
        await page.waitForFunction(() => !document.getElementById("gameModal")?.classList.contains("open"));
        await page.waitForSelector('#gameTabsContainer :text("E2E测试游戏")');

        // 2. 打开「适配器中心」并验证列表渲染、Tab 切换与关闭
        await page.click('#view-tools button:has-text("适配器中心")');
        await page.waitForSelector("#adapterCenterModal.open");
        await page.waitForFunction(() => {
            const count = Number(document.getElementById("adapterCountSpan")?.textContent || "0");
            return count >= 3;
        });
        await page.click("#atab_editor");
        await page.waitForSelector("#atab_editor.active");
        await page.waitForSelector("#apane_editor", { state: "visible" });
        await page.click("#atab_test");
        await page.waitForSelector("#atab_test.active");
        await page.waitForSelector("#apane_test", { state: "visible" });
        await page.click('#adapterCenterModal button[title="关闭"]');
        await page.waitForFunction(() => !document.getElementById("adapterCenterModal")?.classList.contains("open"));

        // 3. 切换回「任务序列」，新增定时计划并验证 flow_picker 与远程入口弹窗
        await page.click('.nav-item[data-view="dashboard"]');
        await page.waitForSelector("#view-dashboard.active");
        await page.click('#card_schedules button:has-text("新增计划")');
        await page.waitForSelector("#sched_target_0 .flow-picker-seg-game");
        await page.click("#sched_target_0 .flow-picker-seg-game");
        await page.waitForSelector("#gabFlowPickerPortalMenu.open");
        await page.keyboard.press("Escape");

        await page.click("#btnRemotePortalTop");
        await page.waitForSelector("#remotePortalModal.open");
        await page.click('#remotePortalModal button[title="关闭"]');
        await page.waitForFunction(() => !document.getElementById("remotePortalModal")?.classList.contains("open"));

        assert.deepEqual(
            [...errors, ...unexpectedHttpErrors],
            [],
            `PC 控制台出现未预期前端/接口错误:\n${[...errors, ...unexpectedHttpErrors].join("\n")}\nServer stderr:\n${serverStderr}`,
        );
        await context.close();
    });

    test("Mobile PWA (/m) renders cleanly and switches tabs without errors", { timeout: 30000 }, async () => {
        const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
        const page = await context.newPage();
        const errors = [];
        const unexpectedHttpErrors = [];
        const isExpectedIconFallbackUrl = (url) =>
            /\/api\/games\/icon\b/.test(url) || /\/api\/tools\/[^/]+\/icon\b/.test(url);

        page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
        page.on("response", (resp) => {
            if (resp.status() >= 400 && !isExpectedIconFallbackUrl(resp.url())) {
                unexpectedHttpErrors.push(`${resp.status()} ${resp.url()}`);
            }
        });
        page.on("console", (msg) => {
            if (msg.type() === "error") {
                const locUrl = msg.location()?.url || "";
                if (isExpectedIconFallbackUrl(locUrl) && msg.text().includes("404 (Not Found)")) {
                    return;
                }
                errors.push(`console.error: ${msg.text()} (${locUrl})`);
            }
        });

        await page.goto(`${baseUrl}/m`, { waitUntil: "domcontentloaded" });
        await page.waitForFunction(() => {
            const badge = document.getElementById("mConnText");
            const txt = badge?.textContent || "";
            return txt.includes("WS 实时") || txt.includes("HTTP 轮询");
        });

        for (const tab of ["processes", "terminal", "schedules", "overview"]) {
            await page.click(`.m-nav-btn[data-mpage="${tab}"]`);
            await page.waitForSelector(`#mpage-${tab}.active`);
        }

        assert.deepEqual(errors, [], `移动端 /m 出现未预期前端错误:\n${errors.join("\n")}`);
        await context.close();
    });

    test("WebSocket failures fall back to HTTP /api/events/poll automatically", { timeout: 30000 }, async () => {
        const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
        const page = await context.newPage();

        await page.routeWebSocket(/\/ws/, (ws) => {
            ws.close({ code: 1006, reason: "simulated drop" });
        });

        let pollHits = 0;
        page.on("request", (req) => {
            if (req.url().includes("/api/events/poll")) {
                pollHits += 1;
            }
        });

        await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
        await page.waitForFunction(
            () => document.getElementById("wsStatusText")?.textContent?.trim() === "服务在线 (轮询)",
            { timeout: 15000 },
        );
        assert.ok(pollHits >= 1, `期望触发至少 1 次 /api/events/poll 降级轮询，实际为 ${pollHits}`);
        await context.close();
    });
});
