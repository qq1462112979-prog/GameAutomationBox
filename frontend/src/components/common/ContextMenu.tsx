import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  Check,
  ClipboardPaste,
  Copy,
  ListChecks,
  Scissors,
  Trash2,
} from "lucide-react";
import { PopoverShell } from "../overlay/PopoverShell.js";

const NON_TEXT_CONTEXT_INPUT_TYPES = new Set([
  "checkbox",
  "radio",
  "button",
  "submit",
  "reset",
  "file",
  "hidden",
  "image",
  "range",
  "color",
]);

export interface ContextMenuItem {
  type?: "item" | "divider" | "label";
  id?: string;
  label?: string;
  hint?: string;
  icon?: ReactNode;
  danger?: boolean;
  disabled?: boolean;
  checked?: boolean;
  onSelect?: () => void;
}

export interface ContextMenuMeta {
  key?: string;
  targetId?: string;
  title?: string;
  subtitle?: string;
  icon?: ReactNode;
  [key: string]: unknown;
}

export type ContextMenuEventOrPosition =
  | { readonly clientX: number; readonly clientY: number }
  | { readonly x: number; readonly y: number };

export interface ContextMenuContextValue {
  openMenu: (
    eventOrPos: ContextMenuEventOrPosition,
    items: readonly ContextMenuItem[],
    meta?: ContextMenuMeta,
  ) => void;
  closeMenu: () => void;
  isOpen: boolean;
}

interface ActiveMenu {
  x: number;
  y: number;
  items: readonly ContextMenuItem[];
  meta?: ContextMenuMeta;
}

type EditableElement = HTMLInputElement | HTMLTextAreaElement | HTMLElement;

interface SelectionSnapshot {
  supportsRange: boolean;
  start: number;
  end: number;
  selectedText: string;
}

function resolveMenuPosition(
  eventOrPos: ContextMenuEventOrPosition,
): { x: number; y: number } {
  const candidate = eventOrPos as {
    clientX?: unknown;
    clientY?: unknown;
    x?: unknown;
    y?: unknown;
  };
  if (
    typeof candidate.clientX === "number" &&
    typeof candidate.clientY === "number"
  ) {
    return { x: candidate.clientX, y: candidate.clientY };
  }
  const x = typeof candidate.x === "number" ? candidate.x : 0;
  const y = typeof candidate.y === "number" ? candidate.y : 0;
  return { x, y };
}

export function isEditableContextTarget(
  target: EventTarget | null,
): HTMLInputElement | HTMLTextAreaElement | HTMLElement | null {
  if (typeof Element === "undefined" || !(target instanceof Element)) {
    return null;
  }
  if (
    typeof HTMLInputElement !== "undefined" &&
    target instanceof HTMLInputElement
  ) {
    const type = String(target.getAttribute("type") || "text").toLowerCase();
    return NON_TEXT_CONTEXT_INPUT_TYPES.has(type) ? null : target;
  }
  if (
    typeof HTMLTextAreaElement !== "undefined" &&
    target instanceof HTMLTextAreaElement
  ) {
    return target;
  }
  if (typeof HTMLElement !== "undefined" && target instanceof HTMLElement) {
    const contentEditable = target.getAttribute("contenteditable");
    if (
      target.isContentEditable ||
      contentEditable === "true" ||
      contentEditable === ""
    ) {
      return target;
    }
    const editableAncestor = target.closest(
      '[contenteditable="true"], [contenteditable=""]',
    );
    if (editableAncestor instanceof HTMLElement) {
      return editableAncestor;
    }
  }
  return null;
}

function isTextControl(
  el: EditableElement,
): el is HTMLInputElement | HTMLTextAreaElement {
  return (
    (typeof HTMLInputElement !== "undefined" &&
      el instanceof HTMLInputElement) ||
    (typeof HTMLTextAreaElement !== "undefined" &&
      el instanceof HTMLTextAreaElement)
  );
}

function getEditableValue(el: EditableElement): string {
  if (isTextControl(el)) return String(el.value ?? "");
  return el.innerText ?? el.textContent ?? "";
}

function supportsTextSelection(
  el: HTMLInputElement | HTMLTextAreaElement,
): boolean {
  if (
    typeof HTMLTextAreaElement !== "undefined" &&
    el instanceof HTMLTextAreaElement
  ) {
    return true;
  }
  const type = String(el.getAttribute("type") || "text").toLowerCase();
  return ![
    "number",
    "date",
    "time",
    "datetime-local",
    "month",
    "week",
  ].includes(type);
}

