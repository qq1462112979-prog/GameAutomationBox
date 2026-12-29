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

function seedIsolatedData(tmpRoot) {
    const dataDir = path.join(tmpRoot, "data");
    const logsDir = path.join(dataDir, "logs");
    const groupADir = path.join(tmpRoot, "mock_tools", "group_alpha");
    const groupBDir = path.join(tmpRoot, "mock_tools", "group_beta");

    fs.mkdirSync(logsDir, { recursive: true });
    fs.mkdirSync(groupADir, { recursive: true });
    fs.mkdirSync(groupBDir, { recursive: true });
    fs.writeFileSync(path.join(groupADir, "runner_a.exe"), "stub", "utf-8");
    fs.writeFileSync(path.join(groupBDir, "runner_b.exe"), "stub", "utf-8");

    const largeLogPath = path.join(logsDir, "20261225_120000_run_large_e2e.log");
    const logLines = [];
    for (let i = 1; i <= 3600; i += 1) {
        logLines.push(
            `[2026-12-25 12:${String(Math.floor(i / 60) % 60).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}] [INFO] E2E-LOG-LINE-${String(i).padStart(5, "0")} Optical Lens v3.0 verification payload stream ok status=0\n`,
        );
    }
    const largeLogContent = logLines.join("");
    assert.ok(
        Buffer.byteLength(largeLogContent, "utf-8") > 320 * 1024,
        "Seeded large log must exceed 300KB to trigger 256KB tail truncation",
    );
    fs.writeFileSync(largeLogPath, largeLogContent, "utf-8");

    const config = {
        host: "127.0.0.1",
        port: 8765,
        games: [
            {
                id: "game_e2e_alpha",
                name: "测试游戏 Alpha",
                platform: "pc",
                icon_key: "generic",
                game_exec_path: "",
                emulator_dir: "",
                emulator_index: 0,
                android_package: "",
                adb_address: "",
                game_process_names: ["AlphaTestGame.exe"],
                process_policy: "standard",
                policy_custom_config: {},
                enabled: true,
            },
        ],
        tools: [
            {
                id: "proc_alpha_1",
                game_id: "game_e2e_alpha",
                name: "工具组Alpha-日常清体力",
                game_name: "测试游戏 Alpha",
                adapter_id: "generic",
                root_dir: groupADir,
                cli_exec_path: path.join(groupADir, "runner_a.exe"),
                cli_args: "--daily",
                gui_exec_path: "",
                gui_args: "",
                enabled: true,
            },
            {
                id: "proc_alpha_2",
                game_id: "game_e2e_alpha",
                name: "工具组Alpha-活动周常",
                game_name: "测试游戏 Alpha",
                adapter_id: "generic",
                root_dir: groupADir,
                cli_exec_path: path.join(groupADir, "runner_a.exe"),
                cli_args: "--weekly",
                gui_exec_path: "",
                gui_args: "",
                enabled: true,
            },
            {
                id: "proc_beta_1",
                game_id: "game_e2e_alpha",
                name: "工具组Beta-模态验证",
                game_name: "测试游戏 Alpha",
                adapter_id: "generic",
                root_dir: groupBDir,
                cli_exec_path: path.join(groupBDir, "runner_b.exe"),
                cli_args: "--verify",
                gui_exec_path: "",
                gui_args: "",
                enabled: true,
            },
        ],
        queues: [
            {
                id: "queue_daily_main",
                name: "日常集中执行序列 (Pipeline)",
                steps: [
                    {
                        step_id: "step_1",
                        tool_id: "proc_alpha_1",
                        wait_after_seconds: 5,
                    },
                    {
                        step_id: "step_2",
                        tool_id: "proc_alpha_2",
                        wait_after_seconds: 5,
                    },
                    {
                        step_id: "step_3",
                        tool_id: "proc_beta_1",
                        wait_after_seconds: 5,
                    },
                ],
                post_action: "none",
                action_condition: "on_success",
            },
        ],
        schedules: [
            {
                id: "sched_e2e_1",
                name: "每日清晨巡检",
                enabled: true,
                target_type: "queue",
                target_id: "queue_daily_main",
                schedule_mode: "daily",
                daily_time: "04:30",
                post_action: "none",
                action_condition: "always",
                sync_to_windows: false,
            },
            {
                id: "sched_e2e_2",
                name: "晚间周常补跑",
                enabled: false,
                target_type: "tool",
                target_id: "proc_beta_1",
                schedule_mode: "daily",
                daily_time: "21:00",
                post_action: "none",
                action_condition: "always",
                sync_to_windows: false,
            },
        ],
        settings: {
            confirm_before_delete: true,
            check_updates_on_startup: false,
        },
    };
    fs.writeFileSync(path.join(dataDir, "gab_config.json"), JSON.stringify(config, null, 2), "utf-8");

    const history = [
        {
            run_id: "run_large_e2e",
            tool_id: "proc_beta_1",
            tool_name: "工具组Beta-模态验证",
            start_time: "2026-12-25 12:00:00",
            end_time: "2026-12-25 12:03:15",
            duration_seconds: 195,
            status: "completed",
            exit_code: 0,
            command_line: "runner_b.exe --verify --verbose --full-trace --log-level=debug",
            log_file: largeLogPath,
        },
    ];
    for (let i = 2; i <= 16; i += 1) {
        history.push({
            run_id: `run_hist_${String(i).padStart(2, "0")}`,
            tool_id: i % 2 === 0 ? "proc_alpha_1" : "proc_beta_1",
            tool_name: i % 2 === 0 ? "工具组Alpha-日常清体力" : "工具组Beta-模态验证",
            start_time: `2026-12-25 11:${String(60 - i).padStart(2, "0")}:00`,
            end_time: `2026-12-25 11:${String(60 - i).padStart(2, "0")}:42`,
            duration_seconds: 42 + i,
            status: i === 5 ? "failed" : "completed",
            exit_code: i === 5 ? 1 : 0,
            command_line: `runner.exe --task=batch_${i} --profile=default --extra-flags=true`,
            log_file: largeLogPath,
        });
    }
    fs.writeFileSync(path.join(dataDir, "run_history.json"), JSON.stringify(history, null, 2), "utf-8");

    return { groupADir, groupBDir, largeLogPath };
}

