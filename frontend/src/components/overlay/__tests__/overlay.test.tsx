import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../../api/client.js";
import { useBackendRestart } from "../../../hooks/useBackendRestart.js";
import {
  Field,
  SectionGroup,
  SwitchRow,
  describeError,
  openExternalUrl,
} from "../../ui/FormPrimitives.js";
import {
  ConfirmProvider,
  DrawerShell,
  ModalShell,
  PopoverShell,
  acquireOverlayLock,
  getOverlayLockCount,
  resetOverlayLocks,
  useConfirm,
} from "../index.js";

function mountOpticalViewport(): HTMLDivElement {
  const vp = document.createElement("div");
  vp.id = "optical-viewport";
  document.body.appendChild(vp);
  return vp;
}

describe("overlayLock ref-counting", () => {
  beforeEach(() => {
    resetOverlayLocks();
    document.documentElement.removeAttribute("data-overlay-open");
  });

  afterEach(() => {
    cleanup();
    resetOverlayLocks();
    document.getElementById("optical-viewport")?.remove();
  });

  it("activates viewport overlay state on 0->1 and only releases on 1->0 across nested locks", () => {
    const vp = mountOpticalViewport();
    expect(getOverlayLockCount()).toBe(0);
    expect(document.documentElement.getAttribute("data-overlay-open")).toBeNull();

    const releaseParent = acquireOverlayLock();
    expect(getOverlayLockCount()).toBe(1);
    expect(document.documentElement.getAttribute("data-overlay-open")).toBe("true");
    expect(vp.getAttribute("data-overlay-open")).toBe("true");

    const releaseChild = acquireOverlayLock();
    expect(getOverlayLockCount()).toBe(2);
    expect(document.documentElement.getAttribute("data-overlay-open")).toBe("true");

    // Closing child keeps lock active for parent.
    releaseChild();
    expect(getOverlayLockCount()).toBe(1);
    expect(document.documentElement.getAttribute("data-overlay-open")).toBe("true");
    expect(vp.getAttribute("data-overlay-open")).toBe("true");

    // Calling child release again is an idempotent no-op.
    releaseChild();
    expect(getOverlayLockCount()).toBe(1);
    expect(document.documentElement.getAttribute("data-overlay-open")).toBe("true");

    // Closing parent releases viewport overlay state.
    releaseParent();
    expect(getOverlayLockCount()).toBe(0);
    expect(document.documentElement.getAttribute("data-overlay-open")).toBeNull();
    expect(vp.getAttribute("data-overlay-open")).toBeNull();
  });
});

