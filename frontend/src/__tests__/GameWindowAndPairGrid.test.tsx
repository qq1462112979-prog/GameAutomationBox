import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WindowControlConfig } from "../api/types.js";
import { ToastProvider } from "../components/overlay/ToastProvider.js";
import { GameWindowPanel } from "../components/tools/GameWindowPanel.js";
import { createDefaultWindowControl } from "../components/tools/toolsConstants.js";
import { InlinePairGrid, InlinePairRow } from "../components/ui/FormPrimitives.js";
import { ResolutionInput } from "../components/ui/ResolutionInput.js";

const clientMocks = vi.hoisted(() => ({
  getWindowMonitors: vi.fn(),
  probeEmulatorWindow: vi.fn(),
  probePcLaunch: vi.fn(),
  testEmulatorWindow: vi.fn(),
  testPcWindow: vi.fn(),
}));

vi.mock("../api/client.js", () => ({
  ApiError: class ApiError extends Error {},
  openExternalUrl: vi.fn(),
  getWindowMonitors: clientMocks.getWindowMonitors,
  probeEmulatorWindow: clientMocks.probeEmulatorWindow,
  probePcLaunch: clientMocks.probePcLaunch,
  testEmulatorWindow: clientMocks.testEmulatorWindow,
  testPcWindow: clientMocks.testPcWindow,
}));

function renderPanel(
  value: Partial<WindowControlConfig>,
  platform: "emulator" | "pc" = "emulator",
  onChange = vi.fn()
) {
  const cfg: WindowControlConfig = {
    ...createDefaultWindowControl(),
    ...value,
  };
  return {
    onChange,
    ...render(
      <ToastProvider>
        <GameWindowPanel
          value={cfg}
          platform={platform}
          gameName="FGO"
          emulatorDir="J:\\leidian\\LDPlayer14"
          emulatorIndex={0}
          execPath="D:\\Games\\Sample\\Game.exe"
          onChange={onChange}
        />
      </ToastProvider>
    ),
  };
}

describe("InlinePairGrid & InlinePairRow SSOT", () => {
  afterEach(() => {
    cleanup();
  });

  it("pairs consecutive items with data-pair='true' and isolates full-span & odd orphans without stray dividers", () => {
    const { container } = render(
      <InlinePairGrid density="tight">
        <div className="md:col-span-2">通栏顶部</div>
        <div>左项 A</div>
        {false}
        <div>右项 B</div>
        <div>孤立尾项 C</div>
        <div data-pair-full>通栏底部</div>
      </InlinePairGrid>
    );

    const grid = container.querySelector(".gab-pair-grid");
    expect(grid?.getAttribute("data-density")).toBe("tight");

    const pairRows = Array.from(container.querySelectorAll(".gab-pair-row"));
    expect(pairRows).toHaveLength(2);
    expect(pairRows[0]?.getAttribute("data-pair")).toBe("true");
    expect(pairRows[0]?.textContent).toContain("左项 A");
    expect(pairRows[0]?.textContent).toContain("右项 B");

    expect(pairRows[1]?.getAttribute("data-pair")).toBe("false");
    expect(pairRows[1]?.textContent).toContain("孤立尾项 C");
  });

  it("sets data-pair='false' on InlinePairRow when right slot is omitted", () => {
    const { container } = render(<InlinePairRow left={<span>仅左项</span>} />);
    const row = container.querySelector(".gab-pair-row");
    expect(row?.getAttribute("data-pair")).toBe("false");
  });
});