function isExpectedBenign404Url(url) {
    return (
        /\/api\/(?:tools\/[^/?#]+\/icon|games\/icon)(?:\?|$)/i.test(url || "") ||
        /\/favicon\.ico(?:\?|$)/i.test(url || "")
    );
}

function attachErrorCollectors(page) {
    const pageErrors = [];
    const consoleErrors = [];
    const unexpectedHttpErrors = [];
    page.on("pageerror", (err) => pageErrors.push(`pageerror: ${err.message}`));
    page.on("response", (res) => {
        const status = res.status();
        const url = res.url();
        if (status >= 400 && !(status === 404 && isExpectedBenign404Url(url))) {
            unexpectedHttpErrors.push(`HTTP ${status} ${res.request().method()} ${url}`);
        }
    });
    page.on("console", (msg) => {
        if (msg.type() === "error") {
            const locUrl = msg.location()?.url || "";
            const text = msg.text();
            if (text.includes("404 (Not Found)") && isExpectedBenign404Url(locUrl)) {
                return;
            }
            consoleErrors.push(`console.error [${locUrl || "page"}]: ${text}`);
        }
    });
    return { pageErrors, consoleErrors, unexpectedHttpErrors };
}

async function waitForDesktopOnline(page) {
    await page.waitForSelector("#optical-viewport", { state: "visible" });
    await page.waitForFunction(() => {
        const topbar = document.querySelector('[data-testid="gab-topbar"]');
        return topbar?.getAttribute("data-connection-state") === "connected";
    }, { timeout: 15000 });
}

suite("GAB Optical Lens v3.0 Rewrite Real-Browser E2E Acceptance", () => {
    let tmpRoot = "";
    let screenshotDir = "";
    let baseUrl = "";
    let serverProc = null;
    let browser = null;
    let serverStderr = "";

    before(async () => {
        tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "gab-e2e-rewrite-"));
        screenshotDir = process.env.GAB_E2E_SCREENSHOT_DIR
            ? path.resolve(process.env.GAB_E2E_SCREENSHOT_DIR)
            : path.join(tmpRoot, "screenshots");
        fs.mkdirSync(screenshotDir, { recursive: true });

        seedIsolatedData(tmpRoot);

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

    test("1. P0 Real-Click Deletion Flows: process card & managed tool group delete via ConfirmProvider", { timeout: 35000 }, async () => {
        const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
        const page = await context.newPage();
        const { pageErrors, consoleErrors, unexpectedHttpErrors } = attachErrorCollectors(page);

        await page.goto(`${baseUrl}/`, { waitUntil: "domcontentloaded" });
        await waitForDesktopOnline(page);

        // Navigate to Tools Workspace
        await page.locator('[data-testid="gab-topbar"] nav[aria-label="主导航"] button', { hasText: "脚本库" }).click();
        await page.waitForSelector('[data-testid="view-tools"]', { state: "visible" });

        // Ensure Group A with both sibling processes is visible
        const proc2DeleteBtn = page.locator('button[aria-label="删除流程 工具组Alpha-活动周常"]');
        await proc2DeleteBtn.waitFor({ state: "visible" });
        await page.locator('button[aria-label="删除流程 工具组Alpha-日常清体力"]').waitFor({ state: "visible" });

        // Real Playwright click on Delete Process
        await proc2DeleteBtn.click();

        const confirmDialog = page.locator('[role="alertdialog"].optical-dialog[data-open="true"]');
        await confirmDialog.waitFor({ state: "visible" });
        const dialogStyle = await confirmDialog.evaluate((el) => {
            const cs = window.getComputedStyle(el);
            const layer = el.closest(".optical-dialog-layer");
            const layerCs = layer ? window.getComputedStyle(layer) : null;
            return {
                pointerEvents: cs.pointerEvents,
                opacity: cs.opacity,
                layerPointerEvents: layerCs?.pointerEvents ?? "",
            };
        });
        assert.equal(dialogStyle.pointerEvents, "auto", "Confirm dialog must have pointer-events: auto");

        // Real Playwright click on Confirm button (must NOT pass through to backdrop!)
        const deleteProcRespPromise = page.waitForResponse(
            (res) => res.url().includes("/api/processes/proc_alpha_2") && res.request().method() === "DELETE",
        );
        await confirmDialog.locator("button", { hasText: "删除流程" }).click();
        const deleteProcResp = await deleteProcRespPromise;
        assert.equal(deleteProcResp.status(), 200, "DELETE /api/processes/proc_alpha_2 must return 200");

        await confirmDialog.waitFor({ state: "detached" });
        await proc2DeleteBtn.waitFor({ state: "detached" });

        // Verify backend API state updated
        const stateAfterProc = await (await fetch(`${baseUrl}/api/state`)).json();
        const procIdsAfterProc = (stateAfterProc.config?.processes || []).map((p) => p.id);
        assert.ok(!procIdsAfterProc.includes("proc_alpha_2"), "proc_alpha_2 should be removed from /api/state processes");
        assert.ok(procIdsAfterProc.includes("proc_alpha_1"), "sibling proc_alpha_1 must remain");

        // Real Playwright click on Delete Tool for Group A
        const groupACard = page.locator('article[aria-label*="group_alpha"], article:has(button[aria-label="删除流程 工具组Alpha-日常清体力"])').first();
        await groupACard.waitFor({ state: "visible" });
        const deleteGroupBtn = groupACard.locator('button[title="删除工具"]');
        await deleteGroupBtn.click();

        await confirmDialog.waitFor({ state: "visible" });
        assert.ok((await confirmDialog.textContent())?.includes("删除工具"), "Tool delete confirm title must appear");

        const deleteToolRespPromise = page.waitForResponse(
            (res) => res.url().includes("/api/tools/") && res.request().method() === "DELETE",
        );
        await confirmDialog.locator("button", { hasText: "删除工具" }).click();
        const deleteToolResp = await deleteToolRespPromise;
        assert.equal(deleteToolResp.status(), 200, "DELETE /api/tools/{tool_id} must return 200");
        const deleteToolBody = await deleteToolResp.json();
        assert.equal(deleteToolBody.success, true, "DELETE /api/tools/{tool_id} must report success=true");

        await confirmDialog.waitFor({ state: "detached" });
        await page.locator('button[aria-label="删除流程 工具组Alpha-日常清体力"]').waitFor({ state: "detached" });

        const stateAfterGroup = await (await fetch(`${baseUrl}/api/state`)).json();
        const procIdsAfterGroup = (stateAfterGroup.config?.processes || []).map((p) => p.id);
        assert.ok(!procIdsAfterGroup.includes("proc_alpha_1"), "Group A process must be deleted with its tool");
        assert.ok(procIdsAfterGroup.includes("proc_beta_1"), "Unrelated Group B process must remain intact");

        assert.deepEqual(pageErrors, [], `Deletion flow page errors:\n${pageErrors.join("\n")}`);
        assert.deepEqual(consoleErrors, [], `Deletion flow console errors:\n${consoleErrors.join("\n")}`);
        assert.deepEqual(unexpectedHttpErrors, [], `Deletion flow HTTP errors:\n${unexpectedHttpErrors.join("\n")}`);
        await context.close();
    });

    test("2. P0 Modal Layout, Scrolling & Nested Stacking (GameModal + ToolSettingsModal + Confirm)", { timeout: 35000 }, async () => {
        const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
        const page = await context.newPage();
        const { pageErrors, consoleErrors, unexpectedHttpErrors } = attachErrorCollectors(page);

        await page.goto(`${baseUrl}/`, { waitUntil: "domcontentloaded" });
        await waitForDesktopOnline(page);
        await page.locator('[data-testid="gab-topbar"] nav[aria-label="主导航"] button', { hasText: "脚本库" }).click();
        await page.waitForSelector('[data-testid="view-tools"]', { state: "visible" });

        // --- Part A: GameModal inline editor layout & scrolling ---
        await page.locator('[data-testid="view-tools"] button[aria-label="编辑游戏"]').click();
        const inlineEditor = page.locator('[data-game-inline-editor="true"][data-open="true"]');
        await inlineEditor.waitFor({ state: "visible" });
        await page.waitForFunction(() => {
            const el = document.querySelector('[data-game-inline-editor="true"][data-open="true"]');
            return el?.getAttribute("data-settled") === "true";
        }, { timeout: 5000 });
        const gameRegion = inlineEditor.locator('[role="region"][aria-label="编辑游戏条目"]');
        await gameRegion.waitFor({ state: "visible" });

        const inlineBox = await inlineEditor.boundingBox();
        assert.ok(inlineBox, "Game inline editor must have a layout bounding box");
        assert.ok(
            inlineBox.x >= 0 && inlineBox.x + inlineBox.width <= 1280,
            `Game inline editor must fit 1280px viewport width, got left=${inlineBox.x}, right=${inlineBox.x + inlineBox.width}`,
        );

        const inlineOverlayState = await page.evaluate(() => ({
            dialogCount: document.querySelectorAll('[role="dialog"].optical-dialog, [role="alertdialog"].optical-dialog').length,
            vpOverlayOpen: document.getElementById("optical-viewport")?.getAttribute("data-overlay-open"),
        }));
        assert.equal(inlineOverlayState.dialogCount, 0, "Existing-game editor must render inline rather than as a modal dialog");
        assert.equal(inlineOverlayState.vpOverlayOpen, null, "Inline game editor must not lock the DOF viewport");

        const gameNameInput = gameRegion.locator('input[aria-label="游戏名称 (name)"]');
        await gameNameInput.waitFor({ state: "visible" });
        assert.equal(await gameNameInput.inputValue(), "测试游戏 Alpha", "Inline game editor must hydrate the active game fields");

        // Wheel over the inline editor must scroll its dedicated body container while keeping VerticalAnchorNav + footer docked
        const gameEditorBody = gameRegion.locator('[data-testid="game-editor-scroll-body"]');
        await gameEditorBody.waitFor({ state: "visible" });
        await gameEditorBody.evaluate((el) => {
            el.scrollTop = 0;
        });
        await page.waitForTimeout(100);
        const beforeGameWheel = await gameEditorBody.evaluate((el) => el.scrollTop);
        const bodyBox = await gameEditorBody.boundingBox();
        assert.ok(bodyBox, "Inline game editor scroll body must have a bounding box");
        await page.mouse.move(
            bodyBox.x + bodyBox.width / 2,
            Math.max(80, Math.min(700, bodyBox.y + 80)),
        );
        await page.mouse.wheel(0, 360);
        await page.waitForTimeout(200);
        const afterGameWheel = await gameEditorBody.evaluate((el) => el.scrollTop);
        assert.ok(
            afterGameWheel > beforeGameWheel,
            `Wheel over inline game editor must scroll dedicated body (before=${beforeGameWheel}, after=${afterGameWheel})`,
        );

        const inlineFooter = inlineEditor.locator("footer");
        await inlineFooter.scrollIntoViewIfNeeded();
        const gameCollapseBtn = inlineFooter.locator("button", { hasText: "收起编辑" });
        const gameDeleteBtn = inlineFooter.locator("button", { hasText: "删除游戏" });
        const collapseBox = await gameCollapseBtn.boundingBox();
        const deleteBox = await gameDeleteBtn.boundingBox();
        assert.ok(
            collapseBox && collapseBox.y >= 0 && collapseBox.y + collapseBox.height <= 800,
            "Game inline editor collapse button must remain visible inside viewport after scrolling",
        );
        assert.ok(
            deleteBox && deleteBox.y >= 0 && deleteBox.y + deleteBox.height <= 800,
            "Game inline editor delete button must remain visible inside viewport after scrolling",
        );
        await gameCollapseBtn.click();
        await inlineEditor.waitFor({ state: "detached" });

        // --- Part B: ToolSettingsModal + Nested Confirm Stacking ---
        const groupBCard = page.locator('article:has(button[aria-label="删除流程 工具组Beta-模态验证"])').first();
        await groupBCard.waitFor({ state: "visible" });
        await groupBCard.locator('button[aria-label="工具设置"]').click();

        const settingsDialog = page.locator('[role="dialog"].optical-dialog[data-open="true"]');
        await settingsDialog.waitFor({ state: "visible" });
        const settingsBox = await settingsDialog.boundingBox();
        assert.ok(settingsBox, "ToolSettingsModal must have bounding box");
        assert.ok(
            settingsBox.y >= 0 && settingsBox.y + settingsBox.height <= 800,
            `ToolSettingsModal must fit 800px height, got top=${settingsBox.y}, bottom=${settingsBox.y + settingsBox.height}`,
        );

        const settingsCloseBtn = settingsDialog.locator('button[aria-label="关闭对话框"]');
        const settingsDeleteBtn = settingsDialog.locator("button", { hasText: "删除工具" });
        const sSaveBox = await settingsCloseBtn.boundingBox();
        const sDelBox = await settingsDeleteBtn.boundingBox();
        assert.ok(sSaveBox && sSaveBox.y + sSaveBox.height <= 800, "ToolSettingsModal close button must be visible inside viewport");
        assert.ok(sDelBox && sDelBox.y + sDelBox.height <= 800, "ToolSettingsModal delete button must be visible inside viewport");

        // Trigger nested confirm dialog from inside ToolSettingsModal
        await settingsDeleteBtn.click();
        const nestedConfirm = page.locator('[role="alertdialog"].optical-dialog[data-open="true"]');
        await nestedConfirm.waitFor({ state: "visible" });

        const stackInfo = await page.evaluate(() => {
            const parentLayer = document.querySelector('[role="dialog"].optical-dialog[data-open="true"]')?.closest(".optical-dialog-layer");
            const childLayer = document.querySelector('[role="alertdialog"].optical-dialog[data-open="true"]')?.closest(".optical-dialog-layer");
            const vp = document.getElementById("optical-viewport");
            return {
                parentZ: parentLayer ? Number(window.getComputedStyle(parentLayer).zIndex) : NaN,
                childZ: childLayer ? Number(window.getComputedStyle(childLayer).zIndex) : NaN,
                vpOverlayOpen: vp?.getAttribute("data-overlay-open"),
            };
        });
        assert.ok(
            Number.isFinite(stackInfo.parentZ) && Number.isFinite(stackInfo.childZ) && stackInfo.childZ > stackInfo.parentZ,
            `Nested confirm z-index (${stackInfo.childZ}) must be strictly greater than parent modal (${stackInfo.parentZ})`,
        );
        assert.equal(stackInfo.vpOverlayOpen, "true", "#optical-viewport DOF lock must be active while nested dialogs are open");

        // Cancel nested confirm -> parent modal MUST remain open, interactive, and DOF lock intact
        await nestedConfirm.locator("button", { hasText: "取消" }).click();
        await nestedConfirm.waitFor({ state: "detached" });
        await settingsDialog.waitFor({ state: "visible" });

        const postCancelState = await page.evaluate(() => ({
            vpOverlayOpen: document.getElementById("optical-viewport")?.getAttribute("data-overlay-open"),
            rootOverlayOpen: document.documentElement.getAttribute("data-overlay-open"),
        }));
        assert.equal(postCancelState.vpOverlayOpen, "true", "Ref-counted DOF lock on #optical-viewport must remain active after closing nested confirm");
        assert.equal(postCancelState.rootOverlayOpen, "true", "Ref-counted DOF lock on <html> must remain active after closing nested confirm");

        // Verify parent modal is still interactive (focus input & close)
        const firstInput = settingsDialog.locator("input").first();
        await firstInput.click();
        const focusedInsideParent = await firstInput.evaluate((el) => document.activeElement === el);
        assert.equal(focusedInsideParent, true, "Parent ToolSettingsModal input must remain interactive after nested confirm cancel");

        await settingsDialog.locator('button[aria-label="关闭对话框"]').click();
        await settingsDialog.waitFor({ state: "detached" });

        const afterAllClosed = await page.evaluate(() => ({
            vpOverlayOpen: document.getElementById("optical-viewport")?.getAttribute("data-overlay-open"),
            rootOverlayOpen: document.documentElement.getAttribute("data-overlay-open"),
        }));
        assert.equal(afterAllClosed.vpOverlayOpen, null, "DOF lock on #optical-viewport must release once all modals close");
        assert.equal(afterAllClosed.rootOverlayOpen, null, "DOF lock on <html> must release once all modals close");

        assert.deepEqual(pageErrors, [], `Modal suite page errors:\n${pageErrors.join("\n")}`);
        assert.deepEqual(consoleErrors, [], `Modal suite console errors:\n${consoleErrors.join("\n")}`);
        assert.deepEqual(unexpectedHttpErrors, [], `Modal suite HTTP errors:\n${unexpectedHttpErrors.join("\n")}`);
        await context.close();
    });

    test("3. P0 Run History Wheel-Scroll Non-Hijacking, History Drawer Truncation & Diagnostics Rail", { timeout: 35000 }, async () => {
        const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
        const page = await context.newPage();
        const { pageErrors, consoleErrors, unexpectedHttpErrors } = attachErrorCollectors(page);

        await page.goto(`${baseUrl}/`, { waitUntil: "domcontentloaded" });
        await waitForDesktopOnline(page);
        await page.waitForSelector('[data-testid="view-dashboard"]', { state: "visible" });

        const historySection = page.locator('section[aria-label="运行历史记录"]');
        const historyRows = historySection.locator("tbody tr");
        await historyRows.first().waitFor({ state: "visible" });
        assert.ok((await historyRows.count()) >= 10, "Seeded run history rows must render on Dashboard");

        // Ensure main scroll container overflows vertically and position table in viewport with ample room to scroll down
        const mainScroll = page.locator("main.gab-workspace-main");
        const initialMetrics = await mainScroll.evaluate((el) => ({
            scrollHeight: el.scrollHeight,
            clientHeight: el.clientHeight,
            scrollTop: el.scrollTop,
        }));
        assert.ok(
            initialMetrics.scrollHeight > initialMetrics.clientHeight + 150,
            `Dashboard main container must overflow vertically (${initialMetrics.scrollHeight} vs ${initialMetrics.clientHeight})`,
        );

        const tableEl = historySection.locator("table.optical-table");
        const tableBoxInitial = await tableEl.boundingBox();
        assert.ok(tableBoxInitial, "Run History table must be rendered");

        // If table starts near/below the viewport bottom, scroll just enough so its top rows are visible while leaving plenty of scroll room below
        if (tableBoxInitial.y > 520) {
            await mainScroll.evaluate((el, targetOffset) => {
                el.scrollTop = Math.max(0, Math.min(targetOffset, el.scrollHeight - el.clientHeight - 300));
            }, Math.max(0, tableBoxInitial.y - 260));
            await page.waitForTimeout(100);
        }

        const beforeWheel = await mainScroll.evaluate((el) => ({
            scrollTop: el.scrollTop,
            remaining: el.scrollHeight - el.clientHeight - el.scrollTop,
        }));
        assert.ok(beforeWheel.remaining >= 150, `Expected remaining vertical scroll room >= 150px, got ${beforeWheel.remaining}px`);

        // Move real mouse directly over a visible cell inside the Run History table's horizontal scroll wrapper
        const hoverRowBox = await historyRows.first().boundingBox();
        assert.ok(hoverRowBox, "First run history row must be visible inside viewport for wheel test");
        const hoverX = hoverRowBox.x + Math.min(180, hoverRowBox.width / 2);
        const hoverY = Math.min(760, Math.max(80, hoverRowBox.y + hoverRowBox.height / 2));

        await page.mouse.move(hoverX, hoverY);
        await page.mouse.wheel(0, 400);
        await page.waitForTimeout(250);

        const afterWheelScrollTop = await mainScroll.evaluate((el) => el.scrollTop);
        assert.ok(
            afterWheelScrollTop > beforeWheel.scrollTop + 40,
            `Vertical wheel over Run History table must scroll main container (before=${beforeWheel.scrollTop}, after=${afterWheelScrollTop})`,
        );

        // Click first history row (run_large_e2e) -> HistoryLogDrawer opens with >256KB truncation banner
        const firstRow = historyRows.first();
        await firstRow.scrollIntoViewIfNeeded();
        await firstRow.click();

        const drawer = page.locator('.optical-drawer[data-open="true"]');
        await drawer.waitFor({ state: "visible" });
        await page.waitForFunction(() => {
            const el = document.querySelector('.optical-drawer[data-open="true"]');
            if (!el) return false;
            const rect = el.getBoundingClientRect();
            if (rect.left < 0 || rect.right > window.innerWidth + 1) return false;
            const style = window.getComputedStyle(el);
            const matrix = new DOMMatrixReadOnly(style.transform);
            return Math.abs(matrix.m41) < 0.5;
        }, { timeout: 5000 });
        const truncBanner = drawer.locator('[role="status"]', { hasText: "日志过大，仅展示末尾" });
        await truncBanner.waitFor({ state: "visible", timeout: 10000 });

        // Verify log content scrolls cleanly inside drawer (target the inner log viewport containing direct <pre>)
        const logViewport = drawer.locator("div.overflow-y-auto:has(> pre)").first();
        await logViewport.waitFor({ state: "visible" });
        const drawerScrollMetrics = await logViewport.evaluate((el) => ({
            scrollHeight: el.scrollHeight,
            clientHeight: el.clientHeight,
            scrollTop: el.scrollTop,
        }));
        assert.ok(
            drawerScrollMetrics.scrollHeight > drawerScrollMetrics.clientHeight,
            `HistoryLogDrawer log viewport must overflow vertically (${drawerScrollMetrics.scrollHeight} <= ${drawerScrollMetrics.clientHeight})`,
        );
        const lvBox = await logViewport.boundingBox();
        assert.ok(lvBox, "Log viewport must have bounding box");
        await page.mouse.move(lvBox.x + lvBox.width / 2, lvBox.y + lvBox.height / 2);
        await page.mouse.wheel(0, 450);
        await page.waitForTimeout(150);
        const drawerScrollAfter = await logViewport.evaluate((el) => el.scrollTop);
        assert.ok(
            drawerScrollAfter > drawerScrollMetrics.scrollTop,
            `HistoryLogDrawer log viewport must scroll cleanly on wheel (before=${drawerScrollMetrics.scrollTop}, after=${drawerScrollAfter})`,
        );

        await drawer.locator("button", { hasText: "关闭" }).click();
        await drawer.waitFor({ state: "detached" });

        // Diagnostics Rail: single-stream sections render and scroll smoothly + verify /api/system/game-processes speed
        const rail = page.locator('aside[aria-label="右侧诊断与监控"]');
        await rail.waitFor({ state: "visible" });
        await rail.locator('[data-rail-section="cockpit"]').waitFor({ state: "visible" });
        const railSections = rail.locator("[data-rail-section]");
        const railSectionIds = ["cockpit", "processes", "terminal", "diagnostics"];
        assert.equal(
            await railSections.count(),
            railSectionIds.length,
            "Diagnostics rail must expose all 4 single-stream sections (cockpit/processes/terminal/diagnostics)",
        );
        for (const sectionId of railSectionIds) {
            const section = rail.locator(`[data-rail-section="${sectionId}"]`);
            await section.waitFor({ state: "attached" });
            await section.scrollIntoViewIfNeeded();
            const sectionVisible = await section.evaluate((el) => {
                const rect = el.getBoundingClientRect();
                return rect.width > 0 && rect.height > 0;
            });
            assert.ok(sectionVisible, `Rail section ${sectionId} must render with non-zero layout`);
        }
        const railTerminalInput = rail.locator('[data-rail-section="terminal"] input[aria-label="交互指令"]');
        await railTerminalInput.scrollIntoViewIfNeeded();
        await railTerminalInput.waitFor({ state: "visible" });

        const t0 = Date.now();
        const procRes = await fetch(`${baseUrl}/api/system/game-processes`);
        const procElapsed = Date.now() - t0;
        assert.equal(procRes.status, 200, "/api/system/game-processes must return HTTP 200");
        assert.ok(procElapsed < 5000, `/api/system/game-processes should respond rapidly, took ${procElapsed}ms`);

        assert.deepEqual(pageErrors, [], `Dashboard/Drawer/Rail page errors:\n${pageErrors.join("\n")}`);
        assert.deepEqual(consoleErrors, [], `Dashboard/Drawer/Rail console errors:\n${consoleErrors.join("\n")}`);
        assert.deepEqual(unexpectedHttpErrors, [], `Dashboard/Drawer/Rail HTTP errors:\n${unexpectedHttpErrors.join("\n")}`);
        await context.close();
    });

    test("4. All 4 Upstream Optical Lens Themes + Focus Verification + 1280x800 Screenshots", { timeout: 35000 }, async () => {
        const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
        const page = await context.newPage();
        const { pageErrors, consoleErrors, unexpectedHttpErrors } = attachErrorCollectors(page);

        await page.goto(`${baseUrl}/`, { waitUntil: "domcontentloaded" });
        await waitForDesktopOnline(page);

        await page.locator('[data-testid="gab-topbar"] nav[aria-label="主导航"] button', { hasText: "全局设置" }).click();
        await page.waitForSelector('[data-testid="appearance-section"]', { state: "visible" });

        const themes = [
            { value: "oled", label: "OLED 纯黑" },
            { value: "white", label: "Optical White" },
            { value: "deep-cyan", label: "Deep Cyan" },
            { value: "eclipse-red", label: "Eclipse Red" },
        ];

        const mainScroll = page.locator("main.gab-workspace-main");
        const sampleInput = page.locator('[data-testid="preferences-section"] input[type="number"]').first();
        await sampleInput.waitFor({ state: "attached" });

        for (const theme of themes) {
            const radio = page.locator(`[data-testid="appearance-section"] button[role="radio"][aria-label="${theme.label}"]`);
            await radio.scrollIntoViewIfNeeded();
            await radio.click();
            assert.equal(await radio.getAttribute("aria-checked"), "true", `Theme radio ${theme.value} must be checked`);

            const appliedTheme = await page.evaluate(() => document.documentElement.getAttribute("data-theme"));
            assert.equal(appliedTheme, theme.value, `html[data-theme] must update to ${theme.value}`);

            // Focus visibility check on valid OpticalInput (clean prism focus beam, NOT danger red)
            await sampleInput.scrollIntoViewIfNeeded();
            await sampleInput.focus();
            await page.waitForTimeout(200);
            const focusCheck = await sampleInput.evaluate((el) => {
                const wrapper = el.closest(".optical-prism.prism-focus-within");
                const rootCs = window.getComputedStyle(document.documentElement);
                const dangerColor = rootCs.getPropertyValue("--opt-status-danger").trim();
                // Resolve danger color to computed rgb for accurate comparison
                const probe = document.createElement("span");
                probe.style.color = "var(--opt-status-danger)";
                document.body.appendChild(probe);
                const resolvedDanger = window.getComputedStyle(probe).color;
                probe.remove();
                const pseudo = wrapper ? window.getComputedStyle(wrapper, "::after") : null;
                return {
                    isFocused: document.activeElement === el,
                    hasFocusWrapper: Boolean(wrapper),
                    wrapperInvalid: wrapper?.getAttribute("data-invalid") ?? null,
                    afterVisibility: pseudo?.visibility ?? "",
                    afterOpacity: pseudo?.opacity ?? "",
                    afterBackgroundImage: pseudo?.backgroundImage ?? "",
                    afterBackgroundColor: pseudo?.backgroundColor ?? "",
                    dangerColor,
                    resolvedDanger,
                };
            });
            assert.equal(focusCheck.isFocused, true, `Input should be focused in ${theme.value} theme`);
            assert.equal(focusCheck.hasFocusWrapper, true, `Focused input must sit inside .optical-prism.prism-focus-within in ${theme.value} theme`);
            assert.equal(focusCheck.wrapperInvalid, "false", `Valid focused input wrapper must not be marked invalid in ${theme.value} theme`);
            assert.equal(focusCheck.afterVisibility, "visible", `Focused OpticalInput in ${theme.value} must show its prism focus beam`);
            assert.ok(
                Number(focusCheck.afterOpacity) > 0,
                `Focused OpticalInput focus beam opacity must be > 0 in ${theme.value} (got ${focusCheck.afterOpacity})`,
            );
            assert.ok(
                !focusCheck.afterBackgroundColor.includes(focusCheck.resolvedDanger) &&
                    !focusCheck.afterBackgroundImage.includes(focusCheck.resolvedDanger),
                `Valid focused OpticalInput in ${theme.value} must NOT show danger red rim (${focusCheck.afterBackgroundColor} / ${focusCheck.afterBackgroundImage} vs ${focusCheck.resolvedDanger})`,
            );

            // Reset focus & scroll top so all 4 full-window screenshots show the exact same clean frame
            await sampleInput.blur();
            await mainScroll.evaluate((el) => {
                el.scrollTop = 0;
            });
            await page.waitForTimeout(200);

            const shotPath = path.join(screenshotDir, `theme_${theme.value}.png`);
            await page.screenshot({ path: shotPath, fullPage: false });
            assert.ok(fs.existsSync(shotPath) && fs.statSync(shotPath).size > 1024, `Screenshot ${shotPath} must be non-empty`);
        }

        assert.deepEqual(pageErrors, [], `4-Theme suite page errors:\n${pageErrors.join("\n")}`);
        assert.deepEqual(consoleErrors, [], `4-Theme suite console errors:\n${consoleErrors.join("\n")}`);
        assert.deepEqual(unexpectedHttpErrors, [], `4-Theme suite HTTP errors:\n${unexpectedHttpErrors.join("\n")}`);
        await context.close();
    });

    test("5. P1 Mobile PWA (/m) Fixed Bottom Nav Stays Anchored Outside #optical-viewport Under Modal & Drawer", { timeout: 30000 }, async () => {
        const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
        const page = await context.newPage();
        const { pageErrors, consoleErrors, unexpectedHttpErrors } = attachErrorCollectors(page);

        await page.goto(`${baseUrl}/m`, { waitUntil: "domcontentloaded" });
        await page.waitForSelector('[data-testid="mobile-bottom-nav"]', { state: "visible" });
        await page.waitForFunction(() => {
            const badge = document.querySelector('[data-testid="mobile-conn-status"]');
            const txt = badge?.textContent || "";
            return txt.includes("实时已连接") || txt.includes("轮询");
        }, { timeout: 15000 });

        const navCheck = await page.evaluate(() => {
            const vp = document.getElementById("optical-viewport");
            const nav = document.querySelector('[data-testid="mobile-bottom-nav"]');
            if (!vp || !nav) return null;
            const cs = window.getComputedStyle(nav);
            const rect = nav.getBoundingClientRect();
            return {
                insideViewport: vp.contains(nav),
                position: cs.position,
                bottom: rect.bottom,
                height: rect.height,
            };
        });
        assert.ok(navCheck, "Mobile viewport and bottom nav must both exist");
        assert.equal(navCheck.insideViewport, false, "Docked mobile bottom nav MUST sit outside #optical-viewport");
        assert.ok(
            navCheck.position === "fixed" || navCheck.position === "absolute",
            `Mobile bottom nav must use fixed/absolute docking, got ${navCheck.position}`,
        );
        assert.ok(Math.abs(navCheck.bottom - 844) <= 2, `Mobile bottom nav must anchor at viewport bottom (844), got ${navCheck.bottom}`);

        // Switch to Monitor page and open ConfirmProvider modal via emergency kill button -> verify nav stays anchored under DOF
        await page.locator('[data-testid="mobile-bottom-nav"] button', { hasText: "监控" }).click();
        await page.waitForSelector('[data-testid="mobile-page-monitor"]', { state: "visible" });
        await page.locator('[data-testid="mobile-monitor-processes"] button', { hasText: "一键清理" }).click();
        const mobileConfirm = page.locator('[role="alertdialog"].optical-dialog[data-open="true"]');
        await mobileConfirm.waitFor({ state: "visible" });
        await page.waitForTimeout(250);

        const navDuringModal = await page.evaluate(() => {
            const vp = document.getElementById("optical-viewport");
            const nav = document.querySelector('[data-testid="mobile-bottom-nav"]');
            const rect = nav?.getBoundingClientRect();
            return {
                vpOverlayOpen: vp?.getAttribute("data-overlay-open"),
                bottom: rect?.bottom ?? -1,
                height: rect?.height ?? -1,
            };
        });
        assert.equal(navDuringModal.vpOverlayOpen, "true", "DOF lock must be active while mobile modal is open");
        assert.ok(
            Math.abs(navDuringModal.bottom - 844) <= 2,
            `Mobile bottom nav must remain anchored at bottom=844 when modal opens, got ${navDuringModal.bottom}`,
        );
        assert.ok(
            Math.abs(navDuringModal.height - navCheck.height) <= 2,
            `Mobile bottom nav must not distort/scale when modal opens (${navDuringModal.height} vs ${navCheck.height})`,
        );

        await mobileConfirm.locator("button", { hasText: "取消" }).click();
        await mobileConfirm.waitFor({ state: "detached" });

        // Switch to History page and open full-page history detail -> verify slide-in detail renders and closes cleanly
        await page.locator('[data-testid="mobile-bottom-nav"] button', { hasText: "历史" }).click();
        await page.waitForSelector('[data-testid="mobile-page-history"]', { state: "visible" });
        await page.locator('[data-testid="mobile-history-list"] button[role="listitem"]').first().click();

        const mobileDetail = page.locator('[data-testid="mobile-history-detail"]');
        await mobileDetail.waitFor({ state: "visible" });
        await page.waitForTimeout(250);

        await mobileDetail.locator('button[aria-label="返回执行记录"]').click();
        await mobileDetail.waitFor({ state: "detached" });

        const navAfterDetail = await page.evaluate(() => {
            const nav = document.querySelector('[data-testid="mobile-bottom-nav"]');
            const rect = nav?.getBoundingClientRect();
            return { bottom: rect?.bottom ?? -1 };
        });
        assert.ok(
            Math.abs(navAfterDetail.bottom - 844) <= 2,
            `Mobile bottom nav must remain anchored at bottom=844 after detail closes, got ${navAfterDetail.bottom}`,
        );

        assert.deepEqual(pageErrors, [], `Mobile PWA page errors:\n${pageErrors.join("\n")}`);
        assert.deepEqual(consoleErrors, [], `Mobile PWA console errors:\n${consoleErrors.join("\n")}`);
        assert.deepEqual(unexpectedHttpErrors, [], `Mobile PWA HTTP errors:\n${unexpectedHttpErrors.join("\n")}`);
        await context.close();
    });
});
