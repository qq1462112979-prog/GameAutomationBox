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

    test("PC Console (/) renders Optical Lens shell, switches all nav views, and has diagnostics rail", { timeout: 30000 }, async () => {
        const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
        const page = await context.newPage();
        const pageErrors = [];
        page.on("pageerror", (err) => pageErrors.push(`pageerror: ${err.message}`));

        await page.goto(`${baseUrl}/`, { waitUntil: "domcontentloaded" });
        await page.waitForSelector("#optical-viewport", { state: "visible" });
        await page.waitForSelector('aside[aria-label="右侧诊断与监控"]', { state: "visible" });
        await page.waitForFunction(() => {
            const topbar = document.querySelector('[data-testid="gab-topbar"]');
            return topbar?.getAttribute("data-connection-state") === "connected";
        }, { timeout: 15000 });
        const onlineStatusVisible = await page.evaluate(() => {
            const topbar = document.querySelector('[data-testid="gab-topbar"]');
            return Boolean(topbar?.querySelector('[role="status"]'));
        });
        assert.equal(onlineStatusVisible, false, "Online TopBar intentionally hides [role=status]");

        const nav = page.locator('[data-testid="gab-topbar"] nav[aria-label="主导航"]');
        const views = [
            { label: "任务序列", testId: "view-dashboard" },
            { label: "脚本库", testId: "view-tools" },
            { label: "WebUI", testId: "view-webui" },
            { label: "全局设置", testId: "view-settings" },
        ];
        for (const view of views) {
            await nav.locator("button", { hasText: view.label }).click();
            await page.waitForSelector(`[data-testid="${view.testId}"]`, { state: "visible" });
        }

        assert.deepEqual(pageErrors, [], `PC 控制台出现未捕获页面错误:\n${pageErrors.join("\n")}`);
        await context.close();
    });

    test("Mobile PWA (/m) connects and switches all mobile pages without page errors", { timeout: 30000 }, async () => {
        const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
        const page = await context.newPage();
        const pageErrors = [];
        page.on("pageerror", (err) => pageErrors.push(`pageerror: ${err.message}`));

        await page.goto(`${baseUrl}/m`, { waitUntil: "domcontentloaded" });
        await page.waitForSelector('[data-testid="mobile-conn-status"]', { state: "visible" });
        await page.waitForFunction(() => {
            const badge = document.querySelector('[data-testid="mobile-conn-status"]');
            const txt = badge?.textContent || "";
            return txt.includes("实时已连接") || txt.includes("轮询");
        }, { timeout: 15000 });

        const mobileNav = page.locator('[data-testid="mobile-bottom-nav"]');
        const mobileTabs = [
            { tab: "library", label: "脚本库" },
            { tab: "monitor", label: "监控" },
            { tab: "history", label: "历史" },
            { tab: "inbox", label: "通知" },
            { tab: "overview", label: "总览" },
        ];
        for (const item of mobileTabs) {
            await mobileNav.locator("button", { hasText: item.label }).click();
            await page.waitForSelector(`[data-testid="mobile-page-${item.tab}"]`, { state: "visible" });
        }

        assert.deepEqual(pageErrors, [], `移动端 /m 出现未捕获页面错误:\n${pageErrors.join("\n")}`);
        await context.close();
    });

    test("PC Console falls back to HTTP polling when WebSocket drops", { timeout: 30000 }, async () => {
        const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
        const page = await context.newPage();
        const pageErrors = [];
        page.on("pageerror", (err) => pageErrors.push(`pageerror: ${err.message}`));

        await page.routeWebSocket(/\/ws/, (ws) => {
            ws.close({ code: 1006, reason: "simulated drop" });
        });

        let pollHits = 0;
        page.on("request", (req) => {
            if (req.url().includes("/api/events/poll")) {
                pollHits += 1;
            }
        });

        await page.goto(`${baseUrl}/`, { waitUntil: "domcontentloaded" });
        await page.waitForFunction(() => {
            const topbar = document.querySelector('[data-testid="gab-topbar"]');
            const status = topbar?.querySelector('[role="status"]');
            return (
                topbar?.getAttribute("data-connection-state") === "polling" &&
                (status?.textContent || "").includes("轮询")
            );
        }, { timeout: 15000 });
        assert.ok(pollHits >= 1, `期望触发至少 1 次 /api/events/poll 降级轮询，实际为 ${pollHits}`);

        await page.click('[data-testid="gab-topbar"] nav[aria-label="主导航"] button:has-text("脚本库")');
        await page.waitForSelector('[data-testid="view-tools"]', { state: "visible" });
        assert.deepEqual(pageErrors, [], `WS 降级轮询期间出现未捕获页面错误:\n${pageErrors.join("\n")}`);
        await context.close();
    });

    test("Legacy fallback (/legacy) remains reachable", { timeout: 15000 }, async () => {
        const res = await fetch(`${baseUrl}/legacy`);
        assert.equal(res.status, 200);
        assert.match(res.headers.get("content-type") || "", /text\/html/i);
        const html = await res.text();
        assert.ok(html.length > 0, "Legacy /legacy 页面内容不应为空");
    });
});
