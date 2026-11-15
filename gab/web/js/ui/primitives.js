// GameAutomationBox (GAB) - 统一 UI 原语渲染函数 (确保全站组件样式与结构高度一致)

export function renderTagBadge(text, variant = "neutral", extraClass = "") {
    const cls = variant === "neutral" ? "tag" : `tag ${variant}`;
    return `<span class="${cls} ${extraClass}">${text}</span>`;
}

export function renderEmptyDashedBox(titleHtml, descHtml = "", actionHtml = "") {
    return `
    <div class="empty-dashed-box">
        <div style="font-size:13.5px; font-weight:600; color:var(--text-primary); margin-bottom:6px;">${titleHtml}</div>
        ${descHtml ? `<div class="text-muted-sm" style="margin-bottom:14px;">${descHtml}</div>` : ""}
        ${actionHtml}
    </div>`;
}