describe("ModalShell", () => {
  beforeEach(() => {
    resetOverlayLocks();
    mountOpticalViewport();
  });

  afterEach(() => {
    cleanup();
    resetOverlayLocks();
    document.getElementById("optical-viewport")?.remove();
  });

  it("unmounts completely when closed (zero zombie portals)", () => {
    const { rerender } = render(
      <ModalShell open={false} onClose={() => {}} title="隐藏对话框">
        <p>hidden content</p>
      </ModalShell>,
    );

    expect(document.querySelector(".optical-dialog")).toBeNull();
    expect(document.querySelector(".optical-backdrop")).toBeNull();
    expect(getOverlayLockCount()).toBe(0);

    rerender(
      <ModalShell open={true} onClose={() => {}} title="可见对话框">
        <p>visible content</p>
      </ModalShell>,
    );

    const dialog = document.querySelector(".optical-dialog");
    expect(dialog).not.toBeNull();
    expect(dialog).toHaveAttribute("data-open", "true");
    expect(dialog).toHaveAttribute("role", "dialog");
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog?.className).toContain("pointer-events-auto");
    expect(dialog?.className).toContain("optical-liquid-glass");
    expect(dialog?.querySelector(".optical-dialog-surface")).not.toBeNull();
    expect(getOverlayLockCount()).toBe(1);

    rerender(
      <ModalShell open={false} onClose={() => {}} title="可见对话框">
        <p>visible content</p>
      </ModalShell>,
    );
    expect(document.querySelector(".optical-dialog")).toBeNull();
    expect(getOverlayLockCount()).toBe(0);
  });

  it("handles Escape and backdrop click, and respects topmost stack for nested modals", () => {
    const onCloseParent = vi.fn();
    const onCloseChild = vi.fn();

    function NestedHarness() {
      const [parentOpen, setParentOpen] = useState(true);
      const [childOpen, setChildOpen] = useState(true);
      return (
        <>
          <ModalShell
            open={parentOpen}
            onClose={() => {
              onCloseParent();
              setParentOpen(false);
            }}
            title="Parent Modal"
            panelTestId="parent-modal"
          >
            <p>Parent body</p>
          </ModalShell>
          <ModalShell
            open={childOpen}
            onClose={() => {
              onCloseChild();
              setChildOpen(false);
            }}
            title="Child Modal"
            panelTestId="child-modal"
          >
            <p>Child body</p>
          </ModalShell>
        </>
      );
    }

    render(<NestedHarness />);
    expect(getOverlayLockCount()).toBe(2);
    expect(screen.getByTestId("parent-modal")).toBeInTheDocument();
    expect(screen.getByTestId("child-modal")).toBeInTheDocument();

    // First Escape closes only the topmost child modal; parent stays locked.
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onCloseChild).toHaveBeenCalledTimes(1);
    expect(onCloseParent).toHaveBeenCalledTimes(0);
    expect(screen.queryByTestId("child-modal")).toBeNull();
    expect(screen.getByTestId("parent-modal")).toBeInTheDocument();
    expect(getOverlayLockCount()).toBe(1);
    expect(document.documentElement.getAttribute("data-overlay-open")).toBe("true");

    // Clicking parent backdrop closes parent and releases the lock.
    const backdrop = document.querySelector(".optical-backdrop");
    expect(backdrop).not.toBeNull();
    fireEvent.click(backdrop!);
    expect(onCloseParent).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("parent-modal")).toBeNull();
    expect(getOverlayLockCount()).toBe(0);
    expect(document.documentElement.getAttribute("data-overlay-open")).toBeNull();
  });

  it("restores focus to the triggering element on close", () => {
    function FocusHarness() {
      const [open, setOpen] = useState(false);
      return (
        <div>
          <button type="button" onClick={() => setOpen(true)}>
            Open Modal
          </button>
          <ModalShell open={open} onClose={() => setOpen(false)} title="Focus Modal">
            <input type="text" aria-label="Inside input" />
          </ModalShell>
        </div>
      );
    }

    render(<FocusHarness />);
    const trigger = screen.getByRole("button", { name: "Open Modal" });
    trigger.focus();
    expect(document.activeElement).toBe(trigger);

    fireEvent.click(trigger);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(document.activeElement).not.toBe(trigger);

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("stacks nested modal and confirm backdrops above parent modal/drawer while staying below popover(85)/toast(90)", () => {
    function NestedStackHarness() {
      const confirm = useConfirm();
      const [drawerOpen] = useState(true);
      return (
        <DrawerShell open={drawerOpen} onClose={() => {}} title="Parent Drawer" panelTestId="parent-drawer">
          <button
            type="button"
            onClick={() => {
              void confirm({ title: "确认操作", description: "从抽屉内唤起确认" });
            }}
          >
            Invoke Confirm
          </button>
        </DrawerShell>
      );
    }

    render(
      <ConfirmProvider>
        <NestedStackHarness />
      </ConfirmProvider>,
    );

    // Top-level drawer uses pure upstream tokens (no inline zIndex).
    const drawer = screen.getByTestId("parent-drawer") as HTMLElement;
    const backdropsBefore = Array.from(document.querySelectorAll<HTMLElement>(".optical-backdrop"));
    expect(backdropsBefore).toHaveLength(1);
    expect(backdropsBefore[0]?.style.zIndex).toBe("");
    expect(drawer.style.zIndex).toBe("");

    // Open ConfirmProvider modal on top of DrawerShell.
    fireEvent.click(screen.getByRole("button", { name: "Invoke Confirm" }));

    const backdrops = Array.from(document.querySelectorAll<HTMLElement>(".optical-backdrop"));
    expect(backdrops).toHaveLength(2);
    expect(backdrops[0]?.style.zIndex).toBe("");
    expect(Number(backdrops[1]?.style.zIndex)).toBe(81);

    const dialogLayers = Array.from(document.querySelectorAll<HTMLElement>(".optical-dialog-layer"));
    expect(dialogLayers).toHaveLength(1);
    expect(Number(dialogLayers[0]?.style.zIndex)).toBe(82);

    // Strictly above parent drawer(75) / modal(80) and strictly below popover(85) / toast(90).
    expect(Number(backdrops[1]?.style.zIndex)).toBeGreaterThan(80);
    expect(Number(dialogLayers[0]?.style.zIndex)).toBeGreaterThan(Number(backdrops[1]?.style.zIndex));
    expect(Number(dialogLayers[0]?.style.zIndex)).toBeLessThan(85);
  });
});

