import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ContextMenuProvider,
  buildEditableContextMenuItems,
  useContextMenu,
  type ContextMenuItem,
} from "../components/common/ContextMenu.js";
import { FlowPicker } from "../components/common/FlowPicker.js";
import { TimePicker, normalizeTimeStr } from "../components/common/TimePicker.js";
import { GameIcon, ToolAvatar } from "../lib/icons.js";

vi.mock("../api/client.js", () => {
  const buildQuery = (params: Record<string, string | number | undefined>): string => {
    const entries = Object.entries(params)
      .filter(([, value]) => value !== undefined && String(value).trim() !== "")
      .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
    return entries.length > 0 ? `?${entries.join("&")}` : "";
  };

  return {
    getGameIconUrl: (params: {
      path?: string;
      package?: string;
      emu_dir?: string;
      size?: number;
      v?: string | number;
    }): string => {
      const query = buildQuery({
        path: params.path,
        package: params.package,
        emu_dir: params.emu_dir,
        size: params.size ?? 64,
        v: params.v,
      });
      return `/api/games/icon${query}`;
    },
    getToolIconUrl: (
      toolId: string,
      revision?: string | number,
      size?: number,
    ): string => {
      const query = buildQuery({ size, v: revision });
      return `/api/tools/${encodeURIComponent(toolId)}/icon${query}`;
    },
    getApiEndpointRevision: (): number => 0,
    subscribeApiEndpointRevision: (): (() => void) => () => {},
  };
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  window.localStorage.clear();
});

