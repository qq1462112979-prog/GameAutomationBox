import { useEffect, useState } from "react";
import { gabApi } from "@/api/client";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { OnRetryGameAction, OnStuckPolicy, ToolConfig } from "@/types/gab";

interface ToolConfigDialogProps {
  tool: ToolConfig | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: () => Promise<void>;
  onNotify: (type: "info" | "error", text: string) => void;
}

export function ToolConfigDialog({
  tool,
  open,
  onOpenChange,
  onSaved,
  onNotify,
}: ToolConfigDialogProps) {
  const [draft, setDraft] = useState<ToolConfig | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (tool) {
      setDraft(JSON.parse(JSON.stringify(tool)) as ToolConfig);
    }
  }, [tool]);

  if (!draft) return null;

  const updateWatchdog = <K extends keyof ToolConfig["watchdog"]>(
    key: K,
    val: ToolConfig["watchdog"][K],
  ) => {
    setDraft((prev) =>
      prev ? { ...prev, watchdog: { ...prev.watchdog, [key]: val } } : prev,
    );
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await gabApi.saveTool(draft);
      await onSaved();
      onNotify("info", `已保存脚本【${draft.name}】配置`);
      onOpenChange(false);
    } catch (err) {
      onNotify("error", err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>脚本配置 · {draft.name}</DialogTitle>
          <DialogDescription>
            管理脚本执行入口、CLI 参数、选填外部日志以及 Watchdog 三阶段闭环策略。
          </DialogDescription>
        </DialogHeader>

        <Tabs defaultValue="basic">
          <TabsList className="grid w-full grid-cols-2">
            <TabsTrigger value="basic">基础参数与入口</TabsTrigger>
            <TabsTrigger value="watchdog">Watchdog 三阶段守护</TabsTrigger>
          </TabsList>

          <TabsContent value="basic" className="max-h-[58vh] space-y-3 overflow-y-auto pr-1">
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-xs text-muted-foreground">脚本名称</label>
                <Input
                  value={draft.name}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs text-muted-foreground">适配器 ID</label>
                <Input value={draft.adapter_id} disabled />
              </div>
            </div>

            <div className="space-y-1">
              <label className="text-xs text-muted-foreground">自动化 CLI 入口路径</label>
              <Input
                value={draft.cli_exec_path}
                onChange={(e) => setDraft({ ...draft, cli_exec_path: e.target.value })}
                className="font-mono"
              />
            </div>

            <div className="space-y-1">
              <label className="text-xs text-muted-foreground">CLI 默认启动参数</label>
              <Input
                value={draft.cli_args}
                onChange={(e) => setDraft({ ...draft, cli_args: e.target.value })}
                placeholder="例如: --auto --exit"
                className="font-mono"
              />
            </div>

            <div className="space-y-1">
              <label className="text-xs text-muted-foreground">原生客户端 (GUI) 路径</label>
              <Input
                value={draft.gui_exec_path}
                onChange={(e) => setDraft({ ...draft, gui_exec_path: e.target.value })}
                className="font-mono"
              />
            </div>

            <div className="space-y-1">
              <label className="text-xs text-muted-foreground">
                外部日志路径（选填增强，留空则 100% 走标准输出）
              </label>
              <Input
                value={draft.external_log_path}
                onChange={(e) => setDraft({ ...draft, external_log_path: e.target.value })}
                className="font-mono"
              />
            </div>

            <div className="flex items-center justify-between rounded-md border border-border bg-background/50 px-3 py-2">
              <div>
                <div className="text-xs font-medium">启用该脚本</div>
                <div className="text-[11px] text-muted-foreground">禁用后无法手动或随队列运行</div>
              </div>
              <Switch
                checked={draft.enabled}
                onCheckedChange={(v) => setDraft({ ...draft, enabled: v })}
              />
            </div>

            <div className="flex items-center justify-between rounded-md border border-border bg-background/50 px-3 py-2">
              <div>
                <div className="text-xs font-medium">要求管理员权限 (UAC)</div>
                <div className="text-[11px] text-muted-foreground">脚本本身需要提权运行时开启</div>
              </div>
              <Switch
                checked={draft.require_admin}
                onCheckedChange={(v) => setDraft({ ...draft, require_admin: v })}
              />
            </div>
          </TabsContent>

          <TabsContent value="watchdog" className="max-h-[58vh] space-y-3 overflow-y-auto pr-1">
            <div className="flex items-center justify-between rounded-md border border-border bg-background/50 px-3 py-2">
              <div>
                <div className="text-xs font-medium">启用看门狗闭环守护</div>
                <div className="text-[11px] text-muted-foreground">
                  Monitor 感知 → Judge 判定 → Action 自愈
                </div>
              </div>
              <Switch
                checked={draft.watchdog.enabled}
                onCheckedChange={(v) => updateWatchdog("enabled", v)}
              />
            </div>

            <div className="rounded-md border border-border p-3 space-y-2.5">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-primary">
                01 · Monitor（感知层）
              </div>
              <div className="flex items-center justify-between text-xs">
                <span>联动监测所属游戏进程存活</span>
                <Switch
                  checked={draft.watchdog.monitor_game_process}
                  onCheckedChange={(v) => updateWatchdog("monitor_game_process", v)}
                />
              </div>
              <div className="flex items-center justify-between text-xs">
                <span>启用日志完成信号与阻塞词监听</span>
                <Switch
                  checked={draft.watchdog.enable_log_events}
                  onCheckedChange={(v) => updateWatchdog("enable_log_events", v)}
                />
              </div>
            </div>

            <div className="rounded-md border border-border p-3 space-y-2.5">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-primary">
                02 · Judge（判定层）
              </div>
              <div className="grid grid-cols-3 gap-2.5">
                <div className="space-y-1">
                  <label className="text-[11px] text-muted-foreground">总超时 (分)</label>
                  <Input
                    type="number"
                    value={draft.watchdog.max_duration_minutes}
                    onChange={(e) =>
                      updateWatchdog("max_duration_minutes", Number(e.target.value) || 45)
                    }
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] text-muted-foreground">静默超时 (分)</label>
                  <Input
                    type="number"
                    value={draft.watchdog.log_idle_minutes}
                    onChange={(e) =>
                      updateWatchdog("log_idle_minutes", Number(e.target.value) || 10)
                    }
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] text-muted-foreground">闪退阈值 (秒)</label>
                  <Input
                    type="number"
                    value={draft.watchdog.min_runtime_seconds}
                    onChange={(e) =>
                      updateWatchdog("min_runtime_seconds", Number(e.target.value) || 0)
                    }
                  />
                </div>
              </div>

              <div className="flex items-center justify-between text-xs">
                <span>黑盒完结兜底（游戏正常退出且脚本静默即视为完成）</span>
                <Switch
                  checked={draft.watchdog.treat_game_exit_as_done}
                  onCheckedChange={(v) => updateWatchdog("treat_game_exit_as_done", v)}
                />
              </div>
            </div>

            <div className="rounded-md border border-border p-3 space-y-2.5">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-primary">
                03 · Action（处置层）
              </div>
              <div className="grid grid-cols-3 gap-2.5">
                <div className="space-y-1">
                  <label className="text-[11px] text-muted-foreground">自动重试次数</label>
                  <Input
                    type="number"
                    value={draft.watchdog.max_retries}
                    onChange={(e) =>
                      updateWatchdog("max_retries", Math.max(0, Number(e.target.value) || 0))
                    }
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] text-muted-foreground">重试时游戏处置</label>
                  <Select
                    value={draft.watchdog.on_retry_game_action}
                    onValueChange={(v) =>
                      updateWatchdog("on_retry_game_action", v as OnRetryGameAction)
                    }
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="keep_game">维持游戏运行</SelectItem>
                      <SelectItem value="restart_game">重启游戏再试</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] text-muted-foreground">耗尽后终局策略</label>
                  <Select
                    value={draft.watchdog.on_stuck_policy}
                    onValueChange={(v) =>
                      updateWatchdog("on_stuck_policy", v as OnStuckPolicy)
                    }
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="terminate_and_next">终止并继续下一项</SelectItem>
                      <SelectItem value="abort_queue">中止整个任务队列</SelectItem>
                      <SelectItem value="ignore">仅记录异常报告</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="flex items-center justify-between text-xs">
                <span>常驻模式（命中完成后主动解绑收尾）</span>
                <Switch
                  checked={draft.watchdog.resident_mode}
                  onCheckedChange={(v) => updateWatchdog("resident_mode", v)}
                />
              </div>
            </div>
          </TabsContent>
        </Tabs>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button disabled={saving} onClick={() => void handleSave()}>
            {saving ? "保存中..." : "保存配置"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

