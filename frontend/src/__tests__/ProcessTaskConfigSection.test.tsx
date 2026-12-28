import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AdapterSummaryItem,
  ProcessConfig,
  ResolvedProcess,
  ToolConfigSchemaData,
} from "../api/types.js";
import { ConfirmProvider } from "../components/overlay/ConfirmProvider.js";
import { ToastProvider } from "../components/overlay/ToastProvider.js";
import { ProcessTaskConfigSection } from "../components/tools/ProcessTaskConfigSection.js";

const clientMocks = vi.hoisted(() => ({
  getProcessConfigSchema: vi.fn(),
  getProcessConfigFile: vi.fn(),
  getProcessConfigSnapshots: vi.fn(),
  saveProcess: vi.fn(),
  saveProcessPresetSequence: vi.fn(),
  saveProcessBlackboxProfile: vi.fn(),
  deleteProcessBlackboxProfile: vi.fn(),
  restoreProcessConfigSnapshot: vi.fn(),
}));

vi.mock("../api/client.js", () => ({
  getProcessConfigSchema: clientMocks.getProcessConfigSchema,
  getProcessConfigFile: clientMocks.getProcessConfigFile,
  getProcessConfigSnapshots: clientMocks.getProcessConfigSnapshots,
  saveProcess: clientMocks.saveProcess,
  saveProcessPresetSequence: clientMocks.saveProcessPresetSequence,
  saveProcessBlackboxProfile: clientMocks.saveProcessBlackboxProfile,
  deleteProcessBlackboxProfile: clientMocks.deleteProcessBlackboxProfile,
  restoreProcessConfigSnapshot: clientMocks.restoreProcessConfigSnapshot,
}));

function makeResolvedProcess(
  overrides: Partial<ResolvedProcess> = {}
): ResolvedProcess {
  return {
    id: "proc-1",
    tool_id: "tool-1",
    name: "MaaFgo 日常",
    tool_name: "MaaFgo",
    game_id: "game-fgo",
    adapter_id: "maafgo",
    root_dir: "D:/Tools/MaaFgo",
    cli_exec_path: "D:/Tools/MaaFgo/maafgo.exe",
    gui_exec_path: "",
    cli_args: "--autostart -i \"清日常\"",
    gui_args: "",
    enabled: true,
    config_override_enabled: true,
    config_override_mode: "sequence",
    config_instance_id: "inst_1",
    config_sequence_key: "mxu_instances",
    task_overrides: [],
    blackbox_profile_files: [],
    watchdog: { enabled: false },
    ...overrides,
  } as ResolvedProcess;
}

function makeSchemaData(
  overrides: Partial<ToolConfigSchemaData> = {}
): ToolConfigSchemaData {
  return {
    adapter_id: "maafgo",
    adapter_name: "MaaFgo",
    schema_supported: true,
    has_task_sequence: true,
    config_files: [
      {
        key: "mxu_config",
        label: "MXU 主配置（含实例与 WebServer 端口）",
        path: "config/mxu-MaaFgo.json",
        format: "json",
        exists: true,
        valid: true,
        size_bytes: 28100,
      },
      {
        key: "maa_option",
        label: "MaaFramework 全局运行选项",
        path: "config/maa_option.json",
        format: "json",
        exists: true,
        valid: true,
        size_bytes: 127,
      },
      {
        key: "default_preset",
        label: "默认预设任务序列",
        path: "tasks/preset/default.json",
        format: "json",
        exists: true,
        valid: true,
        size_bytes: 6400,
      },
    ],
    task_sequence: {
      supported: true,
      found: true,
      sequence_key: "mxu_instances",
      sequence_label: "MXU 实例任务流",
      instance_mode: "embedded_list",
      instances: [
        { id: "inst_1", label: "清日常", active: true },
        { id: "inst_2", label: "种树", active: false },
      ],
      instance_id: "inst_1",
      instance_label: "清日常",
      cli_instance_hint: '--autostart -i "清日常"',
      source_path: "config/mxu-MaaFgo.json",
      index_path: "",
      label_source_paths: ["tasks/preset/default.json"],
      format: "json",
      tasks: [
        { id: "t1", name: "Login", label: "登录", enabled: true, order: 0 },
        { id: "t2", name: "Farm", label: "刷图", enabled: false, order: 1 },
      ],
      available_sequences: [{ key: "mxu_instances", label: "MXU 实例任务流" }],
    },
    blackbox_status: [
      {
        rel_path: "config/maa_option.json",
        size_bytes: 127,
        captured_at: "2026-12-28T03:00:00Z",
        status: "modified",
      },
    ],
    ...overrides,
  };
}

const adapterSummary = {
  adapter_id: "maafgo",
  name: "MaaFgo",
  has_task_sequence: true,
} as unknown as AdapterSummaryItem;

function renderSection(
  props?: Partial<React.ComponentProps<typeof ProcessTaskConfigSection>>
) {
  const onSyncedTool = vi.fn();
  const onApplyCliHint = vi.fn();
  const onRecommendedCliChange = vi.fn();
  const view = render(
    <ToastProvider>
      <ConfirmProvider>
        <ProcessTaskConfigSection
          tool={makeResolvedProcess()}
          adapter={adapterSummary}
          currentCliArgs='--autostart -i "清日常"'
          onSyncedTool={onSyncedTool}
          onApplyCliHint={onApplyCliHint}
          onRecommendedCliChange={onRecommendedCliChange}
          {...props}
        />
      </ConfirmProvider>
    </ToastProvider>
  );
  return { ...view, onSyncedTool, onApplyCliHint, onRecommendedCliChange };
}

