import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConfirmProvider, ToastProvider } from "../components/overlay/index.js";
import { AdapterCatalogPanel } from "../components/settings/AdapterCatalogPanel.js";
import { ToolInstallModal } from "../components/tools/ToolInstallModal.js";
import {
  resetConfigStore,
  resetToolInstallStore,
  setAdapters,
} from "../store/index.js";

const apiMock = vi.hoisted(() => ({
  listAdapterCatalog: vi.fn(),
  installCatalogAdapter: vi.fn(),
  uninstallCatalogAdapter: vi.fn(),
  previewUpstreamToolInstall: vi.fn(),
  startUpstreamToolInstall: vi.fn(),
  cancelUpstreamToolInstall: vi.fn(),
  getUpstreamToolInstallStatus: vi.fn(),
  openExternalUrl: vi.fn(),
  pickDialogPath: vi.fn(),
  apiGet: vi.fn(),
}));

vi.mock("../api/client.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/client.js")>();
  return {
    ...actual,
    listAdapterCatalog: apiMock.listAdapterCatalog,
    installCatalogAdapter: apiMock.installCatalogAdapter,
    uninstallCatalogAdapter: apiMock.uninstallCatalogAdapter,
    previewUpstreamToolInstall: apiMock.previewUpstreamToolInstall,
    startUpstreamToolInstall: apiMock.startUpstreamToolInstall,
    cancelUpstreamToolInstall: apiMock.cancelUpstreamToolInstall,
    getUpstreamToolInstallStatus: apiMock.getUpstreamToolInstallStatus,
    openExternalUrl: apiMock.openExternalUrl,
    pickDialogPath: apiMock.pickDialogPath,
    apiGet: apiMock.apiGet,
  };
});

function renderWithProviders(ui: ReactNode) {
  return render(
    <ToastProvider>
      <ConfirmProvider>{ui}</ConfirmProvider>
    </ToastProvider>,
  );
}

describe("AdapterCatalogPanel & ToolInstallModal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetConfigStore();
    resetToolInstallStore();
    apiMock.apiGet.mockResolvedValue({
      success: true,
      adapters: [],
      config: { games: [], tools: [], processes: [], queues: [], schedules: [], settings: {} },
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
    resetToolInstallStore();
    cleanup();
  });

  it("loads online adapter catalog and installs an adapter on click", async () => {
    apiMock.listAdapterCatalog.mockResolvedValue({
      success: true,
      catalog_url: "https://raw.githubusercontent.com/qq1462112979-prog/GameAutomationBox-Adapters/main/index.json",
      catalog_version: 1,
      current_gab_version: "1.2.0",
      cached: false,
      stale: false,
      fetched_at: 1700000000,
      source_mode: "direct",
      adapters: [
        {
          adapter_id: "maafgo",
          name: "MaaFgo",
          version: "1.1.0",
          author: "GAB",
          description: "FGO automation script",
          compatible: true,
          tags: ["FGO"],
          github_repo: "xlxyvergil/MaaFgo",
          update_method: "github_release",
          installable: true,
          default_install_folder: "MaaFgo",
          install_notes: "",
          execution_mode: "cli",
          takeover_mode: "webui",
          path: "adapters/maafgo.yml",
          sha256: "abc",
          status: "not_installed",
          installed_version: "",
          has_catalog: false,
          has_local_override: false,
          update_available: false,
        },
      ],
    });
    apiMock.installCatalogAdapter.mockResolvedValue({
      success: true,
      message: "已安装适配器 [MaaFgo] v1.1.0 并即时生效",
      adapter_id: "maafgo",
      version: "1.1.0",
    });

    renderWithProviders(<AdapterCatalogPanel />);

    await waitFor(() => {
      expect(screen.getByText("MaaFgo")).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole("button", { name: "加载适配器" }));

    await waitFor(() => {
      expect(apiMock.installCatalogAdapter).toHaveBeenCalledWith("maafgo", false);
    });
  });

  it("shows non-zip warning cleanly when upstream release only provides 7z", async () => {
    setAdapters([
      {
        adapter_id: "zzzauto",
        name: "ZZZ OneDragon",
        version: "1.0.0",
        author: "GAB",
        description: "",
        has_cli_flags: true,
        supports_help_probe: false,
        supports_schema_edit: true,
        has_config_files: true,
        has_task_sequence: true,
        execution_mode: "cli",
        takeover_mode: "native_window",
        web_enabled: false,
        web_launch_mode: "gui",
        web_single_instance: true,
        is_builtin: false,
        source_layer: "catalog",
        github_repo: "OneDragon-Anything/ZenlessZoneZero-OneDragon",
        installable: false,
      },
    ]);

    apiMock.previewUpstreamToolInstall.mockResolvedValue({
      success: true,
      adapter_id: "zzzauto",
      adapter_name: "ZZZ OneDragon",
      github_repo: "OneDragon-Anything/ZenlessZoneZero-OneDragon",
      installable_declared: false,
      tag_name: "v2.6.0",
      release_url: "https://github.com/OneDragon-Anything/ZenlessZoneZero-OneDragon/releases/tag/v2.6.0",
      source: "web",
      cached: false,
      recommended_asset: null,
      zip_assets: [],
      non_zip_assets: [
        {
          name: "ZenlessZoneZero-OneDragon-v2.6.0.7z",
          size: 1000,
          size_mb: 1,
          browser_download_url: "https://example/zzz.7z",
        },
      ],
      has_supported_zip: false,
      unsupported_reason: "该仓库最新 Release 仅提供非 .zip 资产（如 .7z / 安装程序）；GAB 仅支持原生 .zip 便携包自动安装，请前往 Release 页面手动下载。",
      default_install_folder: "ZZZOneDragon",
      default_portable_dir: "tools/ZZZOneDragon",
      strip_top_dir: "auto",
      install_notes: "",
    });

    renderWithProviders(
      <ToolInstallModal
        open
        games={[{ id: "g1", name: "ZZZ", platform: "pc" }]}
        initialAdapterId="zzzauto"
        onClose={() => {}}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText(/ZenlessZoneZero-OneDragon-v2.6.0.7z/)).toBeInTheDocument();
    });
    expect(screen.getByRole("button", { name: "确认下载并安装" })).toBeDisabled();
  });
});
