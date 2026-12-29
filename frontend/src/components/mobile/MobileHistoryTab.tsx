import { useCallback, useEffect, useMemo, useState } from "react";
import { RefreshCw } from "lucide-react";
import { queryHistoryRecords } from "../../api/client.js";
import type {
  GameEntry,
  ResolvedProcess,
  RunHistoryRecord,
  ToolEntry,
} from "../../api/types.js";
import {
  getOfflineRecentRecords,
  offlineSyncStore,
  useOfflineCache,
} from "../../mobile/offlineSyncStore.js";
import {
  configStore,
  runtimeStore,
  useRunHistory,
  useTools,
} from "../../store/index.js";
import { RunHistoryCalendar } from "../dashboard/RunHistoryCalendar.js";
import { RunHistoryRecordList } from "../dashboard/RunHistoryRecordList.js";
import { describeError } from "../ui/FormPrimitives.js";
import {
  GabButton,
  GabInlineTag,
} from "../ui/index.js";
import { MobileSectionHeader } from "./MobileSectionHeader.js";

export interface MobileHistoryTabProps {
  games: GameEntry[];
  toolMap: ReadonlyMap<string, ResolvedProcess>;
  toolIconRevisions?: Record<string, number>;
  globalToolIconRevision?: number;
  refreshToken: number;
  offlineServerId?: string | null;
  isOffline?: boolean;
  onOpenHistoryLog: (runId: string, record?: RunHistoryRecord | null) => void;
}

type HistoryStatusFilter = "all" | "success" | "failed" | "aborted";

const DEFAULT_VISIBLE_RECORDS = 20;

const STATUS_FILTERS: readonly { id: HistoryStatusFilter; label: string }[] = [
  { id: "all", label: "全部" },
  { id: "success", label: "成功" },
  { id: "failed", label: "失败" },
  { id: "aborted", label: "已中止" },
];

interface StatusMeta {
  group: Exclude<HistoryStatusFilter, "all"> | "running" | "other";
}

function resolveStatus(status: string | undefined): StatusMeta {
  const raw = (status || "").trim();
  const low = raw.toLowerCase();
  if (
    low.includes("fail") ||
    low.includes("error") ||
    low.includes("stuck") ||
    raw.includes("失败") ||
    raw.includes("异常") ||
    raw.includes("卡死")
  ) {
    return { group: "failed" };
  }
  if (
    low.includes("abort") ||
    low.includes("terminat") ||
    low.includes("cancel") ||
    low.includes("stop") ||
    raw.includes("中止") ||
    raw.includes("终止")
  ) {
    return { group: "aborted" };
  }
  if (
    low.includes("run") ||
    low.includes("start") ||
    low.includes("pending") ||
    raw.includes("运行") ||
    raw.includes("执行中")
  ) {
    return { group: "running" };
  }
  if (
    low.includes("success") ||
    low.includes("complete") ||
    low.includes("done") ||
    low.includes("ok") ||
    raw.includes("成功") ||
    raw.includes("完成")
  ) {
    return { group: "success" };
  }
  return { group: "other" };
}

function sortNewestFirst(records: RunHistoryRecord[]): RunHistoryRecord[] {
  return [...records].sort((a, b) =>
    String(b.start_time ?? "").localeCompare(String(a.start_time ?? "")),
  );
}

/**
 * Sequential History view: `01 / 运行汇总日历` stacked above `02 / 执行记录列表`
 * (no segmented switcher), with real parent-tool avatars and full-page detail navigation.
 */