describe("DrawerShell", () => {
  beforeEach(() => {
    resetOverlayLocks();
    mountOpticalViewport();
  });

  afterEach(() => {
    cleanup();
    resetOverlayLocks();
    document.getElementById("optical-viewport")?.remove();
  });

  it("renders upstream .optical-drawer on right/left side and closes via Escape & backdrop", () => {
    const onClose = vi.fn();
    const { rerender } = render(
      <DrawerShell open={false} onClose={onClose} title="日志抽屉">
        <div>Body</div>
      </DrawerShell>,
    );
    expect(document.querySelector(".optical-drawer")).toBeNull();
    expect(getOverlayLockCount()).toBe(0);

    rerender(
      <DrawerShell open={true} onClose={onClose} side="left" title="日志抽屉">
        <div>Drawer Content</div>
      </DrawerShell>,
    );

    const drawer = document.querySelector(".optical-drawer");
    expect(drawer).not.toBeNull();
    expect(drawer).toHaveAttribute("data-open", "true");
    expect(drawer).toHaveAttribute("data-side", "left");
    expect(drawer).toHaveAttribute("role", "dialog");
    expect(drawer).toHaveAttribute("aria-modal", "true");
    expect(getOverlayLockCount()).toBe(1);

    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);

    const backdrop = document.querySelector(".optical-backdrop");
    fireEvent.click(backdrop!);
    expect(onClose).toHaveBeenCalledTimes(2);

    rerender(
      <DrawerShell open={false} onClose={onClose} title="日志抽屉">
        <div>Drawer Content</div>
      </DrawerShell>,
    );
    expect(document.querySelector(".optical-drawer")).toBeNull();
    expect(getOverlayLockCount()).toBe(0);
  });
});

describe("ConfirmProvider / useConfirm", () => {
  beforeEach(() => {
    resetOverlayLocks();
    mountOpticalViewport();
  });

  afterEach(() => {
    cleanup();
    resetOverlayLocks();
    document.getElementById("optical-viewport")?.remove();
  });

  it("resolves true on confirm click and false on cancel, Escape, and backdrop click", async () => {
    const results: boolean[] = [];

    function Trigger() {
      const confirm = useConfirm();
      return (
        <button
          type="button"
          onClick={() => {
            void confirm({
              title: "删除流程",
              description: "删除后将无法恢复",
              confirmLabel: "确认删除",
              cancelLabel: "保留",
              tone: "danger",
            }).then((ok) => {
              results.push(ok);
            });
          }}
        >
          Ask
        </button>
      );
    }

    render(
      <ConfirmProvider>
        <Trigger />
      </ConfirmProvider>,
    );

    const askBtn = screen.getByRole("button", { name: "Ask" });

    // 1. Confirm button -> true
    fireEvent.click(askBtn);
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "确认删除" }));
    await waitFor(() => expect(results).toEqual([true]));
    expect(screen.queryByRole("alertdialog")).toBeNull();

    // 2. Cancel button -> false
    fireEvent.click(askBtn);
    fireEvent.click(screen.getByRole("button", { name: "保留" }));
    await waitFor(() => expect(results).toEqual([true, false]));

    // 3. Escape -> false
    fireEvent.click(askBtn);
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(results).toEqual([true, false, false]));

    // 4. Backdrop click -> false
    fireEvent.click(askBtn);
    const backdrop = document.querySelector(".optical-backdrop");
    expect(backdrop).not.toBeNull();
    fireEvent.click(backdrop!);
    await waitFor(() => expect(results).toEqual([true, false, false, false]));
    expect(getOverlayLockCount()).toBe(0);
  });

  it("resolves pending confirm promise with false on unmount", async () => {
    let resolved: boolean | null = null;

    function Trigger() {
      const confirm = useConfirm();
      return (
        <button
          type="button"
          onClick={() => {
            void confirm({ title: "待确认任务" }).then((ok) => {
              resolved = ok;
            });
          }}
        >
          Trigger
        </button>
      );
    }

    const { unmount } = render(
      <ConfirmProvider>
        <Trigger />
      </ConfirmProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Trigger" }));
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();

    unmount();
    await waitFor(() => expect(resolved).toBe(false));
    expect(getOverlayLockCount()).toBe(0);
  });
});