function captureSelectionSnapshot(el: EditableElement): SelectionSnapshot {
  const val = getEditableValue(el);
  if (isTextControl(el) && supportsTextSelection(el)) {
    try {
      const start = typeof el.selectionStart === "number" ? el.selectionStart : 0;
      const end =
        typeof el.selectionEnd === "number" ? el.selectionEnd : start;
      return {
        supportsRange: true,
        start,
        end,
        selectedText: val.slice(start, end),
      };
    } catch {
      // Fall through to the document selection fallback.
    }
  }
  const winSel =
    typeof window !== "undefined"
      ? window.getSelection()?.toString() || ""
      : "";
  return {
    supportsRange: false,
    start: 0,
    end: val.length,
    selectedText: winSel || val,
  };
}

function isReadOnlyEditable(el: EditableElement): boolean {
  if (isTextControl(el)) {
    return Boolean(
      el.readOnly ||
        el.disabled ||
        el.getAttribute("aria-readonly") === "true",
    );
  }
  const contentEditable = el.getAttribute("contenteditable");
  const editable =
    contentEditable === "true" || contentEditable === "";
  return Boolean(
    !editable ||
      el.getAttribute("aria-readonly") === "true" ||
      el.getAttribute("aria-disabled") === "true",
  );
}

async function writeClipboardText(text: string): Promise<boolean> {
  const content = String(text ?? "");
  if (
    typeof navigator !== "undefined" &&
    navigator.clipboard &&
    typeof navigator.clipboard.writeText === "function"
  ) {
    try {
      await navigator.clipboard.writeText(content);
      return true;
    } catch {
      // Fall through to the legacy textarea copy fallback.
    }
  }
  if (typeof document === "undefined") return false;
  try {
    const tmp = document.createElement("textarea");
    tmp.value = content;
    tmp.setAttribute("readonly", "");
    tmp.style.position = "fixed";
    tmp.style.opacity = "0";
    document.body.appendChild(tmp);
    tmp.select();
    const ok = document.execCommand("copy");
    tmp.remove();
    return ok;
  } catch {
    return false;
  }
}

async function readClipboardText(): Promise<string | null> {
  if (
    typeof navigator !== "undefined" &&
    navigator.clipboard &&
    typeof navigator.clipboard.readText === "function"
  ) {
    try {
      return await navigator.clipboard.readText();
    } catch {
      return null;
    }
  }
  return null;
}

function applyValueEdit(
  el: EditableElement,
  replacement: string,
  snap: SelectionSnapshot,
  dispatchChange = false,
): void {
  el.focus({ preventScroll: true });
  if (isTextControl(el)) {
    if (snap.supportsRange && typeof el.setRangeText === "function") {
      try {
        el.setRangeText(replacement, snap.start, snap.end, "end");
      } catch {
        el.value = replacement;
      }
    } else {
      el.value = replacement;
    }
  } else if (replacement === "") {
    el.textContent = "";
  } else {
    const selection = window.getSelection();
    let replaced = false;
    if (selection && selection.rangeCount > 0) {
      const range = selection.getRangeAt(0);
      if (
        el.contains(range.commonAncestorContainer) ||
        el === range.commonAncestorContainer
      ) {
        range.deleteContents();
        const textNode = document.createTextNode(replacement);
        range.insertNode(textNode);
        range.setStartAfter(textNode);
        range.collapse(true);
        selection.removeAllRanges();
        selection.addRange(range);
        replaced = true;
      }
    }
    if (!replaced) {
      el.textContent = replacement;
    }
  }
  el.dispatchEvent(new Event("input", { bubbles: true }));
  if (dispatchChange) {
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }
}

export function buildEditableContextMenuItems(
  el: HTMLInputElement | HTMLTextAreaElement | HTMLElement,
): ContextMenuItem[] {
  const readOnly = isReadOnlyEditable(el);
  const value = getEditableValue(el);
  const snap = captureSelectionSnapshot(el);
  const hasSelection = Boolean(snap.selectedText);
  const iconClass = "h-3.5 w-3.5 shrink-0";

  const editSection: ContextMenuItem[] = [
    {
      id: "editable-cut",
      label: "剪切",
      icon: <Scissors className={iconClass} aria-hidden="true" />,
      hint: "Ctrl+X",
      disabled: readOnly || !hasSelection,
      onSelect: () => {
        void (async () => {
          const ok = await writeClipboardText(snap.selectedText);
          if (!ok) return;
          applyValueEdit(el, "", snap, true);
        })();
      },
    },
    {
      id: "editable-copy",
      label: "复制",
      icon: <Copy className={iconClass} aria-hidden="true" />,
      hint: "Ctrl+C",
      disabled: !hasSelection,
      onSelect: () => {
        void writeClipboardText(snap.selectedText);
      },
    },
    {
      id: "editable-paste",
      label: "粘贴",
      icon: <ClipboardPaste className={iconClass} aria-hidden="true" />,
      hint: "Ctrl+V",
      disabled: readOnly,
      onSelect: () => {
        void (async () => {
          const text = await readClipboardText();
          if (text === null) return;
          applyValueEdit(el, text, snap, true);
        })();
      },
    },
  ];

  const bulkSection: ContextMenuItem[] = [
    {
      id: "editable-select-all",
      label: "全选",
      icon: <ListChecks className={iconClass} aria-hidden="true" />,
      hint: "Ctrl+A",
      disabled: !value,
      onSelect: () => {
        el.focus({ preventScroll: true });
        if (isTextControl(el)) {
          if (typeof el.select === "function") el.select();
          return;
        }
        const range = document.createRange();
        range.selectNodeContents(el);
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
      },
    },
    {
      id: "editable-clear",
      label: "清空内容",
      icon: <Trash2 className={iconClass} aria-hidden="true" />,
      danger: true,
      disabled: readOnly || !value,
      onSelect: () => {
        applyValueEdit(
          el,
          "",
          { supportsRange: true, start: 0, end: value.length, selectedText: value },
          true,
        );
      },
    },
  ];

  return [
    ...editSection,
    { id: "editable-divider", type: "divider" },
    ...bulkSection,
  ];
}

