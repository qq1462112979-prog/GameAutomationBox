import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronRight, FileText } from "lucide-react";
import { triggerDailyReport } from "../../api/client.js";
import type {
  DailyReportAbnormalItem,
  DailyReportGameBreakdown,
  RemoteInboxItem,
} from "../../api/types.js";
import { formatCompactDuration } from "../../lib/calendarUtils.js";
import { GameIcon } from "../../lib/icons.js";
import {
  offlineSyncStore,
  useOfflineCache,
} from "../../mobile/offlineSyncStore.js";
import { useConfigSelector, useGames } from "../../store/index.js";
import { useToast } from "../overlay/index.js";
import { describeError } from "../ui/FormPrimitives.js";
import {
  GabButton,
  GabInlineTag,
  GabStatusText,
  GabSurfaceCard,
  type GabStatusTone,
} from "../ui/index.js";
import { MobileSectionHeader } from "./MobileSectionHeader.js";

export interface MobileInboxViewProps {
  serverId: string | null;
  isOffline?: boolean;
  isSyncing?: boolean;
  onSyncNow?: () => void;
  onOpenHistory?: (runId: string) => void;
}

const SEVERITY_TONE: Record<string, GabStatusTone> = {
  success: "success",
  info: "info",
  warning: "warning",
  error: "danger",
  danger: "danger",
};

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function formatSyncTime(timestamp: number): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return "";
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "";
  return `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function formatInboxTimestamp(raw: string): string {
  const text = (raw || "").trim();
  if (!text) return "";
  const date = new Date(text);
  if (!Number.isNaN(date.getTime())) {
    return `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  }
  return text.replace("T", " ").slice(0, 16);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function readString(source: Record<string, unknown>, key: string): string {
  const value = source[key];
  return typeof value === "string" ? value : "";
}

