import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Clock,
  Flame,
} from "lucide-react";
import {
  getHistoryCalendar,
  getHistoryCalendarYear,
  queryHistoryRecords,
} from "../../api/client.js";
import type {
  GameEntry,
  HistoryCalendarDay,
  HistoryCalendarResponse,
  HistoryCalendarSummary,
  HistoryCalendarYearResponse,
  ResolvedProcess,
  RunHistoryRecord,
} from "../../api/types.js";
import {
  WEEKDAY_LABELS_MON_FIRST,
  buildMonthGridCells,
  buildYearHeatmapMatrix,
  formatClockTime,
  formatCompactDuration,
  formatDateHeading,
  formatDayCellTooltip,
  formatMonthHeading,
  formatYearHeading,
  getCurrentLocalDate,
  getCurrentLocalMonth,
  getCurrentLocalYear,
  pickDefaultSelectedDate,
  resolveHistoryStatusMeta,
  shiftDateWithinMonth,
  shiftMonth,
} from "../../lib/calendarUtils.js";
import { ToolAvatar } from "../../lib/icons.js";
import { RunHistoryRecordList } from "./RunHistoryRecordList.js";
import {
  cacheCalendarMonth,
  cacheCalendarYear,
  cacheDayRecords,
  getCachedCalendarMonth,
  getCachedCalendarYear,
  getCachedDayRecords,
  useOfflineCache,
} from "../../mobile/offlineSyncStore.js";
import {
  OpticalCollapse,
  OpticalScrollEdgeFade,
  OpticalSelect,
  OpticalSlideView,
  type OpticalSlideDirection,
} from "../../optical/react/index.js";
import {
  GabBadge,
  GabButton,
  GabStatusText,
  GabTabs,
  type GabTabItem,
} from "../ui/index.js";

const ALL_GAMES_VALUE = "__all__";
const UNASSIGNED_GAME_VALUE = "__unassigned__";

const GRANULARITY_TABS: GabTabItem[] = [
  { id: "month", label: "月汇总" },
  { id: "year", label: "年汇总" },
];

const STATUS_FILTER_TABS: GabTabItem[] = [
  { id: "all", label: "全部" },
  { id: "abnormal", label: "仅异常" },
];

type CalendarGranularity = "month" | "year";
type StatusQuickFilter = "all" | "abnormal";

interface HoveredTileInfo {
  date: string;
  isToday: boolean;
  stats: HistoryCalendarDay | null;
  anchorRect: {
    left: number;
    right: number;
    top: number;
    bottom: number;
    width: number;
    height: number;
  };
}

interface TooltipCoords {
  left: number;
  top: number;
  placement: "top" | "bottom";
}

const pad2 = (value: number): string => String(value).padStart(2, "0");

