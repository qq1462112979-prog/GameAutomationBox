import test from "node:test";
import assert from "node:assert/strict";

import {
    POST_ACTION_LABELS,
    buildGameIconUrl,
    buildGameIconUrlFromGame,
    buildToolIconUrl,
    buildToolIconVersion,
    classifyLogSeverity,
    escapeHtml,
    escapeRegex,
    fmtSecClock,
    formatScheduleCycleSummary,
    matchesTerminalFilter,
} from "../../gab/web/js/shared/formatters.js";

test("escapeHtml escapes dangerous HTML characters and handles nullish", () => {
    assert.equal(escapeHtml(null), "");
    assert.equal(escapeHtml(undefined), "");
    assert.equal(escapeHtml(`<script>"a"&'b'</script>`), "&lt;script&gt;&quot;a&quot;&amp;&#39;b&#39;&lt;/script&gt;");
});

test("escapeRegex escapes special regexp metacharacters", () => {
    const raw = "a+b*c?(d)[e]{f}^$|\\.";
    const re = new RegExp(`^${escapeRegex(raw)}$`);
    assert.ok(re.test(raw));
    assert.ok(!re.test("axb"));
});

test("fmtSecClock formats mm:ss and clamps negatives", () => {
    assert.equal(fmtSecClock(-10), "00:00");
    assert.equal(fmtSecClock(0), "00:00");
    assert.equal(fmtSecClock(65), "01:05");
    assert.equal(fmtSecClock(3661), "61:01");
});

test("buildGameIconUrl and buildToolIconUrl encode query parameters properly", () => {
    const gUrl = buildGameIconUrl("D:\\Game\\App.exe", "com.test.app", "D:\\Emu", 48, "v 1");
    assert.match(gUrl, /^\/api\/games\/icon\?/);
    const params = new URLSearchParams(gUrl.split("?")[1]);
    assert.equal(params.get("size"), "48");
    assert.equal(params.get("path"), "D:\\Game\\App.exe");
    assert.equal(params.get("package"), "com.test.app");
    assert.equal(params.get("emu_dir"), "D:\\Emu");
    assert.equal(params.get("v"), "v 1");

    assert.equal(buildToolIconUrl("t/1", 64, "k 2"), "/api/tools/t%2F1/icon?size=64&v=k%202");
    assert.equal(buildToolIconUrl("t1", 32, ""), "/api/tools/t1/icon?size=32");
});

test("buildToolIconVersion produces deterministic hash sensitive to game paths and revision", () => {
    assert.equal(buildToolIconVersion(null), "");
    const games = [{ id: "g1", game_exec_path: "D:\\g.exe", android_package: "", emulator_dir: "" }];
    const tool = { id: "t1", game_id: "g1", root_dir: "D:\\tool", cli_exec_path: "cli.exe", gui_exec_path: "", name: "Tool" };
    const v0 = buildToolIconVersion(tool, games, 0);
    const v1 = buildToolIconVersion(tool, games, 1);
    assert.ok(v0.endsWith("_0"));
    assert.ok(v1.endsWith("_1"));
    assert.notEqual(v0, v1);

    const changedGame = [{ id: "g1", game_exec_path: "D:\\g2.exe", android_package: "", emulator_dir: "" }];
    assert.notEqual(buildToolIconVersion(tool, changedGame, 0), v0);
});

test("formatScheduleCycleSummary formats daily, weekly, interval, monthly, once, and fallback modes", () => {
    assert.equal(formatScheduleCycleSummary(null), "");
    assert.equal(formatScheduleCycleSummary({ schedule_mode: "daily", daily_time: "05:00", weekdays: [0, 1, 2, 3, 4, 5, 6] }), "每天 05:00");
    assert.equal(formatScheduleCycleSummary({ schedule_mode: "daily", daily_time: "06:30", weekdays: [0, 2] }), "每周一/三 06:30");
    assert.equal(formatScheduleCycleSummary({ schedule_mode: "weekly", daily_time: "08:00", weekdays: [0, 1, 2, 3, 4] }), "工作日 08:00");
    assert.equal(formatScheduleCycleSummary({ schedule_mode: "weekly", daily_time: "09:00", weekdays: [5, 6] }), "周末 09:00");
    assert.equal(formatScheduleCycleSummary({ schedule_mode: "weekly", daily_time: "09:00", weekdays: [] }), "每周 (未选日期) 09:00");
    assert.equal(formatScheduleCycleSummary({ schedule_mode: "interval", interval_minutes: 120 }), "每 2 小时");
    assert.equal(
        formatScheduleCycleSummary({
            schedule_mode: "interval",
            interval_minutes: 45,
            interval_window_enabled: true,
            interval_window_start: "09:00",
            interval_window_end: "22:00",
        }),
        "每 45 分钟 (09:00–22:00)",
    );
    assert.equal(formatScheduleCycleSummary({ schedule_mode: "monthly", daily_time: "04:00", month_days: [1, 15], monthly_last_day: true }), "每月 1日/15日/月末 04:00");
    assert.equal(formatScheduleCycleSummary({ schedule_mode: "monthly", daily_time: "04:00", month_days: [1, 5, 10, 20] }), "每月 1日/5日/10日等4天 04:00");
    assert.equal(formatScheduleCycleSummary({ schedule_mode: "once", once_datetime: "" }), "单次待设时间");
    assert.equal(formatScheduleCycleSummary({ schedule_mode: "once", once_datetime: "2099-03-04T12:34:00" }), "单次 2099-03-04 12:34");
    assert.equal(POST_ACTION_LABELS.close_games, "关游戏与模拟器");
});

test("buildGameIconUrlFromGame, classifyLogSeverity and matchesTerminalFilter share PC/Mobile contracts", () => {
    assert.equal(buildGameIconUrlFromGame(null), "");
    assert.equal(buildGameIconUrlFromGame({ game_exec_path: "", android_package: "" }), "");
    const url = buildGameIconUrlFromGame({
        game_exec_path: "D:\\App.exe",
        android_package: "com.pkg",
        emulator_dir: "D:\\Emu",
    }, 64, "3");
    assert.match(url, /\/api\/games\/icon\?/);
    assert.match(url, /v=3/);

    assert.equal(classifyLogSeverity("[ERROR] traceback oops"), "err");
    assert.equal(classifyLogSeverity("任务执行失败，触发告警"), "err");
    assert.equal(classifyLogSeverity("Watchdog 等待响应中"), "warn");
    assert.equal(classifyLogSeverity("今日任务顺利完成"), "ok");
    assert.equal(classifyLogSeverity("[GAB系统] 已就绪"), "ok"); // "已就绪" matches ok before sys unless without ok word
    assert.equal(classifyLogSeverity("[GAB系统] 启动定时器"), "sys");
    assert.equal(classifyLogSeverity("plain info"), "");

    assert.equal(matchesTerminalFilter("anything", "all"), true);
    assert.equal(matchesTerminalFilter("[GAB系统] hello", "__gab__"), true);
    assert.equal(matchesTerminalFilter("[ToolA] hello", "__gab__"), false);
    assert.equal(matchesTerminalFilter("[ToolA] hello", "ToolA"), true);
});

