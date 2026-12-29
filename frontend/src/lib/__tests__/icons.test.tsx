import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setApiBaseUrl, setRemoteAuthToken } from "../../api/client.js";
import { GameIcon, ToolAvatar } from "../icons.js";

describe("host icon loading (no monogram fallback)", () => {
  beforeEach(() => {
    setApiBaseUrl(null);
    setRemoteAuthToken(null);
  });

  afterEach(() => {
    cleanup();
    setApiBaseUrl(null);
    setRemoteAuthToken(null);
  });

  it("GameIcon renders a neutral SVG glyph fallback (no 2-letter monogram) and retries on host/token change", () => {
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
      />
    );

    let img = container.querySelector("img");
    expect(img).not.toBeNull();
    expect(img?.getAttribute("src")).toBe(
      "/api/games/icon?path=D%3A%5CGames%5CCyber%5Cgame.exe&size=64&v=7"
    );

    act(() => {
      setApiBaseUrl("http://192.168.1.50:8765");
    });
    img = container.querySelector("img");
    expect(img?.getAttribute("src")).toContain(
      "http://192.168.1.50:8765/api/games/icon?"
    );

    act(() => {
      setRemoteAuthToken("tok-1", { remember: false });
    });
    img = container.querySelector("img");
    expect(img?.getAttribute("src")).toContain("token=tok-1");
    if (!img) throw new Error("expected GameIcon img");

    fireEvent.error(img);

    const fallback = screen.getByRole("img", { name: "赛博朋克 图标" });
    expect(fallback.querySelector("svg")).not.toBeNull();
    expect(fallback.textContent).toBe("");
    expect(fallback).toHaveClass("text-ink-tertiary");
    expect(fallback).not.toHaveClass("border");
    expect(fallback).not.toHaveClass("bg-surface-2");
    expect(container.querySelector("img")).toBeNull();
    expect(onLoadStatus).toHaveBeenCalledWith("fallback");

    // Changing auth token re-attempts the real host URL instead of staying stuck on fallback.
    act(() => {
      setRemoteAuthToken("tok-2", { remember: false });
    });
    const retried = container.querySelector("img");
    expect(retried).not.toBeNull();
    expect(retried?.getAttribute("src")).toContain("token=tok-2");
  });

  it("GameIcon without an extractable path renders the neutral glyph immediately", () => {
    const onLoadStatus = vi.fn();
    const { container } = render(
      <GameIcon game={{ id: "g2", name: "原神" }} onLoadStatus={onLoadStatus} />
    );

    expect(container.querySelector("img")).toBeNull();
    const fallback = screen.getByRole("img", { name: "原神 图标" });
    expect(fallback.querySelector("svg")).not.toBeNull();
    expect(fallback.textContent).toBe("");
    expect(fallback).not.toHaveClass("border");
    expect(onLoadStatus).toHaveBeenCalledWith("fallback");
  });

  it("ToolAvatar renders a neutral SVG glyph fallback and retries with apiBaseUrl + token", () => {
    const { container } = render(
      <ToolAvatar
        tool={{ id: "tool-1", name: "日常脚本" }}
        size={28}
        revision={3}
      />
    );

    let img = container.querySelector("img");
    expect(img).not.toBeNull();
    expect(img?.getAttribute("src")).toBe("/api/tools/tool-1/icon?size=64&v=3");

    act(() => {
      setApiBaseUrl("http://10.0.0.8:8765");
      setRemoteAuthToken("tok-abc", { remember: false });
    });
    img = container.querySelector("img");
    expect(img?.getAttribute("src")).toBe(
      "http://10.0.0.8:8765/api/tools/tool-1/icon?size=64&v=3&token=tok-abc"
    );
    if (!img) throw new Error("expected ToolAvatar img");

    fireEvent.error(img);
    const fallback = screen.getByRole("img", { name: "日常脚本 图标" });
    expect(fallback.querySelector("svg")).not.toBeNull();
    expect(fallback.textContent).toBe("");
    expect(fallback).toHaveClass("text-ink-tertiary");
    expect(fallback).not.toHaveClass("border");
    expect(fallback).not.toHaveClass("bg-surface-2");
    expect(container.querySelector("img")).toBeNull();

    act(() => {
      setRemoteAuthToken("tok-def", { remember: false });
    });
    const retried = container.querySelector("img");
    expect(retried).not.toBeNull();
    expect(retried?.getAttribute("src")).toContain("token=tok-def");
  });
});
