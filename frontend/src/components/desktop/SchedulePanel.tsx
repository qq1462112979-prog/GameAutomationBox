import { useState } from "react";
import { Play, Plus, RefreshCw, Trash2 } from "lucide-react";
import { gabApi } from "@/api/client";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import type { ScheduleItem, TaskQueueConfig, ToolConfig } from "@/types/gab";

interface SchedulePanelProps {
  schedules: ScheduleItem[];
  queues: TaskQueueConfig[];
  tools: ToolConfig[];
  onRefresh: () => Promise<void>;
  onNotify: (type: "info" | "error", text: string) => void;
}

export function SchedulePanel({
  schedules,
  queues,
  tools,
  onRefresh,
  onNotify,
}: SchedulePanelProps) {
  const [busyId, setBusyId] = useState<string | null>(null);

  const handleSave = async (item: ScheduleItem) => {
    setBusyId(item.id);
    try {
      await gabApi.saveSchedule(item);
      await onRefresh();
      onNotify("info", `已保存定时计划【${item.name}】`);
    } catch (err) {
      onNotify("error", err instanceof Error ? err.message : "保存定时计划失败");
    } finally {
      setBusyId(null);
    }
  };

  const handleAdd = async () => {
    const newItem: ScheduleItem = {
      id: `sched_${Date.now().toString(36).slice(-6)}`,
      name: "新定时日常计划",
      enabled: false,
      target_type: queues.length > 0 ? "queue" : "tool",
      target_id: queues[0]?.id || tools[0]?.id || "",
      schedule_mode: "daily",
      daily_time: "04:30",
      interval_minutes: 240,
      weekdays: [0, 1, 2, 3, 4, 5, 6],
      last_triggered_date: null,
      last_triggered_ts: 0,
      post_action: "none",
      action_condition: "always",
      sync_to_windows: false,
      wake_to_run: true,
    };
    await handleSave(newItem);
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <div className="text-xs text-muted-foreground">
          支持内置定时轮询与 Windows 任务计划程序托管（支持离线拉起与睡眠唤醒）。
        </div>
        <Button size="sm" onClick={() => void handleAdd()}>
          <Plus className="h-3.5 w-3.5" />
          <span>新建计划</span>
        </Button>
      </div>

      {schedules.length === 0 ? (
        <Card>
          <CardContent className="py-8 text-center text-xs text-muted-foreground">
            暂无定时计划，点击右上角「新建计划」创建。
          </CardContent>
        </Card>
      ) : (
        schedules.map((item) => (
          <ScheduleCard
            key={item.id}
            item={item}
            queues={queues}
            tools={tools}
            busy={busyId === item.id}
            onSave={(next) => void handleSave(next)}
            onDelete={async () => {
              setBusyId(item.id);
              try {
                await gabApi.deleteSchedule(item.id);
                await onRefresh();
                onNotify("info", `已删除计划【${item.name}】`);
              } catch (err) {
                onNotify("error", err instanceof Error ? err.message : "删除失败");
              } finally {
                setBusyId(null);
              }
            }}
            onTrigger={async () => {
              setBusyId(item.id);
              try {
                await gabApi.triggerSchedule(item.id);
                onNotify("info", `已立即触发计划【${item.name}】`);
              } catch (err) {
                onNotify("error", err instanceof Error ? err.message : "触发失败");
              } finally {
                setBusyId(null);
              }
            }}
          />
        ))
      )}
    </div>
  );
}

function ScheduleCard({
  item,
  queues,
  tools,
  busy,
  onSave,
  onDelete,
  onTrigger,
}: {
  item: ScheduleItem;
  queues: TaskQueueConfig[];
  tools: ToolConfig[];
  busy: boolean;
  onSave: (next: ScheduleItem) => void;
  onDelete: () => Promise<void>;
  onTrigger: () => Promise<void>;
}) {
  const [draft, setDraft] = useState<ScheduleItem>(item);

  return (
    <Card>
      <CardHeader className="pb-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <Switch
              checked={draft.enabled}
              onCheckedChange={(v) => setDraft({ ...draft, enabled: v })}
            />
            <Input
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              className="w-52 font-medium"
            />
            {draft.sync_to_windows && (
              <Badge variant="default" className="text-[10px]">
                Windows 托管
              </Badge>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void onTrigger()}>
              <Play className="h-3 w-3" />
              <span>立即触发</span>
            </Button>
            <Button size="sm" disabled={busy} onClick={() => onSave(draft)}>
              <RefreshCw className="h-3 w-3" />
              <span>保存同步</span>
            </Button>
            <Button
              size="icon"
              variant="ghost"
              className="h-8 w-8 text-destructive hover:bg-destructive/15"
              disabled={busy}
              onClick={() => void onDelete()}
            >
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>
      </CardHeader>

      <CardContent className="grid grid-cols-1 gap-3 pt-1 md:grid-cols-4">
        <div className="space-y-1">
          <label className="text-[11px] text-muted-foreground">执行目标</label>
          <Select
            value={`${draft.target_type}:${draft.target_id}`}
            onValueChange={(v) => {
              const [type, id] = v.split(":");
              setDraft({ ...draft, target_type: type, target_id: id });
            }}
          >
            <SelectTrigger>
              <SelectValue placeholder="选择队列或脚本" />
            </SelectTrigger>
            <SelectContent>
              {queues.map((q) => (
                <SelectItem key={`queue:${q.id}`} value={`queue:${q.id}`}>
                  [队列] {q.name}
                </SelectItem>
              ))}
              {tools.map((t) => (
                <SelectItem key={`tool:${t.id}`} value={`tool:${t.id}`}>
                  [脚本] {t.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-1">
          <label className="text-[11px] text-muted-foreground">触发方式</label>
          <Select
            value={draft.schedule_mode}
            onValueChange={(v) => setDraft({ ...draft, schedule_mode: v })}
          >
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="daily">每日固定时间</SelectItem>
              <SelectItem value="interval">每隔 N 分钟</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-1">
          <label className="text-[11px] text-muted-foreground">
            {draft.schedule_mode === "daily" ? "触发时间 (HH:MM)" : "间隔分钟数"}
          </label>
          {draft.schedule_mode === "daily" ? (
            <Input
              value={draft.daily_time}
              onChange={(e) => setDraft({ ...draft, daily_time: e.target.value })}
              placeholder="04:30"
              className="font-mono"
            />
          ) : (
            <Input
              type="number"
              value={draft.interval_minutes}
              onChange={(e) =>
                setDraft({ ...draft, interval_minutes: Number(e.target.value) || 60 })
              }
            />
          )}
        </div>

        <div className="flex flex-col justify-end gap-1.5">
          <div className="flex items-center justify-between text-xs">
            <span>托管至 Windows 任务计划</span>
            <Switch
              checked={draft.sync_to_windows}
              onCheckedChange={(v) => setDraft({ ...draft, sync_to_windows: v })}
            />
          </div>
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>允许睡眠唤醒 (WakeToRun)</span>
            <Switch
              checked={draft.wake_to_run}
              onCheckedChange={(v) => setDraft({ ...draft, wake_to_run: v })}
            />
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