function formatOfflineSyncTime(timestamp: number): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return "";
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "";
  return `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

export interface RunHistoryCalendarProps {
  games: GameEntry[];
  toolMap: ReadonlyMap<string, ResolvedProcess>;
  toolIconRevisions?: Record<string, number>;
  globalToolIconRevision?: number;
  refreshToken: number;
  onOpenHistory: (runId: string) => void;
  /** 移动端窄屏紧凑模式（居中触控色块 + 无横滚当日明细列表 + 禁用粘滞 hover 浮层） */
  compact?: boolean;
  /** 独立移动端主机缓存 ID；设置后支持离线缓存展示与在线写穿。 */
  offlineServerId?: string | null;
  /** 当前离线模式：跳过网络拉取并直接渲染本地缓存。 */
  isOffline?: boolean;
}

export function RunHistoryCalendar({
  games,
  toolMap,
  toolIconRevisions,
  globalToolIconRevision,
  refreshToken,
  onOpenHistory,
  compact = false,
  offlineServerId = null,
  isOffline = false,
}: RunHistoryCalendarProps) {
  const currentMonth = useMemo(() => getCurrentLocalMonth(), []);
  const currentYear = useMemo(() => getCurrentLocalYear(), []);
  const fallbackToday = useMemo(() => getCurrentLocalDate(), []);

  const [granularity, setGranularity] = useState<CalendarGranularity>("month");
  const [month, setMonth] = useState<string>(currentMonth);
  const [year, setYear] = useState<number>(currentYear);
  const [gameFilter, setGameFilter] = useState<string>(ALL_GAMES_VALUE);
  const [statusFilter, setStatusFilter] = useState<StatusQuickFilter>("all");
  const [selectedDate, setSelectedDate] = useState<string>(fallbackToday);
  const [periodSlideDir, setPeriodSlideDir] = useState<OpticalSlideDirection>(1);
  const [contentSlideDir, setContentSlideDir] = useState<OpticalSlideDirection>(1);
  const [dateSlideDir, setDateSlideDir] = useState<OpticalSlideDirection>(1);

  const [monthData, setMonthData] = useState<HistoryCalendarResponse | null>(null);
  const [yearData, setYearData] = useState<HistoryCalendarYearResponse | null>(null);
  const [calendarLoading, setCalendarLoading] = useState<boolean>(true);
  const [calendarError, setCalendarError] = useState<string | null>(null);
  const [calendarOfflineFallback, setCalendarOfflineFallback] = useState<boolean>(false);

  const [dayRecords, setDayRecords] = useState<RunHistoryRecord[]>([]);
  const [dayLoading, setDayLoading] = useState<boolean>(false);
  const [dayError, setDayError] = useState<string | null>(null);
  const [dayOfflineFallback, setDayOfflineFallback] = useState<boolean>(false);

  const [localRetryTick, setLocalRetryTick] = useState<number>(0);
  const [hoveredTile, setHoveredTile] = useState<HoveredTileInfo | null>(null);
  const [tooltipCoords, setTooltipCoords] = useState<TooltipCoords | null>(null);
  const [isGrabbingMonth, setIsGrabbingMonth] = useState<boolean>(false);
  const [monthDragOffsetX, setMonthDragOffsetX] = useState<number>(0);
  const cellButtonRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const tooltipRef = useRef<HTMLDivElement | null>(null);
  const dayListScrollRef = useRef<HTMLDivElement | null>(null);
  const monthDragRef = useRef<{
    pointerId: number | null;
    startX: number;
    startY: number;
    active: boolean;
    holdReady: boolean;
    cancelled: boolean;
    holdTimer: number | null;
  }>({
    pointerId: null,
    startX: 0,
    startY: 0,
    active: false,
    holdReady: false,
    cancelled: false,
    holdTimer: null,
  });
  const suppressNextClickRef = useRef<boolean>(false);

  const apiGameId = gameFilter === ALL_GAMES_VALUE ? undefined : gameFilter;
  const apiStatus = statusFilter === "abnormal" ? "abnormal" : undefined;
  const offlineCache = useOfflineCache(offlineServerId ?? null);
  const offlineLastSyncedAt = offlineCache?.lastSyncedAt ?? 0;
  const isDefaultCacheView =
    gameFilter === ALL_GAMES_VALUE && statusFilter === "all";

  // 拉取月度或年度聚合统计（离线时直接播种本地缓存，在线时写穿缓存）
  useEffect(() => {
    const controller = new AbortController();
    const canUseCache = Boolean(offlineServerId) && isDefaultCacheView;
    const cachedMonth =
      granularity === "month" && canUseCache && offlineServerId
        ? getCachedCalendarMonth(offlineServerId, month)
        : null;
    const cachedYear =
      granularity === "year" && canUseCache && offlineServerId
        ? getCachedCalendarYear(offlineServerId, year)
        : null;
    const hasCached = Boolean(cachedMonth || cachedYear);

    setCalendarError(null);

    if (cachedMonth) {
      setMonthData(cachedMonth);
      setSelectedDate((prev) => {
        if (prev.startsWith(`${cachedMonth.month}-`)) {
          return prev;
        }
        return pickDefaultSelectedDate(
          cachedMonth.month,
          cachedMonth.days,
          cachedMonth.today
        );
      });
    } else if (cachedYear) {
      setYearData(cachedYear);
    }

    if (isOffline) {
      if (!hasCached) {
        if (granularity === "month") {
          setMonthData(null);
        } else {
          setYearData(null);
        }
      }
      setCalendarOfflineFallback(hasCached);
      setCalendarLoading(false);
      return () => {
        controller.abort();
      };
    }

    setCalendarLoading(true);

    if (granularity === "month") {
      getHistoryCalendar({
        month,
        gameId: apiGameId,
        status: apiStatus,
        signal: controller.signal,
      })
        .then((res) => {
          if (controller.signal.aborted) return;
          setMonthData(res);
          setCalendarOfflineFallback(false);
          if (offlineServerId && isDefaultCacheView) {
            void cacheCalendarMonth(offlineServerId, month, res).catch(
              () => undefined
            );
          }
          setSelectedDate((prev) => {
            if (prev.startsWith(`${res.month}-`)) {
              return prev;
            }
            return pickDefaultSelectedDate(res.month, res.days, res.today);
          });
        })
        .catch((err: unknown) => {
          if (controller.signal.aborted) return;
          if (cachedMonth) {
            setMonthData(cachedMonth);
            setCalendarOfflineFallback(true);
            setCalendarError(null);
            return;
          }
          const msg = err instanceof Error ? err.message : "加载月度统计失败";
          setCalendarError(msg);
        })
        .finally(() => {
          if (!controller.signal.aborted) {
            setCalendarLoading(false);
          }
        });
    } else {
      getHistoryCalendarYear({
        year,
        gameId: apiGameId,
        status: apiStatus,
        signal: controller.signal,
      })
        .then((res) => {
          if (controller.signal.aborted) return;
          setYearData(res);
          setCalendarOfflineFallback(false);
          if (offlineServerId && isDefaultCacheView) {
            void cacheCalendarYear(offlineServerId, year, res).catch(
              () => undefined
            );
          }
        })
        .catch((err: unknown) => {
          if (controller.signal.aborted) return;
          if (cachedYear) {
            setYearData(cachedYear);
            setCalendarOfflineFallback(true);
            setCalendarError(null);
            return;
          }
          const msg = err instanceof Error ? err.message : "加载年度统计失败";
          setCalendarError(msg);
        })
        .finally(() => {
          if (!controller.signal.aborted) {
            setCalendarLoading(false);
          }
        });
    }

    return () => {
      controller.abort();
    };
  }, [
    granularity,
    month,
    year,
    apiGameId,
    apiStatus,
    refreshToken,
    localRetryTick,
    offlineServerId,
    isOffline,
    isDefaultCacheView,
    offlineLastSyncedAt,
  ]);

  // 仅在月汇总模式下按选中日拉取当日明细（离线缓存优先 + 在线写穿）
  useEffect(() => {
    if (granularity !== "month" || !selectedDate) return;
    const controller = new AbortController();
    const canUseCache = Boolean(offlineServerId) && isDefaultCacheView;
    const cachedDay =
      canUseCache && offlineServerId
        ? getCachedDayRecords(offlineServerId, selectedDate)
        : null;

    setDayError(null);

    if (cachedDay) {
      setDayRecords(cachedDay);
    }

    if (isOffline) {
      if (!cachedDay) {
        setDayRecords([]);
      }
      setDayOfflineFallback(Boolean(cachedDay));
      setDayLoading(false);
      return () => {
        controller.abort();
      };
    }

    setDayLoading(true);

    queryHistoryRecords({
      date: selectedDate,
      gameId: apiGameId,
      status: apiStatus,
      limit: 100,
      signal: controller.signal,
    })
      .then((res) => {
        if (controller.signal.aborted) return;
        const records = Array.isArray(res.records) ? res.records : [];
        setDayRecords(records);
        setDayOfflineFallback(false);
        if (offlineServerId && isDefaultCacheView) {
          void cacheDayRecords(offlineServerId, selectedDate, records).catch(
            () => undefined
          );
        }
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        if (cachedDay) {
          setDayRecords(cachedDay);
          setDayOfflineFallback(true);
          setDayError(null);
          return;
        }
        const msg = err instanceof Error ? err.message : "加载当日运行记录失败";
        setDayError(msg);
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setDayLoading(false);
        }
      });

    return () => {
      controller.abort();
    };
  }, [
    granularity,
    selectedDate,
    apiGameId,
    apiStatus,
    refreshToken,
    localRetryTick,
    offlineServerId,
    isOffline,
    isDefaultCacheView,
    offlineLastSyncedAt,
  ]);

  const gameSelectOptions = useMemo(
    () => [
      { value: ALL_GAMES_VALUE, label: "全部游戏" },
      ...games.map((g) => ({ value: g.id, label: g.name })),
      { value: UNASSIGNED_GAME_VALUE, label: "未归类 / 已删除" },
    ],
    [games]
  );

  const monthDayMap = useMemo(() => {
    const map = new Map<string, HistoryCalendarDay>();
    if (monthData?.days) {
      for (const day of monthData.days) map.set(day.date, day);
    }
    return map;
  }, [monthData]);

  const yearDayMap = useMemo(() => {
    const map = new Map<string, HistoryCalendarDay>();
    if (yearData?.days) {
      for (const day of yearData.days) map.set(day.date, day);
    }
    return map;
  }, [yearData]);

  const todayStr =
    (granularity === "month" ? monthData?.today : yearData?.today) || fallbackToday;

  const intensityMetric = statusFilter === "abnormal" ? "abnormal" : "completed";

  const monthCells = useMemo(
    () => buildMonthGridCells(month, monthDayMap, todayStr, intensityMetric),
    [month, monthDayMap, todayStr, intensityMetric]
  );

  const yearMatrix = useMemo(
    () => buildYearHeatmapMatrix(year, yearDayMap, todayStr, intensityMetric),
    [year, yearDayMap, todayStr, intensityMetric]
  );

  const summary: HistoryCalendarSummary | undefined =
    granularity === "month" ? monthData?.summary : yearData?.summary;

  const selectedDayStats = monthDayMap.get(selectedDate) ?? null;
  const isViewingCurrentPeriod =
    granularity === "month" ? month === currentMonth : year === currentYear;

  const handleSelectDate = useCallback((nextDate: string) => {
    setSelectedDate((prev) => {
      if (nextDate !== prev) {
        setDateSlideDir(nextDate > prev ? 1 : -1);
      }
      return nextDate;
    });
  }, []);

  const handleShiftPeriod = useCallback(
    (delta: number) => {
      const dir: OpticalSlideDirection = delta >= 0 ? 1 : -1;
      setPeriodSlideDir(dir);
      setContentSlideDir(dir);
      if (granularity === "month") {
        setMonth((prev) => shiftMonth(prev, delta));
      } else {
        setYear((prev) => Math.max(2000, Math.min(2100, prev + delta)));
      }
    },
    [granularity]
  );

  const clearMonthDragState = useCallback(() => {
    const st = monthDragRef.current;
    if (st.holdTimer !== null) {
      window.clearTimeout(st.holdTimer);
      st.holdTimer = null;
    }
    st.pointerId = null;
    st.active = false;
    st.holdReady = false;
    st.cancelled = false;
    setIsGrabbingMonth(false);
    setMonthDragOffsetX(0);
  }, []);

  useEffect(() => {
    return () => {
      const st = monthDragRef.current;
      if (st.holdTimer !== null) {
        window.clearTimeout(st.holdTimer);
        st.holdTimer = null;
      }
    };
  }, []);

  const handleMonthPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (
        event.pointerType === "mouse" &&
        typeof event.button === "number" &&
        event.button !== 0
      ) {
        return;
      }
      const pointerId = typeof event.pointerId === "number" ? event.pointerId : 1;
      const st = monthDragRef.current;
      if (st.holdTimer !== null) {
        window.clearTimeout(st.holdTimer);
      }
      st.pointerId = pointerId;
      st.startX = event.clientX;
      st.startY = event.clientY;
      st.active = false;
      st.holdReady = false;
      st.cancelled = false;
      st.holdTimer = window.setTimeout(() => {
        if (monthDragRef.current.pointerId === pointerId && !monthDragRef.current.cancelled) {
          monthDragRef.current.holdReady = true;
          setIsGrabbingMonth(true);
          setHoveredTile(null);
        }
      }, 140);
    },
    []
  );

  const handleMonthPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const st = monthDragRef.current;
      const pointerId = typeof event.pointerId === "number" ? event.pointerId : 1;
      if (st.pointerId !== pointerId || st.cancelled) return;
      const dx = event.clientX - st.startX;
      const dy = event.clientY - st.startY;

      if (!st.active) {
        if (!st.holdReady && Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) {
          st.cancelled = true;
          clearMonthDragState();
          return;
        }
        const horizontalIntent =
          (st.holdReady && Math.abs(dx) > 6) ||
          (Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy) * 1.35);
        if (!horizontalIntent) return;

        st.active = true;
        suppressNextClickRef.current = true;
        setIsGrabbingMonth(true);
        setHoveredTile(null);
        try {
          event.currentTarget.setPointerCapture?.(pointerId);
        } catch {
          // 兼容无 pointer capture 能力的测试环境
        }
      }

      const damped = Math.sign(dx) * Math.min(84, Math.abs(dx) * 0.55);
      setMonthDragOffsetX(damped);
    },
    [clearMonthDragState]
  );

  const handleMonthPointerEnd = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const st = monthDragRef.current;
      const pointerId = typeof event.pointerId === "number" ? event.pointerId : 1;
      if (st.pointerId !== pointerId) return;
      const wasActive = st.active;
      const dx = event.clientX - st.startX;
      try {
        if (event.currentTarget.hasPointerCapture?.(pointerId)) {
          event.currentTarget.releasePointerCapture?.(pointerId);
        }
      } catch {
        // 忽略释放异常
      }
      clearMonthDragState();

      if (wasActive) {
        if (Math.abs(dx) >= 52) {
          // 向左拖进入下个月，向右拖回到上个月
          handleShiftPeriod(dx < 0 ? 1 : -1);
        }
        window.setTimeout(() => {
          suppressNextClickRef.current = false;
        }, 0);
      }
    },
    [clearMonthDragState, handleShiftPeriod]
  );

  const handleMonthClickCapture = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      if (suppressNextClickRef.current) {
        event.preventDefault();
        event.stopPropagation();
        suppressNextClickRef.current = false;
      }
    },
    []
  );

  const handleJumpCurrent = () => {
    if (granularity === "month") {
      const dir: OpticalSlideDirection = month <= currentMonth ? 1 : -1;
      setPeriodSlideDir(dir);
      setContentSlideDir(dir);
      setMonth(currentMonth);
      handleSelectDate(todayStr);
    } else {
      const dir: OpticalSlideDirection = year <= currentYear ? 1 : -1;
      setPeriodSlideDir(dir);
      setContentSlideDir(dir);
      setYear(currentYear);
    }
  };

  const handleGranularityChange = (next: string) => {
    const target: CalendarGranularity = next === "year" ? "year" : "month";
    if (target === granularity) return;
    const dir: OpticalSlideDirection = target === "year" ? 1 : -1;
    setPeriodSlideDir(dir);
    setContentSlideDir(dir);
    setGranularity(target);
  };

  const handleGameFilterChange = (nextGame: string) => {
    if (nextGame === gameFilter) return;
    const prevIdx = gameSelectOptions.findIndex((o) => o.value === gameFilter);
    const nextIdx = gameSelectOptions.findIndex((o) => o.value === nextGame);
    setContentSlideDir(nextIdx >= prevIdx ? 1 : -1);
    setGameFilter(nextGame);
  };

  const handleStatusFilterChange = (next: string) => {
    const target: StatusQuickFilter = next === "abnormal" ? "abnormal" : "all";
    if (target === statusFilter) return;
    setContentSlideDir(target === "abnormal" ? 1 : -1);
    setStatusFilter(target);
  };

  const handleMonthKeyDown = useCallback(
    (event: KeyboardEvent<HTMLButtonElement>, dateKey: string) => {
      let delta = 0;
      if (event.key === "ArrowLeft") delta = -1;
      else if (event.key === "ArrowRight") delta = 1;
      else if (event.key === "ArrowUp") delta = -7;
      else if (event.key === "ArrowDown") delta = 7;
      else return;

      event.preventDefault();
      const nextDate = shiftDateWithinMonth(dateKey, delta, month);
      handleSelectDate(nextDate);
      cellButtonRefs.current.get(nextDate)?.focus();
    },
    [month, handleSelectDate]
  );

  const handleYearTileClick = useCallback(
    (dateKey: string) => {
      setHoveredTile(null);
      setPeriodSlideDir(-1);
      setContentSlideDir(-1);
      setMonth(dateKey.slice(0, 7));
      handleSelectDate(dateKey);
      setGranularity("month");
    },
    [handleSelectDate]
  );

  const showTileTooltip = useCallback(
    (
      el: HTMLElement,
      date: string,
      isToday: boolean,
      stats: HistoryCalendarDay | null
    ) => {
      if (compact) return;
      const rect = el.getBoundingClientRect();
      setHoveredTile({
        date,
        isToday,
        stats,
        anchorRect: {
          left: rect.left,
          right: rect.right,
          top: rect.top,
          bottom: rect.bottom,
          width: rect.width,
          height: rect.height,
        },
      });
    },
    [compact]
  );

  const hideTileTooltip = useCallback((date?: string) => {
    setHoveredTile((prev) => {
      if (!prev) return null;
      if (date && prev.date !== date) return prev;
      return null;
    });
  }, []);

  // 按实际渲染尺寸精确定位原生 .optical-popover（不覆写 transform，自动防视口裁切）
  useLayoutEffect(() => {
    if (!hoveredTile) {
      setTooltipCoords(null);
      return;
    }
    const el = tooltipRef.current;
    const width = el?.offsetWidth || 200;
    const height = el?.offsetHeight || 96;
    const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
    const vh = typeof window !== "undefined" ? window.innerHeight : 720;
    const margin = 12;
    const gap = 8;

    const anchor = hoveredTile.anchorRect;
    const centerX = anchor.left + anchor.width / 2;
    const left = Math.max(
      margin,
      Math.min(vw - margin - width, Math.round(centerX - width / 2))
    );

    const canPlaceTop = anchor.top - gap - height >= margin;
    const placement: "top" | "bottom" = canPlaceTop ? "top" : "bottom";
    const rawTop =
      placement === "top" ? anchor.top - gap - height : anchor.bottom + gap;
    const top = Math.max(
      margin,
      Math.min(vh - margin - height, Math.round(rawTop))
    );

    setTooltipCoords({ left, top, placement });
  }, [hoveredTile]);

  // 切换周期/粒度或滚动窗口时自动收起浮层提示
  useEffect(() => {
    setHoveredTile(null);
  }, [granularity, month, year]);

  useEffect(() => {
    if (!hoveredTile) return;
    const dismiss = () => setHoveredTile(null);
    window.addEventListener("scroll", dismiss, true);
    window.addEventListener("resize", dismiss);
    return () => {
      window.removeEventListener("scroll", dismiss, true);
      window.removeEventListener("resize", dismiss);
    };
  }, [hoveredTile]);

  const periodNoun = granularity === "month" ? "本月" : "本年";
  const periodSlideKey = granularity === "month" ? `m:${month}` : `y:${year}`;
  const contentSlideKey = `${periodSlideKey}|${gameFilter}|${statusFilter}`;

  const kpiSlabClass = compact
    ? "gab-cal-kpi-slab gab-cal-kpi-slab-compact"
    : "gab-cal-kpi-slab";
  const kpiNumClass = compact
    ? "gab-num optical-tabular text-lg font-semibold text-ink-primary"
    : "gab-num optical-tabular text-xl font-semibold text-ink-primary";
  const showOfflineBadge =
    Boolean(offlineServerId) &&
    (isOffline || calendarOfflineFallback || dayOfflineFallback);
  const offlineCacheEmpty =
    Boolean(offlineServerId) &&
    isOffline &&
    (granularity === "month" ? !monthData : !yearData);
  const offlineTimeLabel = formatOfflineSyncTime(offlineLastSyncedAt);

  return (
    <div
      className={
        compact
          ? "flex flex-col space-y-3 pb-2"
          : "flex flex-col space-y-4 pb-20 lg:h-[596px]"
      }
      data-testid="run-history-calendar"
      data-compact={compact ? "true" : undefined}
    >
      {/* 顶部控制条：统一 Sans 排版 + 标准分段控件 */}
      {compact ? (
        <div className="flex shrink-0 flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1">
              <GabButton
                variant="ghost"
                size="sm"
                iconOnly
                onClick={() => handleShiftPeriod(-1)}
                aria-label={granularity === "month" ? "上个月" : "上一年"}
                title={granularity === "month" ? "上个月" : "上一年"}
              >
                <ChevronLeft className="h-4 w-4" aria-hidden="true" />
              </GabButton>
              <OpticalSlideView
                activeKey={periodSlideKey}
                direction={periodSlideDir}
                className="min-w-[84px] text-center"
              >
                <span
                  className="gab-type-row-title optical-tabular inline-block font-semibold text-ink-primary"
                  data-testid="calendar-period-heading"
                >
                  {granularity === "month"
                    ? formatMonthHeading(month)
                    : formatYearHeading(year)}
                </span>
              </OpticalSlideView>
              <GabButton
                variant="ghost"
                size="sm"
                iconOnly
                onClick={() => handleShiftPeriod(1)}
                aria-label={granularity === "month" ? "下个月" : "下一年"}
                title={granularity === "month" ? "下个月" : "下一年"}
              >
                <ChevronRight className="h-4 w-4" aria-hidden="true" />
              </GabButton>
              {!isViewingCurrentPeriod ? (
                <GabButton
                  variant="ghost"
                  size="sm"
                  onClick={handleJumpCurrent}
                  className="shrink-0 px-1.5 text-xs"
                >
                  {granularity === "month" ? "本月" : "今年"}
                </GabButton>
              ) : null}
            </div>

            <GabTabs
              items={GRANULARITY_TABS}
              value={granularity}
              onChange={handleGranularityChange}
              variant="segmented"
              size="sm"
              ariaLabel="切换月汇总或年汇总"
              className="shrink-0"
            />
          </div>

          <div className="flex items-center gap-2">
            <OpticalSelect<string>
              options={gameSelectOptions}
              value={gameFilter}
              onChange={handleGameFilterChange}
              ariaLabel="按游戏筛选运行历史"
              size="sm"
              className="min-w-0 flex-1"
              triggerClassName="w-full"
            />
            <GabTabs
              items={STATUS_FILTER_TABS}
              value={statusFilter}
              onChange={handleStatusFilterChange}
              variant="segmented"
              size="sm"
              ariaLabel="按状态筛选运行历史"
              className="shrink-0"
            />
          </div>
        </div>
      ) : (
        <div className="flex min-h-[32px] shrink-0 flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-center gap-1.5">
            <GabButton
              variant="ghost"
              size="sm"
              iconOnly
              onClick={() => handleShiftPeriod(-1)}
              aria-label={granularity === "month" ? "上个月" : "上一年"}
              title={granularity === "month" ? "上个月" : "上一年"}
            >
              <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            </GabButton>
            <OpticalSlideView
              activeKey={periodSlideKey}
              direction={periodSlideDir}
              className="min-w-[92px] text-center"
            >
              <span
                className="gab-type-row-title optical-tabular inline-block font-semibold text-ink-primary"
                data-testid="calendar-period-heading"
              >
                {granularity === "month"
                  ? formatMonthHeading(month)
                  : formatYearHeading(year)}
              </span>
            </OpticalSlideView>
            <GabButton
              variant="ghost"
              size="sm"
              iconOnly
              onClick={() => handleShiftPeriod(1)}
              aria-label={granularity === "month" ? "下个月" : "下一年"}
              title={granularity === "month" ? "下个月" : "下一年"}
            >
              <ChevronRight className="h-4 w-4" aria-hidden="true" />
            </GabButton>
            {!isViewingCurrentPeriod ? (
              <GabButton
                variant="ghost"
                size="sm"
                onClick={handleJumpCurrent}
                className="ml-0.5"
              >
                {granularity === "month" ? "回到本月" : "回到今年"}
              </GabButton>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <GabTabs
              items={GRANULARITY_TABS}
              value={granularity}
              onChange={handleGranularityChange}
              variant="segmented"
              size="sm"
              ariaLabel="切换月汇总或年汇总"
            />
            <OpticalSelect<string>
              options={gameSelectOptions}
              value={gameFilter}
              onChange={handleGameFilterChange}
              ariaLabel="按游戏筛选运行历史"
              size="sm"
              triggerClassName="w-[156px]"
            />
            <GabTabs
              items={STATUS_FILTER_TABS}
              value={statusFilter}
              onChange={handleStatusFilterChange}
              variant="segmented"
              size="sm"
              ariaLabel="按状态筛选运行历史"
            />
          </div>
        </div>
      )}

      {/* 周期 / 粒度 / 游戏 / 状态切换：OpticalCollapse 平滑高度形变 + OpticalSlideView 方向滑动 */}
      <OpticalCollapse
        open
        contentKey={contentSlideKey}
        allowOverflowWhenSettled
      >
      <OpticalSlideView
        activeKey={contentSlideKey}
        direction={contentSlideDir}
        paneClassName={
          compact ? "flex flex-col gap-3" : "flex flex-col gap-4 lg:h-[468px]"
        }
      >
      {/* KPI 直线切割概览带（3px 纯画布切割缝，零细线） */}
      <div
        className={
          compact
            ? "gab-cal-kpi-grid shrink-0 grid-cols-2"
            : "gab-cal-kpi-grid shrink-0 grid-cols-2 lg:grid-cols-4"
        }
        data-testid="calendar-kpi-strip"
      >
        <div className={kpiSlabClass}>
          <div className="gab-type-meta text-ink-muted">{periodNoun}执行</div>
          <div className="mt-1 flex items-baseline gap-1">
            <span className={kpiNumClass}>
              {summary ? summary.total_runs : "—"}
            </span>
            <span className="gab-unit text-xs text-ink-muted">次</span>
          </div>
          <div className="gab-type-meta optical-tabular mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-ink-subtle">
            <span>活跃 {summary?.active_days ?? 0} 天</span>
            {summary &&
            (granularity === "year"
              ? summary.longest_streak_days > 1
              : summary.current_streak_days > 1) ? (
              <span className="inline-flex items-center gap-0.5 text-accent-fg">
                <Flame className="h-3 w-3" aria-hidden="true" />
                {granularity === "year"
                  ? `最长连跑 ${summary.longest_streak_days} 天`
                  : `连跑 ${summary.current_streak_days} 天`}
              </span>
            ) : null}
          </div>
        </div>

        <div className={kpiSlabClass}>
          <div className="gab-type-meta text-ink-muted">成功率</div>
          <div className="mt-1 flex items-baseline gap-0.5">
            <span className={kpiNumClass}>
              {summary && summary.success_rate !== null
                ? `${summary.success_rate.toFixed(1)}%`
                : "—"}
            </span>
          </div>
          <div className="gab-type-meta optical-tabular mt-1 text-ink-subtle">
            完成 {summary?.completed ?? 0} · 异常 {summary?.abnormal ?? 0}
          </div>
        </div>

        <div className={kpiSlabClass}>
          <div className="gab-type-meta text-ink-muted">累计耗时</div>
          <div className="mt-1 flex items-baseline gap-1">
            <span className={kpiNumClass}>
              {summary ? formatCompactDuration(summary.total_duration_seconds) : "—"}
            </span>
          </div>
          <div className="gab-type-meta optical-tabular mt-1 text-ink-subtle">
            日均{" "}
            {summary
              ? formatCompactDuration(summary.avg_daily_duration_seconds)
              : "0s"}
          </div>
        </div>

        <div className={kpiSlabClass}>
          <div className="gab-type-meta text-ink-muted">异常记录</div>
          <div className="mt-1 flex items-baseline gap-1">
            <span
              className={`gab-num optical-tabular ${compact ? "text-lg" : "text-xl"} font-semibold ${
                summary && summary.abnormal > 0
                  ? "text-status-danger"
                  : "text-ink-primary"
              }`}
            >
              {summary ? summary.abnormal : "—"}
            </span>
            <span className="gab-unit text-xs text-ink-muted">次</span>
          </div>
          <div className="gab-type-meta optical-tabular mt-1 text-ink-subtle">
            失败 {summary?.failed ?? 0} · 卡死 {summary?.stuck ?? 0} · 终止{" "}
            {summary?.terminated ?? 0}
          </div>
        </div>
      </div>

      {showOfflineBadge ? (
        <div
          className="flex items-center"
          data-testid="calendar-offline-badge"
        >
          <GabStatusText tone={isOffline ? "warning" : "info"}>
            离线缓存{offlineTimeLabel ? ` · 已同步 ${offlineTimeLabel}` : ""}
          </GabStatusText>
        </div>
      ) : null}

      {offlineCacheEmpty ? (
        <div
          className="flex items-center"
          data-testid="calendar-offline-empty"
        >
          <GabStatusText tone="neutral" dot={false}>
            {granularity === "month"
              ? "该月份暂无本地缓存，连上主机后自动同步"
              : "该年份暂无本地缓存，连上主机后自动同步"}
          </GabStatusText>
        </div>
      ) : null}

      {calendarError ? (
        <div className="flex items-center justify-between gap-3 rounded-opt-md bg-surface-1 px-4 py-2.5 text-status-danger">
          <div className="flex items-center gap-2 text-xs">
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{calendarError}</span>
          </div>
          <GabButton
            variant="ghost"
            size="sm"
            onClick={() => setLocalRetryTick((v) => v + 1)}
          >
            重试
          </GabButton>
        </div>
      ) : null}

      {granularity === "month" ? (
        /* ── 月汇总视图：整块高度彻底定死（网格行显式 minmax(0,1fr) 防止右侧明细撑破截断）+ 整区左右滑动切月 ── */
        <div
          className={
            compact
              ? "gab-cal-month-workspace flex flex-col gap-4"
              : "gab-cal-month-workspace grid grid-cols-1 gap-6 lg:min-h-0 lg:flex-1 lg:grid-cols-[auto_minmax(0,1fr)] lg:grid-rows-[minmax(0,1fr)]"
          }
          data-testid="calendar-month-workspace"
          data-grabbing={isGrabbingMonth ? "true" : undefined}
          style={{
            ...(compact ? { touchAction: "pan-y" as const } : {}),
            ...(monthDragOffsetX !== 0
              ? { transform: `translate3d(${monthDragOffsetX}px, 0, 0)` }
              : {}),
          }}
          onPointerDown={handleMonthPointerDown}
          onPointerMove={handleMonthPointerMove}
          onPointerUp={handleMonthPointerEnd}
          onPointerCancel={handleMonthPointerEnd}
          onClickCapture={handleMonthClickCapture}
        >
          {/* 左侧/上方：极简扁平主题反色梯度色块矩阵 */}
          <div
            className={compact ? "mx-auto w-fit pt-0.5" : "w-fit pt-0.5"}
            data-testid="calendar-month-grid"
          >
            <div
              className={
                compact
                  ? "mb-2 grid grid-cols-7 gap-2"
                  : "mb-2 grid grid-cols-7 gap-1.5"
              }
              aria-hidden="true"
            >
              {WEEKDAY_LABELS_MON_FIRST.map((dayLabel) => (
                <div
                  key={dayLabel}
                  className="gab-type-meta text-center text-ink-subtle"
                >
                  {dayLabel}
                </div>
              ))}
            </div>

            <div
              className={`grid grid-cols-7 ${compact ? "gap-2" : "gap-1.5"} transition-opacity duration-150 ${
                calendarLoading ? "opacity-60" : "opacity-100"
              }`}
              role="grid"
              aria-label={`${formatMonthHeading(month)} 运行日历`}
            >
              {monthCells.map((cell) => {
                const isSelected = cell.inRange && cell.date === selectedDate;
                const ariaLabel = cell.inRange
                  ? formatDayCellTooltip(cell.date, cell.verdict, cell.stats)
                  : cell.date;

                return (
                  <button
                    key={cell.date}
                    ref={(el) => {
                      if (cell.inRange) {
                        if (el) cellButtonRefs.current.set(cell.date, el);
                        else cellButtonRefs.current.delete(cell.date);
                      }
                    }}
                    type="button"
                    disabled={!cell.inRange}
                    tabIndex={cell.inRange ? (isSelected ? 0 : -1) : -1}
                    data-testid={`calendar-cell-${cell.date}`}
                    data-in-range={cell.inRange ? "true" : "false"}
                    data-level={cell.intensity}
                    data-selected={isSelected ? "true" : undefined}
                    aria-pressed={isSelected}
                    aria-label={ariaLabel}
                    onClick={() => handleSelectDate(cell.date)}
                    onKeyDown={(e) => handleMonthKeyDown(e, cell.date)}
                    onMouseEnter={(e) => {
                      if (cell.inRange) {
                        showTileTooltip(
                          e.currentTarget,
                          cell.date,
                          cell.isToday,
                          cell.stats
                        );
                      }
                    }}
                    onMouseLeave={() => hideTileTooltip(cell.date)}
                    onFocus={(e) => {
                      if (cell.inRange) {
                        showTileTooltip(
                          e.currentTarget,
                          cell.date,
                          cell.isToday,
                          cell.stats
                        );
                      }
                    }}
                    onBlur={() => hideTileTooltip(cell.date)}
                    className={`gab-cal-tile ${
                      compact
                        ? "gab-cal-tile-month-compact"
                        : "gab-cal-tile-month"
                    } optical-prism prism-hover ${
                      isSelected ? "prism-active optical-active-beam" : ""
                    }`}
                  >
                    {cell.isToday ? (
                      <span
                        className="gab-cal-tile-today-pip"
                        aria-hidden="true"
                      />
                    ) : null}
                  </button>
                );
              })}
            </div>
          </div>

          {/* 右侧/下方：融入画布背景的当日运行历史列表（严格 min-h-0 约束确保内部纵向滚动条生效 + 底部渐隐过渡） */}
          <div
            className={
              compact
                ? "flex min-h-0 min-w-0 flex-col"
                : "flex h-[320px] min-h-0 min-w-0 flex-col lg:h-full"
            }
            data-testid="calendar-day-detail"
          >
            <OpticalSlideView
              activeKey={selectedDate}
              direction={dateSlideDir}
              className="flex min-h-0 flex-1 flex-col"
              paneClassName="flex min-h-0 flex-1 flex-col"
            >
            <div className="mb-2 flex min-h-[28px] shrink-0 flex-wrap items-center justify-between gap-x-2 gap-y-1">
              <div className="flex items-center gap-2">
                <h4 className="gab-type-row-title font-semibold text-ink-primary">
                  {formatDateHeading(selectedDate)}
                </h4>
                {selectedDate === todayStr ? (
                  <GabBadge tone="running" size="sm">
                    今天
                  </GabBadge>
                ) : null}
              </div>
              <div className="gab-type-meta optical-tabular flex flex-wrap items-center gap-x-2 gap-y-0.5 text-ink-muted">
                <span>共 {selectedDayStats?.total ?? dayRecords.length} 次</span>
                {selectedDayStats && selectedDayStats.total > 0 ? (
                  <>
                    <span>·</span>
                    <span>完成 {selectedDayStats.completed}</span>
                    {selectedDayStats.abnormal > 0 ? (
                      <>
                        <span>·</span>
                        <span className="text-status-danger">
                          异常 {selectedDayStats.abnormal}
                        </span>
                      </>
                    ) : null}
                    <span>·</span>
                    <span className="inline-flex items-center gap-1">
                      <Clock className="h-3 w-3" aria-hidden="true" />
                      {formatCompactDuration(
                        selectedDayStats.total_duration_seconds
                      )}
                    </span>
                  </>
                ) : null}
              </div>
            </div>

            <div className="relative flex min-h-0 flex-1 flex-col border-t border-b border-divider">
              <div
                ref={dayListScrollRef}
                className={
                  compact
                    ? "min-h-0"
                    : "min-h-0 flex-1 overflow-x-auto overflow-y-auto gab-scroll-thin"
                }
              >
              {dayLoading && dayRecords.length === 0 ? (
                <div className="space-y-2 py-3" aria-busy="true">
                  {[0, 1, 2].map((idx) => (
                    <div
                      key={idx}
                      className="optical-shimmer h-9 rounded-opt-sm bg-surface-1"
                    />
                  ))}
                </div>
              ) : dayError ? (
                <div className="flex h-full flex-col items-center justify-center px-3 text-center text-xs text-status-danger">
                  <p>{dayError}</p>
                  <GabButton
                    variant="ghost"
                    size="sm"
                    className="mt-2"
                    onClick={() => setLocalRetryTick((v) => v + 1)}
                  >
                    重新加载
                  </GabButton>
                </div>
              ) : compact ? (
                dayRecords.length === 0 ? (
                  <div className="gab-type-meta flex h-full min-h-[200px] items-center justify-center px-3 text-center text-ink-muted">
                    {statusFilter === "abnormal"
                      ? "当日无异常运行记录"
                      : "当日无运行记录"}
                  </div>
                ) : (
                  <RunHistoryRecordList
                    records={dayRecords}
                    toolMap={toolMap}
                    toolIconRevisions={toolIconRevisions}
                    globalToolIconRevision={globalToolIconRevision}
                    onSelectRecord={(record) => onOpenHistory(record.run_id)}
                  />
                )
              ) : (
                <table className="optical-table w-full min-w-[440px] border-collapse text-left">
                  <thead className="sticky top-0 z-[1] bg-canvas text-[11px] font-mono text-ink-subtle">
                    <tr className="border-b border-divider">
                      <th
                        scope="col"
                        className="whitespace-nowrap px-3 py-2 font-medium"
                      >
                        脚本工具
                      </th>
                      <th
                        scope="col"
                        className="whitespace-nowrap px-3 py-2 font-medium"
                      >
                        启动时间
                      </th>
                      <th
                        scope="col"
                        className="whitespace-nowrap px-3 py-2 font-medium"
                      >
                        耗时
                      </th>
                      <th
                        scope="col"
                        className="whitespace-nowrap px-3 py-2 font-medium"
                      >
                        状态
                      </th>
                      <th
                        scope="col"
                        className="w-8 px-2 py-2"
                        aria-label="日志"
                      />
                    </tr>
                  </thead>
                  <tbody>
                    {dayRecords.length === 0 ? (
                      <tr>
                        <td
                          colSpan={5}
                          className="gab-type-meta h-[240px] px-3 text-center align-middle text-ink-muted"
                        >
                          {statusFilter === "abnormal"
                            ? "当日无异常运行记录"
                            : "当日无运行记录"}
                        </td>
                      </tr>
                    ) : (
                      dayRecords.map((record) => {
                        const tool = record.tool_id
                          ? toolMap.get(record.tool_id)
                          : undefined;
                        const avatarTool =
                          tool ??
                          (record.tool_id
                            ? { id: record.tool_id, name: record.tool_name }
                            : null);
                        const revision =
                          (record.tool_id
                            ? toolIconRevisions?.[record.tool_id]
                            : undefined) ??
                          globalToolIconRevision ??
                          0;
                        const statusMeta = resolveHistoryStatusMeta(record);

                        return (
                          <tr
                            key={record.run_id}
                            onClick={() => onOpenHistory(record.run_id)}
                            tabIndex={0}
                            role="button"
                            aria-label={`查看 ${record.tool_name || record.tool_id || "未知任务"} 运行日志`}
                            onKeyDown={(event) => {
                              if (event.key === "Enter" || event.key === " ") {
                                event.preventDefault();
                                onOpenHistory(record.run_id);
                              }
                            }}
                            className="group cursor-pointer focus-visible:outline-[1.5px] focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--opt-focus-outline)]"
                          >
                            <td className="px-3 py-2 align-middle">
                              <div className="flex min-w-0 items-center gap-2">
                                <ToolAvatar
                                  tool={avatarTool}
                                  size={22}
                                  revision={revision}
                                />
                                <span
                                  className="gab-type-body truncate font-medium text-ink-primary"
                                  title={
                                    record.tool_name ||
                                    record.tool_id ||
                                    "未知任务"
                                  }
                                >
                                  {record.tool_name ||
                                    record.tool_id ||
                                    "未知任务"}
                                </span>
                              </div>
                            </td>
                            <td className="optical-tabular whitespace-nowrap px-3 py-2 align-middle font-mono text-xs tabular-nums text-ink-secondary">
                              {formatClockTime(record.start_time)}
                            </td>
                            <td className="optical-tabular whitespace-nowrap px-3 py-2 align-middle font-mono text-xs tabular-nums text-ink-secondary">
                              {formatCompactDuration(record.duration_seconds)}
                            </td>
                            <td className="px-3 py-2 align-middle">
                              <GabBadge tone={statusMeta.tone} size="sm" dot>
                                {statusMeta.label}
                              </GabBadge>
                            </td>
                            <td className="w-8 px-2 py-2 align-middle">
                              <ChevronRight
                                className="h-3.5 w-3.5 text-ink-muted transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-ink-primary"
                                aria-hidden="true"
                              />
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              )}
              </div>
              <OpticalScrollEdgeFade
                targetRef={dayListScrollRef}
                top={false}
                bottom
                bottomHeight={32}
                rightInset={6}
              />
            </div>
            </OpticalSlideView>
          </div>
        </div>
      ) : (
        /* ── 年汇总视图：与月汇总同高锁定，彻底扁平 53 周 × 7 天梯度色块矩阵 ── */
        <div
          className="pt-1 lg:min-h-0 lg:flex-1"
          data-testid="calendar-year-heatmap"
        >
          <div className="overflow-x-auto pb-1 gab-scroll-thin">
            <div
              className={`inline-block transition-opacity duration-150 ${
                calendarLoading ? "opacity-60" : "opacity-100"
              }`}
            >
              <div
                className="flex gap-[3px]"
                role="grid"
                aria-label={`${formatYearHeading(year)} 运行日历`}
              >
                {yearMatrix.weeks.map((week, weekIdx) => (
                  <div
                    key={weekIdx}
                    className="flex flex-col gap-[3px]"
                    role="row"
                  >
                    {week.map((cell) => {
                      const ariaLabel = cell.inRange
                        ? formatDayCellTooltip(
                            cell.date,
                            cell.verdict,
                            cell.stats
                          )
                        : cell.date;
                      return (
                        <button
                          key={cell.date}
                          type="button"
                          disabled={!cell.inRange}
                          tabIndex={cell.inRange ? 0 : -1}
                          data-testid={`calendar-year-cell-${cell.date}`}
                          data-in-range={cell.inRange ? "true" : "false"}
                          data-level={cell.intensity}
                          aria-label={ariaLabel}
                          onClick={() => handleYearTileClick(cell.date)}
                          onMouseEnter={(e) => {
                            if (cell.inRange) {
                              showTileTooltip(
                                e.currentTarget,
                                cell.date,
                                cell.isToday,
                                cell.stats
                              );
                            }
                          }}
                          onMouseLeave={() => hideTileTooltip(cell.date)}
                          onFocus={(e) => {
                            if (cell.inRange) {
                              showTileTooltip(
                                e.currentTarget,
                                cell.date,
                                cell.isToday,
                                cell.stats
                              );
                            }
                          }}
                          onBlur={() => hideTileTooltip(cell.date)}
                          className="gab-cal-tile gab-cal-tile-year"
                        >
                          {cell.isToday ? (
                            <span
                              className="gab-cal-tile-today-pip"
                              aria-hidden="true"
                            />
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                ))}
              </div>

              {/* 底部对齐的月份标签（12px tile + 3px gap = 15px/周） */}
              <div
                className="relative mt-2 h-4 select-none text-[11px] text-ink-subtle"
                aria-hidden="true"
              >
                {yearMatrix.monthLabels.map((item) => (
                  <span
                    key={item.month}
                    className="absolute top-0 whitespace-nowrap"
                    style={{ left: `${item.weekIndex * 15}px` }}
                  >
                    {item.label}
                  </span>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
      </OpticalSlideView>
      </OpticalCollapse>

      {/* 原生 SSOT 玻璃浮层（直接复用 `.optical-popover`，零手写描边；移动端触控模式下禁用防粘滞遮挡） */}
      {!compact && hoveredTile && typeof document !== "undefined"
        ? createPortal(
            <div
              ref={tooltipRef}
              role="tooltip"
              data-testid="calendar-hover-tooltip"
              data-open={tooltipCoords ? "true" : "false"}
              data-placement={tooltipCoords?.placement ?? "top"}
              className="optical-popover gab-cal-popover-tip"
              style={
                tooltipCoords
                  ? {
                      left: `${tooltipCoords.left}px`,
                      top: `${tooltipCoords.top}px`,
                    }
                  : { left: "-9999px", top: "-9999px" }
              }
            >
              <div className="mb-1.5 flex items-center justify-between gap-3">
                <span className="gab-type-row-title text-[13px] font-semibold text-ink-primary">
                  {formatDateHeading(hoveredTile.date)}
                </span>
                {hoveredTile.isToday ? (
                  <span className="text-[11px] font-medium text-accent-fg">
                    今天
                  </span>
                ) : null}
              </div>

              <div className="space-y-1 text-xs">
                <div className="flex items-center justify-between gap-4">
                  <span className="text-ink-muted">执行次数</span>
                  <span className="optical-tabular font-mono font-semibold text-ink-primary">
                    {hoveredTile.stats ? `${hoveredTile.stats.total} 次` : "0 次"}
                  </span>
                </div>

                {hoveredTile.stats && hoveredTile.stats.total > 0 ? (
                  <>
                    <div className="flex items-center justify-between gap-4">
                      <span className="text-ink-muted">完成 / 异常</span>
                      <span className="optical-tabular font-mono font-semibold text-ink-primary">
                        <span>{hoveredTile.stats.completed}</span>
                        <span className="mx-1 text-ink-subtle">/</span>
                        <span
                          className={
                            hoveredTile.stats.abnormal > 0
                              ? "text-status-danger"
                              : "text-ink-secondary"
                          }
                        >
                          {hoveredTile.stats.abnormal}
                        </span>
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-4">
                      <span className="text-ink-muted">累计耗时</span>
                      <span className="optical-tabular font-mono font-semibold text-ink-primary">
                        {formatCompactDuration(
                          hoveredTile.stats.total_duration_seconds
                        )}
                      </span>
                    </div>
                  </>
                ) : null}
              </div>
            </div>,
            document.body
          )
        : null}
    </div>
  );
}

export default RunHistoryCalendar;
