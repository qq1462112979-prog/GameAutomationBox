import { useCallback, useEffect, useMemo, useState } from "react";
import {
  CloudDownload,
  Download,
  Loader2,
  RefreshCw,
  Search,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import {
  installCatalogAdapter,
  listAdapterCatalog,
  uninstallCatalogAdapter,
} from "../../api/client.js";
import type {
  AdapterCatalogItem,
  AdapterCatalogResponse,
} from "../../api/types.js";
import { configStore, useGames } from "../../store/index.js";
import { useToast } from "../overlay/index.js";
import { ToolInstallModal } from "../tools/ToolInstallModal.js";
import { describeError } from "../ui/FormPrimitives.js";
import { GabBadge, GabButton, OpticalInput } from "../ui/index.js";

export interface AdapterCatalogPanelProps {
  onAdaptersChanged?: () => void;
}

function statusBadgeMeta(item: AdapterCatalogItem): {
  label: string;
  tone: "neutral" | "running" | "success" | "warning" | "danger";
} {
  switch (item.status) {
    case "installed":
      return { label: "已加载", tone: "success" };
    case "update_available":
      return { label: `可更新 v${item.version}`, tone: "warning" };
    case "overridden_locally":
      return { label: "本地已覆写", tone: "warning" };
    case "incompatible":
      return {
        label: `需 GAB ≥ ${item.min_gab_version || "?"}`,
        tone: "danger",
      };
    default:
      return { label: "未加载", tone: "neutral" };
  }
}

export function AdapterCatalogPanel({
  onAdaptersChanged,
}: AdapterCatalogPanelProps) {
  const toast = useToast();
  const games = useGames();

  const [catalog, setCatalog] = useState<AdapterCatalogResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [installToolAdapterId, setInstallToolAdapterId] = useState<string | null>(null);

  const fetchCatalog = useCallback(async (forceRefresh = false) => {
    setLoading(true);
    setError(null);
    try {
      const res = await listAdapterCatalog(forceRefresh);
      setCatalog(res);
    } catch (err) {
      setError(describeError(err, "获取在线适配器目录失败"));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchCatalog(false);
  }, [fetchCatalog]);

  const filtered = useMemo(() => {
    const items = catalog?.adapters ?? [];
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter((item) => {
      const hay = [
        item.name,
        item.adapter_id,
        item.description,
        item.github_repo,
        ...(item.tags ?? []),
      ]
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
  }, [catalog, query]);

  const handleInstallAdapter = async (item: AdapterCatalogItem) => {
    setBusyId(item.adapter_id);
    try {
      const res = await installCatalogAdapter(item.adapter_id, false);
      if (!res.success) {
        throw new Error(res.error || "加载适配器失败");
      }
      await configStore.refreshAdapters({ force: true });
      await configStore.refreshConfig({ force: true });
      onAdaptersChanged?.();
      await fetchCatalog(false);
      toast.push({
        tone: res.overridden_locally ? "warning" : "success",
        title: res.message || `已加载适配器 ${item.name}`,
      });
    } catch (err) {
      toast.push({
        tone: "error",
        title: `加载适配器 ${item.name} 失败`,
        description: describeError(err, "无法拉取或校验适配器"),
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleUninstallAdapter = async (item: AdapterCatalogItem) => {
    setBusyId(item.adapter_id);
    try {
      const res = await uninstallCatalogAdapter(item.adapter_id);
      if (!res.success) {
        throw new Error(res.error || "卸载适配器失败");
      }
      await configStore.refreshAdapters({ force: true });
      await configStore.refreshConfig({ force: true });
      onAdaptersChanged?.();
      await fetchCatalog(false);
      toast.push({
        tone: "info",
        title: res.message || `已卸载目录适配器 ${item.name}`,
      });
    } catch (err) {
      toast.push({
        tone: "error",
        title: `卸载失败`,
        description: describeError(err, "无法卸载目录适配器"),
      });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-4 p-4" data-testid="adapter-catalog-panel">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 space-y-0.5">
          <h3 className="gab-type-section">在线适配器目录</h3>
          <p className="gab-type-meta truncate font-mono">
            {catalog?.catalog_url || "官方静态索引（GameAutomationBox-Adapters）"}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {catalog ? (
            <GabBadge size="sm" mono>
              {catalog.cached ? "已缓存" : "实时"} · {filtered.length} 项
            </GabBadge>
          ) : null}
          <GabButton
            size="sm"
            variant="secondary"
            disabled={loading}
            onClick={() => void fetchCatalog(true)}
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`.trim()}
              aria-hidden="true"
            />
            刷新目录
          </GabButton>
        </div>
      </div>

      <OpticalInput
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="按名称、ID、游戏标签或仓库检索上游适配器"
        aria-label="检索在线适配器"
        prefix={<Search className="h-3.5 w-3.5" aria-hidden="true" />}
        className="text-xs"
      />

      {catalog?.warning ? (
        <div className="flex items-start gap-2 rounded-opt-md bg-surface-2 px-3 py-2.5 text-xs text-ink-secondary">
          <TriangleAlert
            className="mt-0.5 h-3.5 w-3.5 shrink-0 text-status-warning"
            aria-hidden="true"
          />
          <span>{catalog.warning}</span>
        </div>
      ) : null}

      {error ? (
        <div className="rounded-opt-md bg-surface-2 p-4 text-xs leading-6 text-status-danger">
          {error}
        </div>
      ) : loading && !catalog ? (
        <div className="flex items-center gap-2 rounded-opt-md bg-surface-2 px-4 py-4 text-xs text-ink-muted">
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          正在拉取在线适配器索引…
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-opt-md bg-surface-2 p-4 text-xs text-ink-muted">
          没有匹配的上游适配器。
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
          {filtered.map((item) => {
            const badge = statusBadgeMeta(item);
            const busy = busyId === item.adapter_id;
            const canInstallTool =
              item.installable &&
              (item.has_catalog || item.has_local_override);
            return (
              <div
                key={item.adapter_id}
                className="flex flex-col justify-between gap-3 rounded-opt-md bg-surface-2 p-3.5"
              >
                <div className="space-y-1.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate text-sm font-medium text-ink-primary">
                        {item.name}
                      </div>
                      <div className="truncate font-mono text-[11px] text-ink-muted">
                        {item.adapter_id} · v{item.version}
                        {item.github_repo ? ` · ${item.github_repo}` : ""}
                      </div>
                    </div>
                    <GabBadge size="sm" tone={badge.tone}>
                      {badge.label}
                    </GabBadge>
                  </div>

                  {item.description ? (
                    <p className="line-clamp-2 text-xs leading-5 text-ink-secondary">
                      {item.description}
                    </p>
                  ) : null}

                  {item.tags.length > 0 ? (
                    <div className="flex flex-wrap gap-1 pt-0.5">
                      {item.tags.map((tag) => (
                        <GabBadge key={tag} size="sm" tone="neutral">
                          {tag}
                        </GabBadge>
                      ))}
                    </div>
                  ) : null}
                </div>

                <div className="flex flex-wrap items-center justify-end gap-2 border-t border-divider pt-2.5">
                  {item.has_catalog ? (
                    <GabButton
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => void handleUninstallAdapter(item)}
                      title="仅卸载目录适配器，不影响已安装的第三方工具"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      卸载
                    </GabButton>
                  ) : null}

                  {!item.has_catalog || item.update_available ? (
                    <GabButton
                      size="sm"
                      variant="secondary"
                      disabled={busy || !item.compatible}
                      onClick={() => void handleInstallAdapter(item)}
                    >
                      {busy ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      ) : (
                        <Download className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      {item.update_available ? "更新适配器" : "加载适配器"}
                    </GabButton>
                  ) : null}

                  {canInstallTool ? (
                    <GabButton
                      size="sm"
                      variant="primary"
                      disabled={busy}
                      onClick={() => setInstallToolAdapterId(item.adapter_id)}
                    >
                      <CloudDownload className="h-3.5 w-3.5" aria-hidden="true" />
                      安装工具
                    </GabButton>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      )}

      <ToolInstallModal
        open={Boolean(installToolAdapterId)}
        games={games}
        initialAdapterId={installToolAdapterId ?? ""}
        onClose={() => setInstallToolAdapterId(null)}
      />
    </div>
  );
}

export default AdapterCatalogPanel;