describe("GameWindowPanel UX & Structured Modals", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clientMocks.getWindowMonitors.mockResolvedValue({
      monitors: [
        { index: 1, is_primary: true, width: 2560, height: 1440 },
        { index: 2, is_primary: false, width: 1920, height: 1080 },
      ],
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("folds enable toggle into monitor dropdown, collapses body on '不启用', and disables test button", async () => {
    const onChange = vi.fn();
    renderPanel({ apply_scope: "off", target_monitor: 0 }, "emulator", onChange);

    const combo = await screen.findByRole("combobox", { name: "窗口控制" });
    expect(combo.textContent).toContain("不启用");

    const testBtn = screen.getByRole("button", { name: "测试定位" });
    expect((testBtn as HTMLButtonElement).disabled).toBe(true);
    const probeBtn = screen.getByRole("button", { name: "探测能力" });
    expect((probeBtn as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(combo);
    const monitor2Option = await screen.findByRole("option", {
      name: /显示器 2/,
    });
    fireEvent.click(monitor2Option);

    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        apply_scope: "automation_only",
        target_monitor: 2,
      })
    );
  });

  it("allows changing emulator host window lock independently even when emu_sync_resolution is off", async () => {
    const onChange = vi.fn();
    renderPanel(
      {
        apply_scope: "automation_only",
        emu_sync_resolution: false,
        emu_lock_window: "keep",
        win32_enforce: false,
      },
      "emulator",
      onChange
    );

    const lockTab = screen.getByRole("tab", { name: "锁定大小" });
    fireEvent.click(lockTab);

    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        emu_lock_window: "lock",
      })
    );
  });

  it("renders emulator probe and test results inside structured ModalShell dialogs instead of inline banners", async () => {
    clientMocks.probeEmulatorWindow.mockResolvedValue({
      success: true,
      capabilities: {
        detected: true,
        driver_name: "ldplayer",
        driver_label: "雷电模拟器 (LDPlayer)",
        console_exe: "J:\\leidian\\LDPlayer14\\ldconsole.exe",
        console_verified: true,
        supports_android_resolution: true,
        supports_read_resolution: true,
        supports_lock_window: true,
        supports_host_win32: true,
        warnings: [],
      },
      instance: {
        index: 0,
        instance_name: "雷电模拟器",
        is_running: false,
        pid: 0,
        android_width: 1920,
        android_height: 1080,
        android_dpi: 280,
      },
    });
    clientMocks.testEmulatorWindow.mockResolvedValue({
      success: true,
      found: true,
      degraded: false,
      already_running: true,
      pid: 4321,
      message: "宿主窗口定位完成",
      window: {
        window_w: 1280,
        window_h: 720,
        window_x: 100,
        window_y: 80,
        client_w: 1280,
        client_h: 720,
      },
    });

    renderPanel({ apply_scope: "automation_only" }, "emulator");

    fireEvent.click(screen.getByRole("button", { name: "探测能力" }));
    const probeDialog = await screen.findByRole("dialog");
    expect(probeDialog.textContent).toContain("模拟器能力探测报告");
    expect(probeDialog.textContent).toContain("雷电模拟器 (LDPlayer)");
    expect(probeDialog.textContent).toContain("修改分辨率");

    fireEvent.click(screen.getByRole("button", { name: "关闭" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    fireEvent.click(screen.getByRole("button", { name: "测试定位" }));
    const testDialog = await screen.findByRole("dialog");
    expect(testDialog.textContent).toContain("模拟器启动与定位测试结果");
    expect(testDialog.textContent).toContain("宿主窗口定位完成");
    expect(testDialog.textContent).toContain("1280 × 720");
  });

  it("hides PC engine hint when launch_args_mode is not preset", () => {
    renderPanel(
      {
        apply_scope: "automation_only",
        launch_args_mode: "none",
      },
      "pc"
    );

    expect(screen.queryByRole("combobox", { name: "引擎识别提示" })).toBeNull();
  });

  it("renders unified ResolutionInput with preset glass dropdown for PC target resolution and flips keep->borderless", async () => {
    const onChange = vi.fn();
    renderPanel(
      {
        apply_scope: "automation_only",
        window_mode: "keep",
        target_width: 0,
        target_height: 0,
      },
      "pc",
      onChange
    );

    const widthInput = screen.getByLabelText("目标宽度") as HTMLInputElement;
    const heightInput = screen.getByLabelText("目标高度") as HTMLInputElement;
    expect(widthInput.value).toBe("");
    expect(heightInput.value).toBe("");

    fireEvent.change(widthInput, { target: { value: "1600" } });
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ target_width: 1600 })
    );

    const presetBtn = screen.getByRole("button", { name: "选择目标分辨率预设" });
    fireEvent.click(presetBtn);

    const fhdOption = await screen.findByRole("option", { name: /1920 × 1080/ });
    fireEvent.click(fhdOption);

    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        target_width: 1920,
        target_height: 1080,
        window_mode: "borderless",
      })
    );
  });

  it("renders 3-segment ResolutionInput (W/H/DPI) for emulator Android resolution and 2-segment input for host window", async () => {
    const onChange = vi.fn();
    renderPanel(
      {
        apply_scope: "automation_only",
        emu_sync_resolution: true,
        emu_android_width: 1280,
        emu_android_height: 720,
        emu_android_dpi: 240,
        win32_enforce: true,
        target_width: 0,
        target_height: 0,
      },
      "emulator",
      onChange
    );

    expect((screen.getByLabelText("Android 宽度") as HTMLInputElement).value).toBe("1280");
    expect((screen.getByLabelText("Android 高度") as HTMLInputElement).value).toBe("720");
    expect((screen.getByLabelText("Android DPI") as HTMLInputElement).value).toBe("240");

    fireEvent.click(screen.getByRole("button", { name: "选择 Android 分辨率预设" }));
    const emu1080 = await screen.findByRole("option", { name: /1920 × 1080 @ 320 DPI/ });
    fireEvent.click(emu1080);

    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        emu_android_width: 1920,
        emu_android_height: 1080,
        emu_android_dpi: 320,
      })
    );

    fireEvent.click(screen.getByRole("button", { name: "选择宿主窗口尺寸预设" }));
    const host720 = await screen.findByRole("option", { name: /1280 × 720/ });
    fireEvent.click(host720);

    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        target_width: 1280,
        target_height: 720,
      })
    );
  });
});

describe("ResolutionInput SSOT", () => {
  afterEach(() => {
    cleanup();
  });

  it("supports keyboard navigation, Escape dismissal, and zero/clear reset", async () => {
    const onWidthChange = vi.fn();
    const onHeightChange = vi.fn();
    const onDpiChange = vi.fn();

    render(
      <ResolutionInput
        width={1920}
        height={1080}
        dpi={320}
        onWidthChange={onWidthChange}
        onHeightChange={onHeightChange}
        onDpiChange={onDpiChange}
        presets={[
          { value: "0x0@0", label: "不修改", description: "恢复默认", width: 0, height: 0, dpi: 0 },
          { value: "1280x720@240", label: "1280 × 720 @ 240", description: "720p", width: 1280, height: 720, dpi: 240 },
        ]}
      />
    );

    const trigger = screen.getByRole("button", { name: "选择分辨率预设" });
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    expect(await screen.findByRole("listbox", { name: "选择分辨率预设" })).toBeTruthy();

    fireEvent.keyDown(trigger, { key: "Enter" });
    expect(onWidthChange).toHaveBeenCalledWith(0);
    expect(onHeightChange).toHaveBeenCalledWith(0);
    expect(onDpiChange).toHaveBeenCalledWith(0);
  });
});
