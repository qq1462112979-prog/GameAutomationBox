import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ToolEntry } from "../api/types.js";
import { ConfirmProvider, ToastProvider } from "../components/overlay/index.js";
import { ToolGroupCard } from "../components/tools/ToolGroupCard.js";
import { ToolUpdateActionButton } from "../components/tools/ToolUpdateActionButton.js";
import { useToolUpdateRunner } from "../hooks/useToolUpdateRunner.js";
import {
  applyAppStateConfig,
  resetConfigStore,
  resetToolUpdateStore,
  toolUpdateStore,
} from "../store/index.js";

const apiMock = vi.hoisted(() => ({
  checkAllToolsUpdate: vi.fn(),
  checkToolUpdate: vi.fn(),
  executeToolUpdate: vi.fn(),
  getToolUpdateProgress: vi.fn(),
  cancelToolUpdate: vi.fn(),
  launchToolGui: vi.fn(),
  runProcess: vi.fn(),
  stopProcess: vi.fn(),
  stopProcessWebService: vi.fn(),
  apiGet: vi.fn(),
  apiPost: vi.fn(),
}));

vi.mock("../api/client.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/client.js")>();
  return {
    ...actual,
    checkAllToolsUpdate: apiMock.checkAllToolsUpdate,
    checkToolUpdate: apiMock.checkToolUpdate,
    executeToolUpdate: apiMock.executeToolUpdate,
    getToolUpdateProgress: apiMock.getToolUpdateProgress,
    cancelToolUpdate: apiMock.cancelToolUpdate,
    launchToolGui: apiMock.launchToolGui,
    runProcess: apiMock.runProcess,
    stopProcess: apiMock.stopProcess,
    stopProcessWebService: apiMock.stopProcessWebService,
    apiGet: apiMock.apiGet,
    apiPost: apiMock.apiPost,
  };
});

function renderWithProviders(ui: ReactNode) {
  return render(
    <ToastProvider>
      <ConfirmProvider>{ui}</ConfirmProvider>
    </ToastProvider>,
  );
}

function makeTool(overrides: Partial<ToolEntry> = {}): ToolEntry {
  return {
    id: "tool_1",
    game_id: "g1",
    name: "MaaFgo",
    adapter_id: "maafgo",
    root_dir: "tools/MaaFgo",
    cli_exec_path: "MaaFgo.exe",
    gui_exec_path: "MaaFgo.exe",
    web_ui_url: "",
    require_admin: false,
    notes: "",
    update: {
      method: "github_release",
      github_repo: "owner/maafgo",
      builtin_updater_cmd: "",
      branch: "main",
      current_version: "v1.0.0",
      latest_version: "v1.2.0",
      last_check_time: "",
    },
    ...overrides,
  };
}

function CardWithStoreHarness({ tool }: { tool: ToolEntry }) {
  const runner = useToolUpdateRunner();
  return (
    <ToolGroupCard
      tool={tool}
      processes={[]}
      game={null}
      runningTools={{}}
      onSelectProcess={() => {}}
      onOpenToolSettings={() => {}}
      onCreateProcess={() => {}}
      onCloneProcess={() => {}}
      onDeleteProcess={() => {}}
      onDeleteToolGroup={() => {}}
      onCheckToolUpdate={async (t) => {
        await runner.checkUpdate(t);
      }}
      onExecuteToolUpdate={async (t) => {
        await runner.executeUpdate(t);
      }}
      onCancelToolUpdate={async (t) => {
        await runner.requestCancelUpdate(t);
      }}
      checkingUpdate={runner.isChecking(tool.id)}
      updatingTool={runner.isUpdating(tool.id)}
      updateProgress={runner.getProgress(tool.id)}
    />
  );
}