const ContextMenuContext = createContext<ContextMenuContextValue | null>(null);

export function ContextMenuProvider({ children }: { children: ReactNode }) {
  const [menu, setMenu] = useState<ActiveMenu | null>(null);
  const [activeIndex, setActiveIndex] = useState(-1);

  const closeMenu = useCallback(() => {
    setMenu(null);
    setActiveIndex(-1);
  }, []);

  const openMenu = useCallback(
    (
      eventOrPos: ContextMenuEventOrPosition,
      items: readonly ContextMenuItem[],
      meta?: ContextMenuMeta,
    ) => {
      const { x, y } = resolveMenuPosition(eventOrPos);
      setActiveIndex(-1);
      setMenu({ x, y, items: items.slice(), meta });
    },
    [],
  );

  const enabledItemIndices = useMemo<number[]>(() => {
    const indices: number[] = [];
    if (!menu) return indices;
    menu.items.forEach((item, index) => {
      const itemType = item.type ?? "item";
      if (itemType === "item" && !item.disabled) {
        indices.push(index);
      }
    });
    return indices;
  }, [menu]);

  // Keyboard navigation + window blur dismissal.
  // Deliberately does NOT listen to scroll events so unrelated scrolling
  // (like TerminalPanel auto-scroll) or scrolling inside the menu never dismisses it.
  useEffect(() => {
    if (!menu) return;

    const handleBlur = (): void => closeMenu();
    const handleKeyDown = (event: KeyboardEvent): void => {
      switch (event.key) {
        case "Escape":
          event.preventDefault();
          event.stopPropagation();
          closeMenu();
          break;
        case "ArrowDown":
          event.preventDefault();
          setActiveIndex((prev) => {
            if (enabledItemIndices.length === 0) return -1;
            const currentPos = enabledItemIndices.indexOf(prev);
            if (currentPos < 0) return enabledItemIndices[0] ?? -1;
            const nextPos = (currentPos + 1) % enabledItemIndices.length;
            return enabledItemIndices[nextPos] ?? -1;
          });
          break;
        case "ArrowUp":
          event.preventDefault();
          setActiveIndex((prev) => {
            if (enabledItemIndices.length === 0) return -1;
            const currentPos = enabledItemIndices.indexOf(prev);
            if (currentPos < 0) {
              return enabledItemIndices[enabledItemIndices.length - 1] ?? -1;
            }
            const nextPos =
              (currentPos - 1 + enabledItemIndices.length) %
              enabledItemIndices.length;
            return enabledItemIndices[nextPos] ?? -1;
          });
          break;
        case "Home":
          event.preventDefault();
          setActiveIndex(enabledItemIndices[0] ?? -1);
          break;
        case "End":
          event.preventDefault();
          setActiveIndex(
            enabledItemIndices[enabledItemIndices.length - 1] ?? -1,
          );
          break;
        case "Enter": {
          const targetIndex =
            activeIndex >= 0 ? activeIndex : (enabledItemIndices[0] ?? -1);
          const targetItem =
            targetIndex >= 0 ? menu.items[targetIndex] : undefined;
          if (
            targetItem &&
            (targetItem.type ?? "item") === "item" &&
            !targetItem.disabled
          ) {
            event.preventDefault();
            closeMenu();
            targetItem.onSelect?.();
          }
          break;
        }
        default:
          break;
      }
    };

    window.addEventListener("blur", handleBlur);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("blur", handleBlur);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [menu, activeIndex, enabledItemIndices, closeMenu]);

  const contextValue = useMemo<ContextMenuContextValue>(
    () => ({
      openMenu,
      closeMenu,
      isOpen: menu !== null,
    }),
    [openMenu, closeMenu, menu],
  );

  const menuPoint = useMemo(
    () => (menu ? { x: menu.x, y: menu.y } : null),
    [menu],
  );

  const hasHeader = Boolean(menu?.meta?.title || menu?.meta?.subtitle);
  const ariaLabel =
    typeof menu?.meta?.title === "string" && menu.meta.title
      ? menu.meta.title
      : "Context menu";

  return (
    <ContextMenuContext.Provider value={contextValue}>
      {children}
      <PopoverShell
        open={menu !== null}
        onClose={closeMenu}
        point={menuPoint}
        role="menu"
        ariaLabel={ariaLabel}
        minWidth={188}
        className="max-h-[min(420px,calc(100dvh-16px))] max-w-[280px] p-1"
      >
        {menu ? (
          <div
            aria-orientation="vertical"
            data-context-menu="true"
            data-context-menu-key={menu.meta?.key}
            onContextMenu={(event) => {
              event.preventDefault();
              event.stopPropagation();
            }}
          >
            {hasHeader ? (
              <div className="px-2.5 py-1.5">
                {menu.meta?.title ? (
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-ink-primary">
                    {menu.meta.icon ? (
                      <span className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center text-ink-muted">
                        {menu.meta.icon}
                      </span>
                    ) : null}
                    <span className="truncate">{menu.meta.title}</span>
                  </div>
                ) : null}
                {menu.meta?.subtitle ? (
                  <div className="mt-0.5 truncate text-xs text-ink-muted">
                    {menu.meta.subtitle}
                  </div>
                ) : null}
              </div>
            ) : null}
            {menu.items.map((item, index) => {
              const itemType = item.type ?? "item";
              const key = item.id ?? `${itemType}-${index}`;
              if (itemType === "divider") {
                return (
                  <div
                    key={key}
                    role="separator"
                    className="my-1 h-px bg-divider"
                  />
                );
              }
              if (itemType === "label") {
                return (
                  <div
                    key={key}
                    role="presentation"
                    className="px-2.5 py-1 text-xs font-medium uppercase tracking-wider text-ink-muted"
                  >
                    {item.label ?? ""}
                  </div>
                );
              }
              const isDisabled = item.disabled === true;
              const isActive = activeIndex === index && !isDisabled;
              const baseClass =
                "flex w-full items-center gap-2 rounded-opt-sm px-2.5 py-1.5 text-left text-xs transition-colors duration-100 select-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ink-subtle";
              const stateClass = isDisabled
                ? "cursor-not-allowed text-ink-muted opacity-60"
                : isActive
                  ? item.danger
                    ? "cursor-pointer bg-[var(--gab-status-danger-bg)] text-[var(--gab-status-danger-fg)]"
                    : "cursor-pointer bg-accent-bg text-accent-fg"
                  : item.danger
                    ? "cursor-pointer text-[var(--gab-status-danger-fg)] hover:bg-[var(--gab-status-danger-bg)]"
                    : "cursor-pointer text-ink-secondary hover:bg-surface-hover hover:text-ink-primary";
              return (
                <button
                  key={key}
                  type="button"
                  role="menuitem"
                  disabled={isDisabled}
                  aria-disabled={isDisabled ? true : undefined}
                  data-active={isActive ? "true" : undefined}
                  data-context-menu-item={item.id ?? String(index)}
                  onMouseEnter={() => {
                    if (!isDisabled) setActiveIndex(index);
                  }}
                  onClick={(event) => {
                    event.stopPropagation();
                    if (isDisabled) return;
                    closeMenu();
                    item.onSelect?.();
                  }}
                  className={[baseClass, stateClass].filter(Boolean).join(" ")}
                >
                  {item.icon ? (
                    <span className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center">
                      {item.icon}
                    </span>
                  ) : item.checked ? (
                    <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  ) : (
                    <span
                      className="inline-block h-3.5 w-3.5 shrink-0"
                      aria-hidden="true"
                    />
                  )}
                  <span className="min-w-0 flex-1 truncate">
                    {item.label ?? ""}
                  </span>
                  {item.hint ? (
                    <span className="ml-auto shrink-0 font-mono text-xs text-ink-muted">
                      {item.hint}
                    </span>
                  ) : null}
                  {item.checked && item.icon ? (
                    <Check
                      className="h-3.5 w-3.5 shrink-0 text-accent-fg"
                      aria-hidden="true"
                    />
                  ) : null}
                </button>
              );
            })}
          </div>
        ) : null}
      </PopoverShell>
    </ContextMenuContext.Provider>
  );
}

export function useContextMenu(): ContextMenuContextValue {
  const ctx = useContext(ContextMenuContext);
  if (!ctx) {
    throw new Error("useContextMenu must be used within ContextMenuProvider");
  }
  return ctx;
}