describe("TimePicker", () => {
  it("normalizes loose time strings and clamps invalid values to the fallback", () => {
    expect(normalizeTimeStr("5:4")).toBe("05:04");
    expect(normalizeTimeStr("0540")).toBe("05:40");
    expect(normalizeTimeStr("23：59")).toBe("23:59");
    expect(normalizeTimeStr("24:00")).toBe("08:00");
    expect(normalizeTimeStr("12:60")).toBe("08:00");
    expect(normalizeTimeStr("not-a-time", "12:30")).toBe("12:30");
    expect(normalizeTimeStr("", "07:15")).toBe("07:15");
  });

  it("opens the popover, commits hour/minute selections, and commits typed input on Enter", async () => {
    const onChange = vi.fn();
    render(
      <TimePicker
        value="08:30"
        onChange={onChange}
        ariaLabel="执行时间"
      />,
    );

    const input = screen.getByLabelText("执行时间");
    expect(input).toHaveValue("08:30");

    fireEvent.click(screen.getByRole("button", { name: "选择时间" }));
    const dialog = await screen.findByRole("dialog", {
      name: "执行时间 时间选择",
    });
    const hours = within(dialog).getByRole("group", { name: "小时" });
    const minutes = within(dialog).getByRole("group", { name: "分钟" });

    fireEvent.click(within(hours).getByRole("button", { name: "09" }));
    expect(onChange).toHaveBeenLastCalledWith("09:30");

    fireEvent.click(within(minutes).getByRole("button", { name: "45" }));
    expect(onChange).toHaveBeenLastCalledWith("09:45");
    expect(input).toHaveValue("09:45");

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    fireEvent.change(input, { target: { value: "5:6" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChange).toHaveBeenLastCalledWith("05:06");
    expect(input).toHaveValue("05:06");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});

describe("icons", () => {
  it("renders GameIcon image and falls back to a neutral SVG glyph after a load error", () => {
    const onLoadStatus = vi.fn();
    const { container } = render(
      <GameIcon
        game={{
          id: "g1",
          name: "赛博朋克",
          platform: "pc",
          game_exec_path: "D:\\Games\\Cyber\\game.exe",
        }}
        size={32}
        revision={7}
        onLoadStatus={onLoadStatus}
      />,
    );

    const img = container.querySelector("img");
    expect(img).not.toBeNull();
    const src = img?.getAttribute("src") ?? "";
    expect(src).toContain("/api/games/icon");
    expect(src).toContain("size=64");
    expect(src).toContain("v=7");
    expect(onLoadStatus).not.toHaveBeenCalled();

    if (!img) throw new Error("expected GameIcon img");
    fireEvent.error(img);

    const fallback = screen.getByRole("img", { name: "赛博朋克 图标" });
    expect(fallback.querySelector("svg")).not.toBeNull();
    expect(fallback.textContent).toBe("");
    expect(fallback).not.toHaveClass("border");
    expect(fallback).not.toHaveClass("bg-surface-2");
    expect(container.querySelector("img")).toBeNull();
    expect(onLoadStatus).toHaveBeenCalledWith("fallback");
  });

  it("renders ToolAvatar image and falls back to a neutral SVG glyph after a load error", () => {
    const { container } = render(
      <ToolAvatar
        tool={{ id: "tool-1", name: "日常脚本" }}
        size={28}
        revision={3}
      />,
    );

    const img = container.querySelector("img");
    expect(img).not.toBeNull();
    const src = img?.getAttribute("src") ?? "";
    expect(src).toContain("/api/tools/tool-1/icon");
    expect(src).toContain("v=3");

    if (!img) throw new Error("expected ToolAvatar img");
    fireEvent.error(img);

    const fallback = screen.getByRole("img", { name: "日常脚本 图标" });
    expect(fallback.querySelector("svg")).not.toBeNull();
    expect(fallback.textContent).toBe("");
    expect(fallback).not.toHaveClass("border");
    expect(fallback).not.toHaveClass("bg-surface-2");
    expect(container.querySelector("img")).toBeNull();
  });
});

interface ContextMenuHarnessProps {
  readonly onSelect: () => void;
}

function ContextMenuHarness({ onSelect }: ContextMenuHarnessProps) {
  const { openMenu, isOpen } = useContextMenu();
  const items: readonly ContextMenuItem[] = [
    { id: "copy-link", label: "复制链接", onSelect },
    { id: "divider-1", type: "divider" },
    { id: "delete", label: "删除", danger: true, onSelect },
  ];

  return (
    <div
      data-testid="context-menu-target"
      onContextMenu={(event) => {
        event.preventDefault();
        openMenu(event, items, { title: "操作", key: "parity-test" });
      }}
    >
      {isOpen ? "菜单已打开" : "菜单已关闭"}
    </div>
  );
}

describe("ContextMenu", () => {
  it("opens on right-click, runs the item handler on click, and closes on Escape", async () => {
    const onSelect = vi.fn();
    render(
      <ContextMenuProvider>
        <ContextMenuHarness onSelect={onSelect} />
      </ContextMenuProvider>,
    );

    const target = screen.getByTestId("context-menu-target");
    fireEvent.contextMenu(target, { clientX: 120, clientY: 80 });

    const menu = await screen.findByRole("menu", { name: "操作" });
    expect(within(menu).getByRole("menuitem", { name: "复制链接" })).toBeInTheDocument();
    expect(within(menu).getByRole("separator")).toBeInTheDocument();

    fireEvent.click(within(menu).getByRole("menuitem", { name: "复制链接" }));
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(screen.getByTestId("context-menu-target")).toHaveTextContent("菜单已关闭");

    fireEvent.contextMenu(target, { clientX: 40, clientY: 60 });
    expect(await screen.findByRole("menu", { name: "操作" })).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    });
    expect(screen.getByTestId("context-menu-target")).toHaveTextContent("菜单已关闭");
  });

  it("builds clipboard and bulk edit items for editable targets", () => {
    const input = document.createElement("input");
    input.type = "text";
    input.value = "hello world";
    document.body.appendChild(input);

    try {
      input.setSelectionRange(0, 5);
      const items = buildEditableContextMenuItems(input);
      const actionable = items.filter((item) => (item.type ?? "item") === "item");
      expect(actionable.map((item) => item.label)).toEqual([
        "剪切",
        "复制",
        "粘贴",
        "全选",
        "清空内容",
      ]);
      expect(items.some((item) => item.type === "divider")).toBe(true);

      const byId = new Map(items.map((item) => [item.id ?? "", item]));
      expect(byId.get("editable-cut")?.disabled).toBe(false);
      expect(byId.get("editable-copy")?.disabled).toBe(false);
      expect(byId.get("editable-paste")?.disabled).toBe(false);
      expect(byId.get("editable-select-all")?.disabled).toBe(false);
      expect(byId.get("editable-clear")?.disabled).toBe(false);

      input.readOnly = true;
      const readOnlyItems = buildEditableContextMenuItems(input);
      const readOnlyById = new Map(
        readOnlyItems.map((item) => [item.id ?? "", item]),
      );
      expect(readOnlyById.get("editable-cut")?.disabled).toBe(true);
      expect(readOnlyById.get("editable-copy")?.disabled).toBe(false);
      expect(readOnlyById.get("editable-paste")?.disabled).toBe(true);
      expect(readOnlyById.get("editable-clear")?.disabled).toBe(true);
    } finally {
      input.remove();
    }
  });
});

const FLOW_GAMES = [
  { id: "g1", name: "游戏甲", platform: "pc" },
  { id: "g2", name: "游戏乙", platform: "pc" },
];

const FLOW_TOOLS = [
  { id: "t1", name: "脚本一", game_id: "g1", adapter_id: "generic" },
  { id: "t2", name: "脚本二", game_id: "g1", adapter_id: "generic" },
  { id: "t3", name: "脚本三", game_id: "g2", adapter_id: "generic" },
  { id: "t4", name: "脚本四", game_id: "g2", adapter_id: "generic" },
  { id: "t5", name: "未归类脚本", game_id: "missing", adapter_id: "generic" },
];

describe("FlowPicker", () => {
  it("renders two-pane game to tool grouping and emits the selected tool", async () => {
    const onChange = vi.fn();
    render(
      <FlowPicker
        games={FLOW_GAMES}
        tools={FLOW_TOOLS}
        onChange={onChange}
        value={null}
        ariaLabel="选择流程"
      />,
    );

    fireEvent.click(screen.getByRole("combobox", { name: "选择流程" }));
    const dialog = await screen.findByRole("dialog", { name: "选择流程" });
    const groups = within(dialog).getByRole("group", { name: "游戏与分类" });
    const options = within(dialog).getByRole("group", { name: "可选流程" });

    expect(within(groups).getByRole("button", { name: /游戏甲/ })).toHaveTextContent("2");
    expect(within(groups).getByRole("button", { name: /游戏乙/ })).toHaveTextContent("2");
    expect(within(groups).getByRole("button", { name: /未归类/ })).toHaveTextContent("1");
    expect(within(options).getByRole("button", { name: /脚本一/ })).toBeInTheDocument();
    expect(within(options).getByRole("button", { name: /脚本二/ })).toBeInTheDocument();
    expect(within(options).queryByRole("button", { name: /脚本三/ })).not.toBeInTheDocument();

    fireEvent.click(within(groups).getByRole("button", { name: /游戏乙/ }));
    await waitFor(() => {
      expect(within(options).getByRole("button", { name: /脚本三/ })).toBeInTheDocument();
    });
    expect(within(options).getByRole("button", { name: /脚本四/ })).toBeInTheDocument();
    expect(within(options).queryByRole("button", { name: /脚本一/ })).not.toBeInTheDocument();

    fireEvent.click(within(options).getByRole("button", { name: /脚本三/ }));
    expect(onChange).toHaveBeenCalledWith({ targetType: "tool", targetId: "t3" });
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "选择流程" })).not.toBeInTheDocument();
    });
  });
});