beforeEach(() => {
  vi.clearAllMocks();
  clientMocks.getProcessConfigSchema.mockResolvedValue({
    success: true,
    data: makeSchemaData(),
  });
  clientMocks.getProcessConfigSnapshots.mockResolvedValue({
    success: true,
    snapshots: [],
  });
  clientMocks.getProcessConfigFile.mockResolvedValue({
    success: true,
    path: "config/mxu-MaaFgo.json",
    label: "MXU 主配置",
    format: "json",
    size_bytes: 120,
    raw_text: '{"instances": []}',
  });
  clientMocks.saveProcess.mockImplementation(async (body: ProcessConfig) => ({
    success: true,
    process: body,
  }));
  clientMocks.saveProcessPresetSequence.mockResolvedValue({
    success: true,
    process: makeResolvedProcess(),
  });
  clientMocks.saveProcessBlackboxProfile.mockResolvedValue({
    success: true,
    process: makeResolvedProcess(),
    blackbox_status: [
      {
        rel_path: "config/maa_option.json",
        size_bytes: 127,
        captured_at: "2026-12-28T03:10:00Z",
        status: "matched",
      },
    ],
  });
  clientMocks.deleteProcessBlackboxProfile.mockResolvedValue({
    success: true,
    process: makeResolvedProcess(),
    blackbox_status: [],
  });
});

afterEach(() => {
  cleanup();
});

describe("ProcessTaskConfigSection (converged single-flow UI)", () => {
  it("removes 3-way slider and bottom info strip, links source file on task list header, and opens glass preview modal", async () => {
    const { onRecommendedCliChange } = renderSection();

    await waitFor(() => {
      expect(screen.getByText("登录")).toBeTruthy();
    });

    // No 3-way segmented slider or old bottom strip
    expect(screen.queryByText("不接管（跟随本地）")).toBeNull();
    expect(screen.queryByText("配置文件模板")).toBeNull();
    expect(screen.queryByText("对应配置")).toBeNull();
    expect(screen.queryByText("推荐参数")).toBeNull();

    // Reports recommended CLI args up to 01 CliArgsCombobox
    expect(onRecommendedCliChange).toHaveBeenCalledWith(
      expect.objectContaining({
        args: '--autostart -i "清日常"',
      })
    );

    // Auxiliary section excludes main sequence file & read-only label dictionary, shows drift warning on maa_option.json
    expect(screen.getByText("MaaFramework 全局运行选项")).toBeTruthy();
    expect(screen.getByText("与源文件不同")).toBeTruthy();
    expect(screen.queryByText("默认预设任务序列")).toBeNull();

    // Clicking source file link on Task List header opens glass modal via path query
    const fileLink = screen.getByRole("button", {
      name: /config\/mxu-MaaFgo\.json/,
    });
    fireEvent.click(fileLink);

    await waitFor(() => {
      expect(clientMocks.getProcessConfigFile).toHaveBeenCalledWith("proc-1", {
        path: "config/mxu-MaaFgo.json",
      });
    });
    expect(await screen.findByText('{"instances": []}')).toBeTruthy();
    // Sibling read-only label dictionary tab available inside preview modal
    expect(screen.getByText(/默认预设任务序列（只读）/)).toBeTruthy();
  });

  it("never silently overwrites cli_args when saving task overrides", async () => {
    renderSection({ currentCliArgs: "-o -c --custom" });

    await waitFor(() => {
      expect(screen.getByText("登录")).toBeTruthy();
    });

    const toggle = screen.getByRole("switch", { name: /停用任务 登录/ });
    fireEvent.click(toggle);

    await waitFor(
      () => {
        expect(clientMocks.saveProcessPresetSequence).toHaveBeenCalled();
      },
      { timeout: 1500 }
    );

    const payload = clientMocks.saveProcessPresetSequence.mock.calls[0]?.[1];
    expect(payload).not.toHaveProperty("cli_args");
    expect(payload).not.toHaveProperty("gui_args");
  });

  it("renders auxiliary-only file override cleanly for pure blackbox adapters without task sequences", async () => {
    clientMocks.getProcessConfigSchema.mockResolvedValue({
      success: true,
      data: makeSchemaData({
        adapter_id: "maafgo_battle_editor",
        has_task_sequence: false,
        task_sequence: { supported: false, found: false },
        config_files: [
          {
            key: "library_meta",
            label: "战斗模板库",
            path: "config/BattleEditor/library.json",
            format: "json",
            exists: true,
            valid: true,
            size_bytes: 512,
          },
        ],
        blackbox_status: [],
      }),
    });

    renderSection({
      adapter: {
        adapter_id: "maafgo_battle_editor",
        name: "战斗编辑器",
        has_task_sequence: false,
      } as unknown as AdapterSummaryItem,
    });

    await waitFor(() => {
      expect(screen.getByText("配置文件覆写")).toBeTruthy();
    });
    expect(screen.getByText("战斗模板库")).toBeTruthy();
    expect(screen.queryByText("任务列表")).toBeNull();
  });
});