describe("PopoverShell", () => {
  afterEach(() => {
    cleanup();
  });

  it("stays open on unrelated DOM scroll and inner scroll, and closes on outside pointerdown/Escape/resize", async () => {
    const onClose = vi.fn();

    function PopoverHarness() {
      const anchorRef = useRef<HTMLButtonElement | null>(null);
      const [open, setOpen] = useState(true);
      return (
        <div>
          <div data-testid="terminal-scroll-box" style={{ overflowY: "auto", height: 100 }}>
            terminal output
          </div>
          <button ref={anchorRef} type="button">
            Anchor
          </button>
          <div data-testid="outside-area">Outside</div>
          <PopoverShell
            open={open}
            onClose={() => {
              onClose();
              setOpen(false);
            }}
            anchorRef={anchorRef}
            testId="test-popover"
            ariaLabel="操作菜单"
          >
            <div data-testid="popover-inner-scroll">
              <button type="button">Menu Action</button>
            </div>
          </PopoverShell>
        </div>
      );
    }

    render(<PopoverHarness />);
    const popover = screen.getByTestId("test-popover");
    expect(popover).toHaveClass("optical-popover", "optical-prism");
    await waitFor(() => {
      expect(popover).toHaveAttribute("data-open", "true");
    });

    // Unrelated element scrolling (e.g. TerminalPanel auto-scroll) MUST NOT close popover.
    fireEvent.scroll(screen.getByTestId("terminal-scroll-box"));
    fireEvent.scroll(window);
    fireEvent.scroll(popover);
    fireEvent.scroll(screen.getByTestId("popover-inner-scroll"));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByTestId("test-popover")).toBeInTheDocument();

    // Pointerdown inside popover MUST NOT close popover.
    fireEvent.pointerDown(screen.getByRole("button", { name: "Menu Action" }));
    expect(onClose).not.toHaveBeenCalled();

    // Outside pointerdown starts smooth close fade-out (data-open="false") then unmounts cleanly.
    fireEvent.pointerDown(screen.getByTestId("outside-area"));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(popover).toHaveAttribute("data-open", "false");
    await waitFor(() => {
      expect(screen.queryByTestId("test-popover")).toBeNull();
    });
  });

  it("closes on Escape and window resize", () => {
    const onClose = vi.fn();
    const { rerender } = render(
      <PopoverShell open={true} onClose={onClose} point={{ x: 120, y: 180 }} testId="ctx-pop">
        <div>Menu</div>
      </PopoverShell>,
    );

    expect(screen.getByTestId("ctx-pop")).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);

    rerender(
      <PopoverShell open={true} onClose={onClose} point={{ x: 120, y: 180 }} testId="ctx-pop">
        <div>Menu</div>
      </PopoverShell>,
    );
    fireEvent(window, new Event("resize"));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("strictly locks popover width and maxWidth to anchorRect.width when matchAnchorWidth is true", () => {
    const anchorRect = new DOMRect(40, 100, 260, 32);
    render(
      <PopoverShell
        open={true}
        onClose={vi.fn()}
        anchorRect={anchorRect}
        matchAnchorWidth
        minWidth={480}
        testId="locked-pop"
      >
        <div style={{ width: 640 }}>Very wide content that must not widen popover</div>
      </PopoverShell>,
    );

    const popover = screen.getByTestId("locked-pop");
    expect(popover.style.width).toBe("260px");
    expect(popover.style.maxWidth).toBe("260px");
    expect(popover.style.minWidth).toBe("");
  });
});

