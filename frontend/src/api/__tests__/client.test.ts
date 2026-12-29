import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getApiEndpointRevision,
  getGameIconUrl,
  getToolIconUrl,
  resolveApiUrl,
  setApiBaseUrl,
  setRemoteAuthToken,
  subscribeApiEndpointRevision,
} from "../client.js";

describe("API client endpoint resolution", () => {
  beforeEach(() => {
    setApiBaseUrl(null);
    setRemoteAuthToken(null);
  });

  afterEach(() => {
    setApiBaseUrl(null);
    setRemoteAuthToken(null);
  });

  it("resolves relative paths against apiBaseUrl and keeps absolute URLs untouched", () => {
    expect(resolveApiUrl("/api/tools")).toBe("/api/tools");
    setApiBaseUrl("http://192.168.1.50:8765/");
    expect(resolveApiUrl("/api/tools")).toBe("http://192.168.1.50:8765/api/tools");
    expect(resolveApiUrl("https://example.com/api/tools")).toBe(
      "https://example.com/api/tools"
    );
  });

  it("prepends apiBaseUrl and token to tool/game icon URLs for standalone Android WebView", () => {
    setApiBaseUrl("http://192.168.1.50:8765");
    setRemoteAuthToken("secret-token", { remember: false });

    const toolUrl = getToolIconUrl("tool-1", 7, 128);
    expect(toolUrl).toBe(
      "http://192.168.1.50:8765/api/tools/tool-1/icon?size=128&v=7&token=secret-token"
    );

    const gameUrl = getGameIconUrl({
      path: "D:\\Games\\Sample\\game.exe",
      size: 128,
      v: 3,
    });
    expect(gameUrl).toContain("http://192.168.1.50:8765/api/games/icon?");
    expect(gameUrl).toContain("size=128");
    expect(gameUrl).toContain("v=3");
    expect(gameUrl).toContain("token=secret-token");
  });

  it("increments the endpoint revision and notifies subscribers on base URL/token changes", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeApiEndpointRevision(listener);
    const before = getApiEndpointRevision();

    setApiBaseUrl("http://192.168.1.50:8765");
    expect(getApiEndpointRevision()).toBe(before + 1);
    expect(listener).toHaveBeenCalledTimes(1);

    setRemoteAuthToken("token-a", { remember: false });
    expect(getApiEndpointRevision()).toBe(before + 2);
    expect(listener).toHaveBeenCalledTimes(2);

    unsubscribe();
    setApiBaseUrl(null);
    expect(listener).toHaveBeenCalledTimes(2);
  });
});