export function MobileHistoryTab({
  games,
  toolMap,
  toolIconRevisions,
  globalToolIconRevision,
  refreshToken,
  offlineServerId = null,
  isOffline = false,
  onOpenHistoryLog,
}: MobileHistoryTabProps) {
  const liveHistory = useRunHistory();
  const toolEntries = useTools();
  const offlineCache = useOfflineCache(offlineServerId);

  const [statusFilter, setStatusFilter] = useState<HistoryStatusFilter>("all");
  const [visibleCount, setVisibleCount] = useState(DEFAULT_VISIBLE_RECORDS);
  const [fetchedRecords, setFetchedRecords] = useState<RunHistoryRecord[]>([]);
  const [localRefresh, setLocalRefresh] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    if (isOffline) {
      setFetchedRecords([]);
      setError(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    void (async () => {
      try {
        const res = await queryHistoryRecords({ limit: 80 });
        if (cancelled) return;
        const records = Array.isArray(res.records) ? res.records : [];
        setFetchedRecords(records);
        if (offlineServerId) {
          void offlineSyncStore
            .cacheRecentRecords(offlineServerId, records)
            .catch(() => undefined);
        }
      } catch (err) {
        if (cancelled) return;
        setError(describeError(err, "加载执行列表失败"));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isOffline, offlineServerId, refreshToken, localRefresh]);

  const offlineRecords = useMemo(() => {
    if (!isOffline || !offlineServerId) return [];
    void offlineCache;
    return getOfflineRecentRecords(offlineServerId, 100);
  }, [isOffline, offlineServerId, offlineCache]);

  const records = useMemo(() => {
    if (isOffline) return offlineRecords;
    const byId = new Map<string, RunHistoryRecord>();
    for (const rec of fetchedRecords) {
      if (rec?.run_id) byId.set(rec.run_id, rec);
    }
    for (const rec of liveHistory) {
      if (rec?.run_id) byId.set(rec.run_id, rec);
    }
    return sortNewestFirst(Array.from(byId.values()));
  }, [isOffline, offlineRecords, fetchedRecords, liveHistory]);

  const filteredRecords = useMemo(() => {
    if (statusFilter === "all") return records;
    return records.filter(
      (rec) =>
        resolveStatus(rec.effective_status || rec.status).group === statusFilter,
    );
  }, [records, statusFilter]);

  useEffect(() => {
    setVisibleCount(DEFAULT_VISIBLE_RECORDS);
  }, [statusFilter, offlineServerId]);

  const visibleRecords = useMemo(
    () => filteredRecords.slice(0, visibleCount),
    [filteredRecords, visibleCount],
  );
  const remainingRecords = Math.max(0, filteredRecords.length - visibleCount);

  const toolsById = useMemo(() => {
    const map = new Map<string, ToolEntry>();
    for (const tool of toolEntries) {
      map.set(tool.id, tool);
    }
    return map;
  }, [toolEntries]);

  const handleOpenFromCalendar = useCallback(
    (runId: string) => {
      const matched =
        records.find((rec) => rec.run_id === runId) ??
        offlineRecords.find((rec) => rec.run_id === runId) ??
        null;
      onOpenHistoryLog(runId, matched);
    },
    [onOpenHistoryLog, records, offlineRecords],
  );

  const handleRefreshList = useCallback(async () => {
    if (refreshing) return;
    if (isOffline) return;
    setRefreshing(true);
    try {
      await Promise.allSettled([
        configStore.refreshConfig(),
        runtimeStore.refreshRuntime(),
      ]);
      setLocalRefresh((v) => v + 1);
    } finally {
      setRefreshing(false);
    }
  }, [refreshing, isOffline]);

  return (
    <div className="flex min-w-0 flex-col gap-5" data-testid="mobile-history-tab">
      <section className="flex flex-col gap-3" data-testid="mobile-history-calendar">
        <MobileSectionHeader title="01 / 运行汇总日历" />
        <RunHistoryCalendar
          compact
          games={games}
          toolMap={toolMap}
          toolIconRevisions={toolIconRevisions}
          globalToolIconRevision={globalToolIconRevision}
          refreshToken={refreshToken}
          onOpenHistory={handleOpenFromCalendar}
          offlineServerId={offlineServerId}
          isOffline={isOffline}
        />
      </section>

      <section
        className="flex flex-col gap-3 border-t border-divider pt-2"
        data-testid="mobile-history-list"
      >
        <MobileSectionHeader
          title="02 / 执行记录列表"
          actions={
            <>
              {isOffline ? (
                <GabInlineTag tone="warning">离线缓存</GabInlineTag>
              ) : null}
              <GabButton
                variant="tonal"
                size="sm"
                disabled={isOffline || refreshing}
                onClick={() => void handleRefreshList()}
              >
                <RefreshCw
                  className={`h-3 w-3 ${refreshing ? "animate-spin" : ""}`}
                  aria-hidden="true"
                />
                刷新
              </GabButton>
            </>
          }
        />

        <div className="gab-scroll-thin flex items-center gap-1 overflow-x-auto pb-0.5">
          {STATUS_FILTERS.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={statusFilter === item.id}
              onClick={() => setStatusFilter(item.id)}
              className="gab-chip h-7 shrink-0 px-2.5 text-xs font-medium"
            >
              {item.label}
            </button>
          ))}
        </div>

        {error && !isOffline ? (
          <p className="rounded-opt-md bg-surface-1 px-3 py-2 text-[11px] text-status-danger">
            {error}
          </p>
        ) : null}

        {loading && !isOffline && records.length === 0 ? (
          <div className="gab-type-meta py-8 text-center text-ink-muted">
            正在加载执行记录…
          </div>
        ) : filteredRecords.length === 0 ? (
          <div className="gab-type-meta py-8 text-center text-ink-muted">
            {isOffline ? "离线状态下暂无缓存执行记录" : "暂无执行记录"}
          </div>
        ) : (
          <>
            <RunHistoryRecordList
              records={visibleRecords}
              toolMap={toolMap}
              toolsById={toolsById}
              toolIconRevisions={toolIconRevisions}
              globalToolIconRevision={globalToolIconRevision}
              showDate
              rowTestIdPrefix="mobile-history-row-"
              onSelectRecord={(rec) => onOpenHistoryLog(rec.run_id, rec)}
            />
            {filteredRecords.length > DEFAULT_VISIBLE_RECORDS ? (
            <div
              className="flex flex-wrap items-center justify-center gap-2 pt-0.5"
              data-testid="mobile-history-pagination"
            >
              {remainingRecords > 0 ? (
                <GabButton
                  variant="ghost"
                  size="sm"
                  onClick={() =>
                    setVisibleCount((value) =>
                      Math.min(
                        value + DEFAULT_VISIBLE_RECORDS,
                        filteredRecords.length,
                      ),
                    )
                  }
                >
                  加载更多（剩余 {remainingRecords} 条）
                </GabButton>
              ) : null}
              {remainingRecords > 0 ? (
                <GabButton
                  variant="ghost"
                  size="sm"
                  onClick={() => setVisibleCount(filteredRecords.length)}
                >
                  显示全部
                </GabButton>
              ) : null}
              {visibleCount > DEFAULT_VISIBLE_RECORDS ? (
                <GabButton
                  variant="ghost"
                  size="sm"
                  onClick={() => setVisibleCount(DEFAULT_VISIBLE_RECORDS)}
                >
                  收起
                </GabButton>
              ) : null}
            </div>
          ) : null}
          </>
        )}
      </section>
    </div>
  );
}

export default MobileHistoryTab;
