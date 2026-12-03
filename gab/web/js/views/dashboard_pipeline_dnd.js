// 集中执行序列 Pointer Events 拖拽排序子模块
import { showToast } from "../core/utils.js";
import { closeAllGabSelects } from "../ui/select.js";
import { closeAllFlowPickers } from "../ui/flow_picker.js";

export const pipelineDragRuntime = {
    dragState: null,
    pendingRender: false,
    suppressClick: false,
};

let _hooks = {
    getMainQueue: null,
    renderPipeline: null,
    saveQueueChanges: null,
};

export function registerPipelineDragHooks(hooks) {
    _hooks = { ..._hooks, ...hooks };
}

export function isStepDragging() {
    return Boolean(pipelineDragRuntime.dragState);
}

export function consumeSuppressStepCardClick() {
    if (!pipelineDragRuntime.suppressClick) return false;
    pipelineDragRuntime.suppressClick = false;
    return true;
}

export function onStepPointerDown(e, idx) {
    if (e.button !== undefined && e.button !== 0) return;
    if (e.target.closest("input, button, select, textarea, a, label, .gab-select, .flow-picker, .pipeline-step-drawer")) {
        return;
    }

    const steps = _hooks.getMainQueue ? (_hooks.getMainQueue().steps || []) : [];
    if (steps.length < 2) return;

    const box = document.getElementById(`step_box_${idx}`);
    if (!box) return;

    const fromHandle = Boolean(e.target.closest(".step-drag-handle"));
    e.preventDefault();

    cleanupStepDrag(false);
    const rect = box.getBoundingClientRect();
    pipelineDragRuntime.dragState = {
        sourceIdx: idx,
        targetIdx: idx,
        startX: e.clientX,
        startY: e.clientY,
        offsetX: e.clientX - rect.left,
        offsetY: e.clientY - rect.top,
        width: rect.width,
        threshold: fromHandle ? 3 : 5,
        active: false,
        sourceBox: box,
        ghostEl: null
    };

    window.addEventListener("pointermove", onStepPointerMove);
    window.addEventListener("pointerup", onStepPointerUp);
    window.addEventListener("pointercancel", onStepPointerCancel);
    window.addEventListener("blur", onStepPointerCancel);
    window.addEventListener("keydown", onStepDragKeyDown);
}

export function onStepPointerMove(e) {
    const state = pipelineDragRuntime.dragState;
    if (!state) return;

    if (!state.active) {
        const dist = Math.hypot(e.clientX - state.startX, e.clientY - state.startY);
        if (dist < state.threshold) return;

        state.active = true;
        window.getSelection()?.removeAllRanges();
        closeAllGabSelects();
        closeAllFlowPickers();
        document.body.classList.add("is-step-dragging");
        state.sourceBox.classList.add("is-dragging");

        const ghost = state.sourceBox.cloneNode(true);
        ghost.removeAttribute("id");
        ghost.querySelectorAll("[id]").forEach(el => el.removeAttribute("id"));
        ghost.classList.remove("is-dragging", "drag-over", "drag-over-top", "drag-over-bottom");
        ghost.classList.add("pipeline-step-ghost");
        ghost.style.width = `${state.width}px`;
        ghost.style.left = `${e.clientX - state.offsetX}px`;
        ghost.style.top = `${e.clientY - state.offsetY}px`;
        document.body.appendChild(ghost);
        state.ghostEl = ghost;
    }

    if (state.ghostEl) {
        state.ghostEl.style.left = `${e.clientX - state.offsetX}px`;
        state.ghostEl.style.top = `${e.clientY - state.offsetY}px`;
    }

    const boxes = Array.from(document.querySelectorAll("#pipelineContainer .pipeline-step-box"));
    let hoverIdx = state.sourceIdx;

    if (boxes.length > 0) {
        const firstRect = boxes[0].getBoundingClientRect();
        const lastRect = boxes[boxes.length - 1].getBoundingClientRect();
        if (e.clientY < firstRect.top) {
            hoverIdx = 0;
        } else if (e.clientY > lastRect.bottom) {
            hoverIdx = boxes.length - 1;
        } else {
            for (let i = 0; i < boxes.length; i++) {
                const r = boxes[i].getBoundingClientRect();
                if (e.clientY >= r.top && e.clientY <= r.bottom) {
                    hoverIdx = i;
                    break;
                }
                if (i > 0) {
                    const prevR = boxes[i - 1].getBoundingClientRect();
                    if (e.clientY > prevR.bottom && e.clientY < r.top) {
                        hoverIdx = (e.clientY - prevR.bottom) < (r.top - e.clientY) ? i - 1 : i;
                        break;
                    }
                }
            }
        }
    }

    state.targetIdx = hoverIdx;
    boxes.forEach((b, i) => {
        b.classList.remove("drag-over", "drag-over-top", "drag-over-bottom");
        if (i === hoverIdx && hoverIdx !== state.sourceIdx) {
            b.classList.add("drag-over");
            b.classList.add(hoverIdx < state.sourceIdx ? "drag-over-top" : "drag-over-bottom");
        }
    });
}

export async function onStepPointerUp() {
    const state = pipelineDragRuntime.dragState;
    if (!state) return;
    const { active, sourceIdx, targetIdx } = state;
    cleanupStepDrag(false);

    if (active) {
        pipelineDragRuntime.suppressClick = true;
        setTimeout(() => { pipelineDragRuntime.suppressClick = false; }, 120);
    }

    if (active && targetIdx !== null && targetIdx !== sourceIdx && _hooks.getMainQueue) {
        const steps = _hooks.getMainQueue().steps;
        if (steps && sourceIdx >= 0 && sourceIdx < steps.length && targetIdx >= 0 && targetIdx < steps.length) {
            const [movedStep] = steps.splice(sourceIdx, 1);
            steps.splice(targetIdx, 0, movedStep);
            pipelineDragRuntime.pendingRender = false;
            if (_hooks.renderPipeline) _hooks.renderPipeline();
            if (_hooks.saveQueueChanges) await _hooks.saveQueueChanges();
            showToast("已更新步骤顺序", "#10b981");
            return;
        }
    }

    if (pipelineDragRuntime.pendingRender) {
        pipelineDragRuntime.pendingRender = false;
        if (_hooks.renderPipeline) _hooks.renderPipeline();
    }
}

export function onStepPointerCancel() {
    cleanupStepDrag(true);
}

export function onStepDragKeyDown(e) {
    if (e.key === "Escape") cleanupStepDrag(true);
}

export function cleanupStepDrag(flushPending = true) {
    window.removeEventListener("pointermove", onStepPointerMove);
    window.removeEventListener("pointerup", onStepPointerUp);
    window.removeEventListener("pointercancel", onStepPointerCancel);
    window.removeEventListener("blur", onStepPointerCancel);
    window.removeEventListener("keydown", onStepDragKeyDown);

    if (pipelineDragRuntime.dragState?.ghostEl) pipelineDragRuntime.dragState.ghostEl.remove();
    pipelineDragRuntime.dragState = null;

    document.body.classList.remove("is-step-dragging");
    document.querySelectorAll("#pipelineContainer .pipeline-step-box").forEach(el => {
        el.classList.remove("is-dragging", "drag-over", "drag-over-top", "drag-over-bottom");
    });

    if (flushPending && pipelineDragRuntime.pendingRender) {
        pipelineDragRuntime.pendingRender = false;
        if (_hooks.renderPipeline) _hooks.renderPipeline();
    }
}
