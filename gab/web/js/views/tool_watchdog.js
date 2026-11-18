// 脚本卡片级看门狗规则摘要与交互联动控制
import { appState } from '../core/state.js';
import { getEffectiveGamePolicyMeta } from './tools_cockpit.js';

export function buildEffectiveRuleSummary(tool, game) {
    const meta = getEffectiveGamePolicyMeta(game);
    const wd = tool.watchdog || {};
    const wdOn = wd.enabled !== false;
    const retries = Number(wd.max_retries ?? 1);
    const retryAct = wd.on_retry_game_action || "keep_game";
    const queueAct = wd.on_stuck_policy === "retry_task" ? "terminate_and_next" : (wd.on_stuck_policy || "terminate_and_next");

    const preTxt = meta.preStart ? "拉起游戏" : "沿用现场";
    const succMap = { close_all: "全关游戏", close_game_only: "仅关客户端", keep_alive: "保持游戏" };
    const failMap = { kill_all: "全杀游戏", keep_alive: "保持现场" };
    const qMap = { terminate_and_next: "继续下一步", abort_queue: "中止序列", ignore: "仅告警忽略" };

    if (!wdOn) {
        return `启动: ${preTxt} → 无看门狗 → 成功: ${succMap[meta.postSuccess] || "全关"}`;
    }
    if (queueAct === "ignore") {
        return `启动: ${preTxt} → 卡死(${wd.max_duration_minutes || 45}m/${wd.log_idle_minutes || 10}m): 仅告警不强杀`;
    }
    const retryTxt = retries > 0
        ? `重试${retries}次(${retryAct === "restart_game" ? "重启游戏+脚本" : "保游戏重跑脚本"})`
        : "不重试";
    return `启动: ${preTxt} → 异常: ${retryTxt} → 最终: 成功[${succMap[meta.postSuccess]}] / 失败[${failMap[meta.postFail]}, ${qMap[queueAct]}]`;
}

export function onWatchdogMasterToggle(toolId) {
    const chk = document.getElementById(`tool_wd_enabled_${toolId}`);
    const box = document.getElementById(`wd_sections_${toolId}`);
    const hint = document.getElementById(`wd_master_hint_${toolId}`);
    if (!chk || !box) return;
    if (chk.checked) {
        box.classList.remove("is-disabled");
        if (hint) hint.textContent = "全天候守护运行中";
    } else {
        box.classList.add("is-disabled");
        if (hint) hint.textContent = "已停用，脚本不受限运行";
    }
    refreshToolSummaryLive(toolId);
}

export function onWatchdogMonGameToggle(toolId) {
    const chk = document.getElementById(`tool_wd_mon_game_${toolId}`);
    const wrapLiveness = document.getElementById(`wrap_wd_liveness_${toolId}`);
    const wrapExitDone = document.getElementById(`wrap_wd_game_exit_done_${toolId}`);
    const inputGrace = document.getElementById(`tool_wd_restart_grace_${toolId}`);
    const chkExitDone = document.getElementById(`tool_wd_game_exit_done_${toolId}`);
    if (!chk) return;
    const enabled = chk.checked;
    if (wrapLiveness) {
        wrapLiveness.style.opacity = enabled ? "" : "0.38";
        wrapLiveness.style.pointerEvents = enabled ? "" : "none";
    }
    if (wrapExitDone) {
        wrapExitDone.style.opacity = enabled ? "" : "0.38";
        wrapExitDone.style.pointerEvents = enabled ? "" : "none";
    }
    if (inputGrace) inputGrace.disabled = !enabled;
    if (chkExitDone) chkExitDone.disabled = !enabled;
}

export function onWatchdogRetriesChange(toolId) {
    const retriesEl = document.getElementById(`tool_wd_retries_${toolId}`);
    const envGroup = document.getElementById(`group_wd_retry_game_${toolId}`);
    const hintEl = document.getElementById(`hint_wd_retry_${toolId}`);
    if (!retriesEl || !envGroup) return;
    const r = parseInt(retriesEl.value || "0", 10);
    if (r > 0) {
        envGroup.classList.remove("is-disabled");
        if (hintEl) {
            hintEl.textContent = "生效中";
            hintEl.style.color = "#10b981";
        }
    } else {
        envGroup.classList.add("is-disabled");
        if (hintEl) {
            hintEl.textContent = "重试=0时不生效";
            hintEl.style.color = "#64748b";
        }
    }
}

export function onWatchdogLogEvToggle(toolId) {
    const chk = document.getElementById(`tool_wd_log_ev_${toolId}`);
    const wrapSemantic = document.getElementById(`wrap_wd_semantic_${toolId}`);
    const wrapMode = document.getElementById(`wrap_wd_semantic_mode_${toolId}`);
    const inputKws = document.getElementById(`tool_wd_blocked_kws_${toolId}`);
    if (!chk) return;
    const enabled = chk.checked;
    if (wrapSemantic) {
        wrapSemantic.style.opacity = enabled ? "" : "0.35";
        wrapSemantic.style.pointerEvents = enabled ? "" : "none";
    }
    if (wrapMode) {
        wrapMode.style.opacity = enabled ? "" : "0.35";
        wrapMode.style.pointerEvents = enabled ? "" : "none";
    }
    if (inputKws) inputKws.disabled = !enabled;
}

export function refreshToolSummaryLive(toolId) {
    const tool = (appState.config.tools || []).find(t => t.id === toolId);
    const el = document.getElementById(`tool_rule_summary_${toolId}`);
    if (!tool || !el) return;
    const activeGame = (appState.config.games || []).find(g => g.id === tool.game_id) || null;
    const cloned = JSON.parse(JSON.stringify(tool));
    cloned.watchdog = cloned.watchdog || {};
    const wdEnEl = document.getElementById(`tool_wd_enabled_${toolId}`);
    const wdEnabled = wdEnEl ? wdEnEl.checked : true;
    cloned.watchdog.enabled = wdEnabled;
    const wdMax = parseInt(document.getElementById(`tool_wd_max_${toolId}`)?.value || "45", 10);
    const wdIdle = parseInt(document.getElementById(`tool_wd_idle_${toolId}`)?.value || "10", 10);
    const wdRetries = parseInt(document.getElementById(`tool_wd_retries_${toolId}`)?.value || "0", 10);
    cloned.watchdog.max_duration_minutes = wdMax;
    cloned.watchdog.log_idle_minutes = wdIdle;
    cloned.watchdog.max_retries = wdRetries;
    cloned.watchdog.on_retry_game_action = document.getElementById(`group_wd_retry_game_${toolId}`)?.getAttribute("data-val") || "keep_game";
    cloned.watchdog.on_stuck_policy = document.getElementById(`group_wd_policy_${toolId}`)?.getAttribute("data-val") || "terminate_and_next";
    
    // 同步更新看门狗徽章与提示
    const badgeEl = document.getElementById(`wd_badge_${toolId}`);
    if (badgeEl) {
        if (wdEnabled) {
            badgeEl.className = "tag tag-active";
            badgeEl.textContent = `${wdMax}m/${wdIdle}m · 重试${wdRetries}次`;
        } else {
            badgeEl.className = "tag";
            badgeEl.textContent = "未启用";
        }
    }
    const hintEl = document.getElementById(`wd_master_hint_${toolId}`);
    if (hintEl) {
        hintEl.textContent = wdEnabled ? "全天候守护运行中" : "已停用，脚本不受限运行";
    }

    const span = el.querySelector("span");
    if (span) span.textContent = buildEffectiveRuleSummary(cloned, activeGame);
}