describe("FormPrimitives & useBackendRestart", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("renders SwitchRow, Field, SectionGroup and formats errors via describeError", async () => {
    const onChange = vi.fn();
    render(
      <SectionGroup title="基础配置" eyebrow="SETTINGS" surface="surface-1">
        <SwitchRow
          label="后台保活"
          description="最小化到系统托盘"
          checked={false}
          onChange={onChange}
        />
        <Field label="端口" htmlFor="port-input" error="端口无效">
          <input id="port-input" className="optical-input" />
        </Field>
      </SectionGroup>,
    );

    const toggle = screen.getByRole("switch", { name: "后台保活" });
    expect(toggle).toHaveClass("optical-switch");
    expect(toggle).toHaveAttribute("aria-checked", "false");
    fireEvent.click(toggle);
    expect(onChange).toHaveBeenCalledWith(true);
    expect(screen.getByRole("alert")).toHaveTextContent("端口无效");

    expect(describeError(new ApiError("服务不可用", 503))).toBe("服务不可用 (503)");
    expect(describeError(new Error("boom"), "保存失败")).toBe("保存失败: boom");
    expect(describeError("raw err")).toBe("raw err");

    // openExternalUrl falls back to window.open when backend/Tauri opener is unavailable.
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));
    const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
    await openExternalUrl("https://example.com");
    expect(fetchSpy).toHaveBeenCalled();
    expect(openSpy).toHaveBeenCalledWith("https://example.com", "_blank", "noopener,noreferrer");
  });

  it("useBackendRestart polls health endpoint with backoff and cancels cleanly on unmount", async () => {
    const triggerMock = vi.fn().mockResolvedValue({ success: true });
    const onReady = vi.fn();
    let healthCalls = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      healthCalls += 1;
      if (healthCalls < 2) {
        return new Response("starting", { status: 503 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    function RestartHarness() {
      const { restarting, restart } = useBackendRestart({
        trigger: triggerMock,
        healthUrl: "/api/state",
        initialDelayMs: 5,
        baseIntervalMs: 5,
        maxIntervalMs: 10,
        maxAttempts: 5,
        onReady,
      });
      return (
        <button type="button" onClick={() => void restart()}>
          {restarting ? "Restarting" : "Idle"}
        </button>
      );
    }

    render(<RestartHarness />);
    const btn = screen.getByRole("button");
    expect(btn).toHaveTextContent("Idle");

    await act(async () => {
      fireEvent.click(btn);
    });

    await waitFor(() => expect(onReady).toHaveBeenCalledTimes(1));
    expect(triggerMock).toHaveBeenCalledTimes(1);
    expect(healthCalls).toBe(2);
    expect(btn).toHaveTextContent("Idle");
  });

  it("useBackendRestart aborts pending polling cleanly on unmount", async () => {
    const triggerMock = vi.fn().mockResolvedValue({ success: true });
    const onReady = vi.fn();
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("starting", { status: 503 }),
    );

    function UnmountHarness() {
      const { restart } = useBackendRestart({
        trigger: triggerMock,
        initialDelayMs: 50,
        baseIntervalMs: 50,
        maxAttempts: 10,
        onReady,
      });
      return (
        <button type="button" onClick={() => void restart()}>
          Go
        </button>
      );
    }

    const { unmount } = render(<UnmountHarness />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Go" }));
    });
    unmount();

    await new Promise((r) => setTimeout(r, 80));
    expect(onReady).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
