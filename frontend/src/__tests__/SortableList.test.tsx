import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SortableList,
  reorderArray,
  type SortableListItemControls,
} from "../components/common/SortableList.js";

interface TestItem {
  id: string;
  label: string;
}

const ITEM_A: TestItem = { id: "a", label: "Alpha" };
const ITEM_B: TestItem = { id: "b", label: "Beta" };
const ITEM_C: TestItem = { id: "c", label: "Gamma" };
const ITEMS: TestItem[] = [ITEM_A, ITEM_B, ITEM_C];

type ReorderHandler = (
  nextItems: TestItem[],
  meta: { fromIndex: number; toIndex: number },
) => void;

function renderTestList(
  items: TestItem[],
  options: {
    disabled?: boolean;
    lumaFocus?: boolean;
    emptyState?: ReactNode;
  } = {},
) {
  const onReorder = vi.fn<ReorderHandler>();
  const controls: SortableListItemControls[] = [];

  const view = render(
    <SortableList
      items={items}
      getKey={(item) => item.id}
      onReorder={onReorder}
      disabled={options.disabled}
      lumaFocus={options.lumaFocus}
      emptyState={options.emptyState}
      ariaLabel="测试列表"
      renderItem={(item, control) => {
        controls[control.index] = control;
        return (
          <div>
            <span>{item.label}</span>
            <button type="button" {...control.dragHandleProps} />
          </div>
        );
      }}
    />,
  );

  return { ...view, onReorder, controls };
}

afterEach(() => {
  cleanup();
});

describe("reorderArray", () => {
  it("moves items forward and backward without mutating the input array", () => {
    const input = Object.freeze(["a", "b", "c", "d"]);

    const forward = reorderArray(input, 0, 2);
    expect(forward).toEqual(["b", "c", "a", "d"]);
    expect(forward).not.toBe(input);

    const backward = reorderArray(input, 3, 1);
    expect(backward).toEqual(["a", "d", "b", "c"]);
    expect(input).toEqual(["a", "b", "c", "d"]);
  });

  it("returns a fresh unchanged copy when fromIndex equals toIndex", () => {
    const input = Object.freeze(["a", "b", "c"]);
    const result = reorderArray(input, 1, 1);

    expect(result).toEqual(["a", "b", "c"]);
    expect(result).not.toBe(input);
    expect(input).toEqual(["a", "b", "c"]);
  });

  it("safely ignores out-of-bounds indices", () => {
    const input = Object.freeze(["a", "b", "c"]);

    expect(reorderArray(input, -1, 1)).toEqual(["a", "b", "c"]);
    expect(reorderArray(input, 3, 1)).toEqual(["a", "b", "c"]);
    expect(reorderArray(input, 1, -1)).toEqual(["a", "b", "c"]);
    expect(reorderArray(input, 1, 3)).toEqual(["a", "b", "c"]);
    expect(input).toEqual(["a", "b", "c"]);
  });
});

describe("SortableList", () => {
  it("renders the emptyState when items are empty", () => {
    renderTestList([], { emptyState: <div>暂无步骤</div> });

    expect(screen.getByText("暂无步骤")).toBeInTheDocument();
    expect(screen.queryAllByRole("listitem")).toHaveLength(0);
  });

  it("reorders through keyboard ArrowDown, ArrowUp, Home and End on drag handles", () => {
    const { container, onReorder } = renderTestList(ITEMS);
    const handles = Array.from(
      container.querySelectorAll<HTMLElement>('[data-drag-handle="true"]'),
    );
    expect(handles).toHaveLength(3);

    fireEvent.keyDown(handles[0]!, { key: "ArrowDown" });
    expect(onReorder).toHaveBeenLastCalledWith(
      [ITEM_B, ITEM_A, ITEM_C],
      { fromIndex: 0, toIndex: 1 },
    );

    onReorder.mockClear();
    fireEvent.keyDown(handles[0]!, { key: "End" });
    expect(onReorder).toHaveBeenLastCalledWith(
      [ITEM_B, ITEM_C, ITEM_A],
      { fromIndex: 0, toIndex: 2 },
    );

    onReorder.mockClear();
    fireEvent.keyDown(handles[1]!, { key: "ArrowUp" });
    expect(onReorder).toHaveBeenLastCalledWith(
      [ITEM_B, ITEM_A, ITEM_C],
      { fromIndex: 1, toIndex: 0 },
    );

    onReorder.mockClear();
    fireEvent.keyDown(handles[2]!, { key: "Home" });
    expect(onReorder).toHaveBeenLastCalledWith(
      [ITEM_C, ITEM_A, ITEM_B],
      { fromIndex: 2, toIndex: 0 },
    );
  });

  it("does not reorder on keyboard events at list boundaries", () => {
    const { container, onReorder } = renderTestList(ITEMS);
    const handles = Array.from(
      container.querySelectorAll<HTMLElement>('[data-drag-handle="true"]'),
    );

    fireEvent.keyDown(handles[0]!, { key: "ArrowUp" });
    fireEvent.keyDown(handles[0]!, { key: "Home" });
    fireEvent.keyDown(handles[2]!, { key: "ArrowDown" });
    fireEvent.keyDown(handles[2]!, { key: "End" });

    expect(onReorder).not.toHaveBeenCalled();
  });

  it("reorders via controls.moveUp and controls.moveDown and respects boundaries", () => {
    const { onReorder, controls } = renderTestList(ITEMS);
    expect(controls).toHaveLength(3);

    act(() => {
      controls[0]!.moveUp();
    });
    expect(onReorder).not.toHaveBeenCalled();

    act(() => {
      controls[0]!.moveDown();
    });
    expect(onReorder).toHaveBeenLastCalledWith(
      [ITEM_B, ITEM_A, ITEM_C],
      { fromIndex: 0, toIndex: 1 },
    );

    onReorder.mockClear();
    act(() => {
      controls[2]!.moveDown();
    });
    expect(onReorder).not.toHaveBeenCalled();

    act(() => {
      controls[2]!.moveUp();
    });
    expect(onReorder).toHaveBeenLastCalledWith(
      [ITEM_A, ITEM_C, ITEM_B],
      { fromIndex: 2, toIndex: 1 },
    );
  });

  it("blocks keyboard and helper reorder actions when disabled", () => {
    const { container, onReorder, controls } = renderTestList(ITEMS, {
      disabled: true,
    });
    expect(screen.getByRole("list")).toHaveAttribute("aria-disabled", "true");
    expect(controls.every((control) => control.disabled)).toBe(true);

    const handles = container.querySelectorAll<HTMLElement>('[data-drag-handle="true"]');
    fireEvent.keyDown(handles[0]!, { key: "ArrowDown" });
    fireEvent.keyDown(handles[0]!, { key: "End" });

    act(() => {
      controls[0]!.moveDown();
      controls[2]!.moveUp();
    });

    expect(onReorder).not.toHaveBeenCalled();
  });

  it("applies optical-luma classes by default and omits them when lumaFocus is false", () => {
    const first = renderTestList(ITEMS);
    expect(screen.getByRole("list")).toHaveClass("optical-luma-list");
    for (const item of screen.getAllByRole("listitem")) {
      expect(item).toHaveClass("optical-luma-item");
    }
    first.unmount();

    renderTestList(ITEMS, { lumaFocus: false });
    expect(screen.getByRole("list")).not.toHaveClass("optical-luma-list");
    for (const item of screen.getAllByRole("listitem")) {
      expect(item).not.toHaveClass("optical-luma-item");
    }
  });
});