function readNumber(source: Record<string, unknown>, key: string): number {
  const value = source[key];
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function readReportGames(payload: Record<string, unknown>): DailyReportGameBreakdown[] {
  const raw = payload.games;
  if (!Array.isArray(raw)) return [];
  const out: DailyReportGameBreakdown[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    out.push({
      game_id: readString(entry, "game_id"),
      game_name: readString(entry, "game_name") || "未归类游戏",
      total: readNumber(entry, "total"),
      completed: readNumber(entry, "completed"),
      abnormal: readNumber(entry, "abnormal"),
      total_duration_seconds: readNumber(entry, "total_duration_seconds"),
    });
  }
  return out;
}

function readReportAbnormalItems(payload: Record<string, unknown>): DailyReportAbnormalItem[] {
  const raw = payload.abnormal_items;
  if (!Array.isArray(raw)) return [];
  const out: DailyReportAbnormalItem[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const exitCode = entry.exit_code;
    out.push({
      run_id: readString(entry, "run_id"),
      process_name: readString(entry, "process_name"),
      game_name: readString(entry, "game_name"),
      status: readString(entry, "status"),
      start_time: readString(entry, "start_time"),
      exit_code: typeof exitCode === "number" && Number.isFinite(exitCode) ? exitCode : null,
      error_summary: readString(entry, "error_summary"),
    });
  }
  return out;
}

interface DailyReportCardProps {
  item: RemoteInboxItem;
  expanded: boolean;
  onToggle: () => void;
  onOpenHistory?: (runId: string) => void;
}

function DailyReportCard({
  item,
  expanded,
  onToggle,
  onOpenHistory,
}: DailyReportCardProps) {
  const games = useGames();
  const gameIconRevision = useConfigSelector((s) => s.gameIconRevision);
  const payload = isRecord(item.payload) ? item.payload : {};
  const date = readString(payload, "date") || item.date || "";
  const totalRuns = readNumber(payload, "total_runs");
  const completed = readNumber(payload, "completed");
  const abnormal = readNumber(payload, "abnormal");
  const totalDuration = readNumber(payload, "total_duration_seconds");
  const reportGames = readReportGames(payload);
  const abnormalItems = readReportAbnormalItems(payload);
  const severityTone = SEVERITY_TONE[String(item.severity)] ?? "info";
  const title = item.title || `${date || "今日"} 运行日报`;

  return (
    <GabSurfaceCard
      padding="sm"
      interactive={false}
      data-testid={`inbox-daily-report-${date || item.id}`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <GabInlineTag tone="info">运行日报</GabInlineTag>
            <GabStatusText tone={severityTone} dot>
              {abnormal > 0 ? `异常 ${abnormal}` : totalRuns > 0 ? "运行正常" : "今日无运行"}
            </GabStatusText>
          </div>
          <h3 className="mt-1.5 truncate text-sm font-semibold text-ink-primary" title={title}>
            {title}
          </h3>
          {item.summary ? (
            <p className="mt-0.5 text-[11px] leading-5 text-ink-secondary">{item.summary}</p>
          ) : null}
        </div>
        <span className="optical-tabular shrink-0 font-mono text-[10px] text-ink-muted">
          {formatInboxTimestamp(item.created_at)}
        </span>
      </div>

      <div className="mt-2.5 grid grid-cols-4 gap-2 border-t border-divider pt-2.5">
        <div className="min-w-0">
          <p className="text-[10px] text-ink-muted">总运行</p>
          <p className="optical-tabular mt-0.5 font-mono text-xs font-semibold text-ink-primary">{totalRuns}</p>
        </div>
        <div className="min-w-0">
          <p className="text-[10px] text-ink-muted">成功</p>
          <p className="optical-tabular mt-0.5 font-mono text-xs font-semibold text-status-success">{completed}</p>
        </div>
        <div className="min-w-0">
          <p className="text-[10px] text-ink-muted">异常</p>
          <p className={`optical-tabular mt-0.5 font-mono text-xs font-semibold ${abnormal > 0 ? "text-status-danger" : "text-ink-primary"}`}>{abnormal}</p>
        </div>
        <div className="min-w-0">
          <p className="text-[10px] text-ink-muted">总耗时</p>
          <p className="optical-tabular mt-0.5 font-mono text-xs font-semibold text-ink-primary">
            {formatCompactDuration(totalDuration)}
          </p>
        </div>
      </div>

      <div className="mt-2.5 border-t border-divider pt-2">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={expanded}
          className="flex min-h-11 w-full cursor-pointer items-center justify-between gap-2 py-2 text-left text-[11px] font-medium text-ink-secondary transition-colors hover:text-ink-primary focus-visible:outline-[1.5px] focus-visible:outline-offset-2 focus-visible:outline-[var(--opt-focus-outline)]"
        >
          <span>
            游戏明细（{reportGames.length}）· 异常记录（{abnormalItems.length}）
          </span>
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          )}
        </button>

        {expanded ? (
          <div className="mt-2 flex flex-col gap-2" data-testid="inbox-daily-report-breakdown">
            {reportGames.length === 0 ? (
              <p className="text-[11px] text-ink-muted">当日暂无游戏维度统计</p>
            ) : (
              <div className="flex flex-col divide-y divide-divider">
                {reportGames.map((game) => {
                  const matchedGame =
                    games.find((entry) => entry.id === game.game_id) ??
                    games.find((entry) => (entry.name || "") === game.game_name) ??
                    null;
                  return (
                    <div
                      key={game.game_id || game.game_name}
                      className="flex items-center gap-2 py-1.5"
                    >
                      <GameIcon
                        game={
                          matchedGame ?? {
                            id: game.game_id,
                            name: game.game_name,
                          }
                        }
                        size={20}
                        revision={gameIconRevision}
                      />
                      <span className="min-w-0 flex-1 truncate text-[11px] font-medium text-ink-primary">
                        {game.game_name}
                      </span>
                      <span className="optical-tabular shrink-0 font-mono text-[10px] text-ink-secondary">
                        {game.completed}/{game.total}
                      </span>
                      {game.abnormal > 0 ? (
                        <GabInlineTag tone="danger">异常 {game.abnormal}</GabInlineTag>
                      ) : (
                        <GabInlineTag tone="success">正常</GabInlineTag>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {abnormalItems.length > 0 ? (
              <div className="flex flex-col gap-1.5 border-t border-divider pt-2">
                <p className="text-[10px] font-medium tracking-[0.02em] text-ink-muted">异常运行项</p>
                {abnormalItems.map((entry, index) => {
                  const key = entry.run_id || `${entry.process_name}-${index}`;
                  const label = `${entry.process_name || "未知任务"}${entry.game_name ? ` · ${entry.game_name}` : ""}`;
                  const detail = entry.error_summary || entry.status || "运行异常";
                  if (!onOpenHistory || !entry.run_id) {
                    return (
                      <div
                        key={key}
                        className="rounded-opt-sm bg-surface-2 px-2.5 py-2"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="min-w-0 flex-1 truncate text-[11px] font-medium text-ink-primary">{label}</span>
                          <GabInlineTag tone="danger">{entry.status || "异常"}</GabInlineTag>
                        </div>
                        <p className="mt-0.5 text-[10px] text-ink-secondary">{detail}</p>
                      </div>
                    );
                  }
                  return (
                    <button
                      key={key}
                      type="button"
                      data-testid={`inbox-abnormal-${entry.run_id}`}
                      onClick={() => onOpenHistory(entry.run_id)}
                      className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-opt-sm bg-surface-2 px-2.5 py-2 text-left transition-colors hover:bg-surface-3 focus-visible:outline-[1.5px] focus-visible:outline-offset-2 focus-visible:outline-[var(--opt-focus-outline)]"
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[11px] font-medium text-ink-primary">{label}</span>
                        <span className="mt-0.5 block truncate text-[10px] text-ink-secondary">{detail}</span>
                      </span>
                      <span className="shrink-0 text-[10px] font-medium text-status-info">
                        查看日志
                      </span>
                      <ChevronRight className="h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden="true" />
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </GabSurfaceCard>
  );
}

/**
 * Mobile Inbox view: daily reports only (no event-kind filter tabs / non-report cards),
 * with real game icons for breakdown rows and full-page detail navigation for anomalies.
 */
export function MobileInboxView({
  serverId,
  isOffline = false,
  isSyncing = false,
  onSyncNow,
  onOpenHistory,
}: MobileInboxViewProps) {
  const toast = useToast();
  const cache = useOfflineCache(serverId);
  const [expandedById, setExpandedById] = useState<Record<string, boolean>>({});
  const [generating, setGenerating] = useState(false);
  const [markingRead, setMarkingRead] = useState(false);
  const autoSyncRef = useRef<string>("");

  const items = useMemo(() => {
    const list = cache?.inboxItems ?? [];
    return [...list].sort((a, b) => b.seq - a.seq);
  }, [cache?.inboxItems]);

  const dailyReports = useMemo(
    () => items.filter((item) => item.kind === "daily_report"),
    [items],
  );

  const unreadDailyCount = useMemo(() => {
    if (!cache) return 0;
    return cache.inboxItems.filter(
      (item) => item.kind === "daily_report" && item.seq > cache.readSeq,
    ).length;
  }, [cache]);

  // Ensure the current host's inbox is fetched once when opening the tab online.
  useEffect(() => {
    if (!serverId || isOffline) return;
    if (autoSyncRef.current === serverId) return;
    if (cache && cache.lastSyncedAt > 0) {
      autoSyncRef.current = serverId;
      return;
    }
    autoSyncRef.current = serverId;
    void offlineSyncStore.syncHost(serverId).catch(() => undefined);
  }, [serverId, isOffline, cache]);

  // Mark inbox as read whenever viewed with new unread items.
  useEffect(() => {
    if (!serverId || !cache) return;
    if (unreadDailyCount > 0 || cache.syncedSeq > cache.readSeq) {
      void offlineSyncStore.markInboxRead(serverId).catch(() => undefined);
    }
  }, [serverId, cache, unreadDailyCount]);

  const busy = Boolean(isSyncing || generating);
  const lastSyncedLabel = formatSyncTime(cache?.lastSyncedAt ?? 0);

  const handleGenerateReport = useCallback(async () => {
    if (!serverId || isOffline || busy) return;
    setGenerating(true);
    try {
      const res = await triggerDailyReport({ force: true });
      if (!res || res.success === false) {
        throw new Error("服务端未返回日报");
      }
      if (res.item) {
        void offlineSyncStore
          .ingestLiveInboxItem(serverId, res.item, typeof res.item.seq === "number" ? res.item.seq : undefined)
          .catch(() => undefined);
      }
      if (onSyncNow) {
        onSyncNow();
      } else {
        await offlineSyncStore.syncHost(serverId);
      }
      toast.success("已生成今日日报");
    } catch (error) {
      toast.error("生成今日日报失败", describeError(error, "请检查主机连接"));
    } finally {
      setGenerating(false);
    }
  }, [serverId, isOffline, busy, onSyncNow, toast]);

  const handleMarkAllRead = useCallback(async () => {
    if (!serverId || markingRead) return;
    setMarkingRead(true);
    try {
      await offlineSyncStore.markInboxRead(serverId);
      toast.success("已全部标记为已读");
    } catch (error) {
      toast.error("标记已读失败", describeError(error, "请稍后重试"));
    } finally {
      setMarkingRead(false);
    }
  }, [serverId, markingRead, toast]);

  const toggleExpanded = useCallback((id: string) => {
    setExpandedById((prev) => ({ ...prev, [id]: !prev[id] }));
  }, []);

  return (
    <div className="flex min-w-0 flex-col gap-3" data-testid="mobile-inbox-view">
      <MobileSectionHeader
        title="01 / 每日运行日报"
        subtitle={
          isOffline ? (
            <GabStatusText tone="warning" dot>
              离线缓存{lastSyncedLabel ? ` · 已同步 ${lastSyncedLabel}` : ""}
            </GabStatusText>
          ) : lastSyncedLabel ? (
            <GabStatusText tone="success" dot>
              已同步 {lastSyncedLabel}
            </GabStatusText>
          ) : (
            <GabStatusText tone="neutral" dot>
              尚未同步
            </GabStatusText>
          )
        }
        actions={
          <>
            <GabButton
              variant="tonal"
              size="sm"
              disabled={isOffline || busy || !serverId}
              onClick={() => void handleGenerateReport()}
            >
              <FileText className="h-3 w-3" aria-hidden="true" />
              生成今日日报
            </GabButton>
            <GabButton
              variant="ghost"
              size="sm"
              disabled={!serverId || markingRead || unreadDailyCount === 0}
              onClick={() => void handleMarkAllRead()}
            >
              全部已读
            </GabButton>
          </>
        }
      />

      {!serverId ? (
        <GabSurfaceCard padding="md" interactive={false}>
          <p className="py-4 text-center text-xs text-ink-muted">尚未连接主机</p>
        </GabSurfaceCard>
      ) : dailyReports.length === 0 ? (
        <GabSurfaceCard padding="md" interactive={false}>
          <div className="flex flex-col items-center gap-1.5 py-4 text-center">
            <FileText className="h-4 w-4 text-ink-muted" aria-hidden="true" />
            <p className="text-xs text-ink-muted">
              {isOffline ? "离线状态下暂无缓存的每日运行日报" : "暂无每日运行日报"}
            </p>
          </div>
        </GabSurfaceCard>
      ) : (
        <div className="flex flex-col gap-2.5">
          {dailyReports.map((item) => (
            <DailyReportCard
              key={item.id}
              item={item}
              expanded={Boolean(expandedById[item.id])}
              onToggle={() => toggleExpanded(item.id)}
              onOpenHistory={onOpenHistory}
            />
          ))}
        </div>
      )}
    </div>
  );
}

export default MobileInboxView;
