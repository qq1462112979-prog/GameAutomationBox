import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../App.js";
import { OpticalProvider, type OpticalConfig } from "../optical/react/index.js";

const GAB_DEFAULTS: OpticalConfig = {
  theme: "oled",
  prism: "on",
  ambient: "off",
  font: "geist",
};

function renderShell() {
  return render(
    <OpticalProvider defaults={GAB_DEFAULTS} storageKey="optical-lens-config-v3">
      <App />
    </OpticalProvider>
  );
}

function installFetchMock() {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/api/remote/auth-status")) {
      return {
        ok: true,
        status: 200,
        statusText: "OK",
        json: async () => ({
          is_local: true,
          auth_required: false,
          authenticated: true,
          remote_enabled: false,
        }),
      } as Response;
    }
    if (url.includes("/api/system/instance-info")) {
      return {
        ok: true,
        status: 200,
        statusText: "OK",
        json: async () => ({
          pid: 4242,
          base_dir: "/srv/gab",
          is_admin: true,
          web_exists: true,
          running_tools_count: 3,
          queue_running: true,
        }),
      } as Response;
    }
    return {
      ok: false,
      status: 404,
      statusText: "Not Found",
      json: async () => ({ detail: "Not found" }),
    } as Response;
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("GAB Phase 0 Optical Foundation Shell", () => {
  beforeEach(() => {
    window.localStorage.clear();
    for (const attr of [
      "data-theme",
      "data-prism",
      "data-ambient",
      "data-font",
      "data-optical-reduced",
      "data-overlay-open",
    ]) {
      document.documentElement.removeAttribute(attr);
    }
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    window.localStorage.clear();
  });

  it("renders the Phase 0 shell and loads backend telemetry", async () => {
    const fetchMock = installFetchMock();
    renderShell();

    expect(screen.getByText("PHASE 0 · OPTICAL LENS v3.0")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Phase 0 光学基座验证台" })).toBeInTheDocument();
    expect(screen.getByText("折叠即摘要，展开即工作台")).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByText("4242")).toBeInTheDocument();
    });

    expect(screen.getByText("4242")).toHaveClass("optical-tabular");
    expect(screen.getByText("/srv/gab")).toBeInTheDocument();

    const runningToolsValue = screen.getByText("running_tools_count").previousElementSibling;
    expect(runningToolsValue).toHaveTextContent("3");
    expect(runningToolsValue).toHaveClass("optical-tabular");

    const queueRunningValue = screen.getByText("queue_running").previousElementSibling;
    expect(queueRunningValue).toHaveTextContent("true");
    expect(queueRunningValue).toHaveClass("optical-tabular");

    const adminValue = screen.getByText("is_admin").previousElementSibling;
    expect(adminValue).toHaveTextContent("true");
    expect(adminValue).toHaveClass("optical-tabular");

    const authValue = screen.getByText(/remote_enabled=false/).previousElementSibling;
    expect(authValue).toHaveTextContent("authenticated");
    expect(authValue).toHaveClass("optical-tabular");

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/system/instance-info",
      expect.objectContaining({ credentials: "same-origin" })
    );
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/remote/auth-status",
      expect.objectContaining({ credentials: "same-origin" })
    );
  });

  it("updates data-theme when switching via OpticalSegmentedControl", async () => {
    installFetchMock();
    renderShell();

    expect(document.documentElement.dataset.theme).toBe("oled");

    fireEvent.click(screen.getByRole("radio", { name: "White" }));

    await waitFor(() => {
      expect(document.documentElement.dataset.theme).toBe("white");
    });
  });

  it("expands and collapses the OpticalCollapse workbench card", async () => {
    installFetchMock();
    renderShell();

    const toggle = screen.getByRole("button", { name: "切换工具卡片详情" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByTestId("tool-card-detail")).not.toBeInTheDocument();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(await screen.findByTestId("tool-card-detail")).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "执行模式" })).toBeInTheDocument();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await waitFor(
      () => {
        expect(screen.queryByTestId("tool-card-detail")).not.toBeInTheDocument();
      },
      { timeout: 1500 }
    );
  });

  it("applies overlay inert state when the confirmation dialog opens", async () => {
    installFetchMock();
    renderShell();

    fireEvent.click(screen.getByRole("button", { name: "打开确认弹窗" }));

    await waitFor(() => {
      expect(document.documentElement).toHaveAttribute("data-overlay-open", "true");
    });
    const viewport = document.getElementById("optical-viewport");
    expect(viewport).not.toBeNull();
    expect(viewport?.getAttribute("aria-hidden")).toBe("true");
    expect(document.querySelector(".optical-flat-nav")?.getAttribute("aria-hidden")).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    await waitFor(() => {
      expect(document.documentElement).not.toHaveAttribute("data-overlay-open");
    });
  });
});