describe("ToolUpdateActionButton & global toolUpdateStore", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetConfigStore();
    resetToolUpdateStore();
    apiMock.apiGet.mockResolvedValue({
      config: { games: [], tools: [], processes: [], queues: [], schedules: [], settings: {} },
      adapters: [],
      running_tools: {},
      queue_state: { running: false },
      schedule_states: {},
      shutdown_remaining_seconds: 0,
      history: [],
      anomalies: [],
      logs: [],
      tray_status: { supported: false, active: false },
    });
  });

  afterEach(() => {
    resetToolUpdateStore();
    cleanup();
  });

  it("replaces update button with circular progress pause control and disables idle button while updating", () => {
    const onExec = vi.fn();
    const onCancel = vi.fn();
    const { rerender } = render(
      <ToolUpdateActionButton
        hasUpdate
        latestVersion="v1.2.0"
        updating={false}
        progress={null}
        onCheckUpdate={() => {}}
        onExecuteUpdate={onExec}
        onCancelUpdate={onCancel}
      />,
    );

    const idleBtn = screen.getByRole("button", { name: "更新本体" });
    expect(idleBtn).not.toBeDisabled();
    expect(idleBtn.closest(".gab-update-layer")).toHaveAttribute("data-visible", "true");

    rerender(
      <ToolUpdateActionButton
        hasUpdate
        latestVersion="v1.2.0"
        updating
        progress={{
          status: "downloading",
          percent: 42,
          speed_str: "5.2 MB/s",
          message: "下载中 42% (5.2 MB/s)",
          active: true,
          isError: false,
          isCancelled: false,
          isCancelling: false,
          cancellable: true,
        }}
        onCheckUpdate={() => {}}
        onExecuteUpdate={onExec}
        onCancelUpdate={onCancel}
      />,
    );

    // Original update button must be disabled, untabbable, and hidden via cross-transition layer
    const hiddenIdleBtn = screen.getByRole("button", { name: "更新本体", hidden: true });
    expect(hiddenIdleBtn).toBeDisabled();
    expect(hiddenIdleBtn).toHaveAttribute("tabindex", "-1");
    expect(hiddenIdleBtn.closest(".gab-update-layer")).toHaveAttribute("data-visible", "false");

    // Circular progress ring + centered Pause/cancel button must be visible and clickable
    const cancelBtn = screen.getByRole("button", { name: "中止更新 (42%)" });
    expect(cancelBtn).not.toBeDisabled();
    expect(cancelBtn.closest(".gab-update-layer")).toHaveAttribute("data-visible", "true");
    fireEvent.click(cancelBtn);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("syncs active progress across sibling tools via global store and cancels cleanly via API", async () => {
    const toolA = makeTool({ id: "t_a", name: "MaaFgo A", root_dir: "tools/MaaFgo" });
    const toolB = makeTool({ id: "t_b", name: "MaaFgo B", game_id: "g2", root_dir: "tools/MaaFgo" });
    applyAppStateConfig({
      config: {
        games: [],
        tools: [toolA, toolB],
        processes: [],
        queues: [],
        schedules: [],
        settings: {},
      },
      adapters: [],
      running_tools: {},
      queue_state: { running: false },
      schedule_states: {},
      shutdown_remaining_seconds: 0,
      history: [],
      anomalies: [],
      logs: [],
      tray_status: { supported: false, active: false },
    });

    apiMock.cancelToolUpdate.mockResolvedValue({
      success: true,
      status: "cancelling",
      tool_id: "t_a",
    });

    renderWithProviders(
      <>
        <CardWithStoreHarness tool={toolA} />
        <CardWithStoreHarness tool={toolB} />
      </>,
    );

    // Simulate WS tool_update_progress event arriving from another surface (e.g. ToolSettingsModal)
    act(() => {
      toolUpdateStore.applyProgressEvent({
        tool_id: "t_a",
        sibling_tool_ids: ["t_a", "t_b"],
        status: "downloading",
        percent: 65,
        speed_str: "8.1 MB/s",
        message: "下载中 65% (8.1 MB/s)",
        cancellable: true,
      });
    });

    // Both sibling cards must reflect progress badge & circular cancel button
    const cancelButtons = screen.getAllByRole("button", { name: "中止更新 (65%)" });
    expect(cancelButtons).toHaveLength(2);
    expect(screen.getAllByText("更新中 65%")).toHaveLength(2);

    // Click cancel on card B -> sends API cancel and enters cancelling state
    fireEvent.click(cancelButtons[1]);
    await waitFor(() => {
      expect(apiMock.cancelToolUpdate).toHaveBeenCalledWith("t_b");
    });
    expect(screen.getAllByRole("button", { name: "正在中止更新" })).toHaveLength(2);
    expect(screen.getAllByRole("button", { name: "正在中止更新" })[0]).toBeDisabled();

    // Backend emits cancelled terminal WS event -> restores idle update buttons cleanly
    act(() => {
      toolUpdateStore.applyProgressEvent({
        tool_id: "t_a",
        sibling_tool_ids: ["t_a", "t_b"],
        status: "cancelled",
        percent: 0,
        message: "更新已取消",
        cancellable: false,
      });
    });

    await waitFor(() => {
      expect(screen.getAllByRole("button", { name: "更新本体" })).toHaveLength(2);
    });
    expect(screen.getAllByRole("button", { name: "更新本体" })[0]).not.toBeDisabled();
  });
});
