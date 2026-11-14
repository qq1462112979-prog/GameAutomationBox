import { useEffect, useState } from "react";
import { ArrowDown, ArrowUp, Copy, Play, Plus, Save, Square, Trash2 } from "lucide-react";
import { gabApi } from "@/api/client";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import type { QueueState, SequenceStep, TaskQueueConfig, ToolConfig } from "@/types/gab";

interface QueuePanelProps {
  queues: TaskQueueConfig[];
  tools: ToolConfig[];
  queueState: QueueState;
  onRefresh: () => Promise<void>;
  onNotify: (type: "info" | "error", text: string) => void;
}

export function QueuePanel({
  queues,
  tools,
  queueState,
  onRefresh,
  onNotify,
}: QueuePanelProps) {
  const [selectedQueueId, setSelectedQueueId] = useState<string>(queues[0]?.id || "");
  const [draft, setDraft] = useState<TaskQueueConfig | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const target = queues.find((q) => q.id === selectedQueueId) || queues[0] || null;
    if (target) {
      setSelectedQueueId(target.id);
      setDraft(JSON.parse(JSON.stringify(target)) as TaskQueueConfig);
    } else {
      setDraft(null);
    }
  }, [queues, selectedQueueId]);

  const toolMap = new Map(tools.map((t) => [t.id, t]));

  const updateStep = (idx: number, patch: Partial<SequenceStep>) => {
    if (!draft) return;
    const nextSteps = draft.steps.map((s, i) => (i === idx ? { ...s, ...patch } : s));
    setDraft({ ...draft, steps: nextSteps });
  };

  const moveStep = (idx: number, dir: -1 | 1) => {
    if (!draft) return;
    const target = idx + dir;
    if (target < 0 || target >= draft.steps.length) return;
    const nextSteps = [...draft.steps];
    [nextSteps[idx], nextSteps[target]] = [nextSteps[target], nextSteps[idx]];
    setDraft({ ...draft, steps: nextSteps });
  };

  const addStep = () => {
    if (!draft || tools.length === 0) return;
    const newStep: SequenceStep = {
      step_id: `step_${Date.now().toString(36).slice(-6)}`,
      tool_id: tools[0].id,
      enabled: true,
      param_mode: "preset",
      override_args: "",
      use_gui_mode: false,
      wait_after_seconds: 10,
    };
    setDraft({ ...draft, steps: [...draft.steps, newStep] });
  };

  const handleSave = async () => {
    if (!draft) return;
    setSaving(true);
    try {
      await gabApi.saveQueue(draft);
      await onRefresh();
      onNotify("info", `已保存任务序列【${draft.name}】`);
    } catch (err) {
      onNotify("error", err instanceof Error ? err.message : "保存队列失败");
    } finally {
      setSaving(false);
    }
  };

  const handleStart = async () => {
    if (!draft) return;
    try {
      await gabApi.runQueue(draft.id);
      onNotify("info", `已启动任务序列【${draft.name}】`);
      await onRefresh();
    } catch (err) {
      onNotify("error", err instanceof Error ? err.message : "启动队列失败");
    }
  };

  if (!draft) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>暂无任务队列</CardTitle>
          <CardDescription>请先添加脚本条目后配置任务序列。</CardDescription>
        </CardHeader>
      </Card>
    );
  }

  return (
    <div className="space-y-3">
      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Select value={draft.id} onValueChange={setSelectedQueueId}>
                <SelectTrigger className="w-56">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {queues.map((q) => (
                    <SelectItem key={q.id} value={q.id}>
                      {q.name} ({q.steps.length} 步)
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Input
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                className="w-48"
              />
            </div>

            <div className="flex items-center gap-2">
              <Button size="sm" variant="outline" onClick={addStep} disabled={tools.length === 0}>
                <Plus className="h-3.5 w-3.5" />
                <span>添加步骤</span>
              </Button>
              <Button size="sm" variant="secondary" disabled={saving} onClick={() => void handleSave()}>
                <Save className="h-3.5 w-3.5" />
                <span>{saving ? "保存中..." : "保存序列"}</span>
              </Button>
              {queueState.running ? (
                <Button size="sm" variant="destructive" onClick={() => void gabApi.stopQueue()}>
                  <Square className="h-3 w-3" />
                  <span>中止执行</span>
                </Button>
              ) : (
                <Button size="sm" onClick={() => void handleStart()}>
                  <Play className="h-3 w-3" />
                  <span>一键运行序列</span>
                </Button>
              )}
            </div>
          </div>
        </CardHeader>

        <CardContent className="space-y-2.5">
          {draft.steps.length === 0 ? (
            <div className="rounded-md border border-dashed border-border py-8 text-center text-xs text-muted-foreground">
              当前队列为空，点击右上角「添加步骤」编排日常清理顺序。
            </div>
          ) : (
            draft.steps.map((step, idx) => {
              const tool = toolMap.get(step.tool_id);
              const isPreset = step.param_mode !== "custom";
              const isActiveStep =
                queueState.running && queueState.current_step_index === idx;

              return (
                <div
                  key={step.step_id}
                  className={`rounded-md border p-3 transition-colors ${
                    isActiveStep
                      ? "border-emerald-500/60 bg-emerald-500/5"
                      : "border-border bg-background/50"
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Badge variant="outline" className="font-mono">
                        #{idx + 1}
                      </Badge>
                      <Switch
                        checked={step.enabled}
                        onCheckedChange={(v) => updateStep(idx, { enabled: v })}
                      />
                      <Select
                        value={step.tool_id}
                        onValueChange={(v) => updateStep(idx, { tool_id: v })}
                      >
                        <SelectTrigger className="w-52">
                          <SelectValue placeholder="选择脚本" />
                        </SelectTrigger>
                        <SelectContent>
                          {tools.map((t) => (
                            <SelectItem key={t.id} value={t.id}>
                              {t.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <Select
                        value={step.param_mode}
                        onValueChange={(v) => updateStep(idx, { param_mode: v })}
                      >
                        <SelectTrigger className="w-36">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="preset">preset · 跟随库设置</SelectItem>
                          <SelectItem value="custom">custom · 自定义覆盖</SelectItem>
                        </SelectContent>
                      </Select>

                      <div className="flex items-center gap-1 text-xs text-muted-foreground">
                        <span>间隔</span>
                        <Input
                          type="number"
                          value={step.wait_after_seconds}
                          onChange={(e) =>
                            updateStep(idx, { wait_after_seconds: Number(e.target.value) || 0 })
                          }
                          className="w-16 text-center"
                        />
                        <span>秒</span>
                      </div>

                      <Button
                        size="icon"
                        variant="ghost"
                        className="h-7 w-7"
                        disabled={idx === 0}
                        onClick={() => moveStep(idx, -1)}
                      >
                        <ArrowUp className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        className="h-7 w-7"
                        disabled={idx === draft.steps.length - 1}
                        onClick={() => moveStep(idx, 1)}
                      >
                        <ArrowDown className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        className="h-7 w-7 text-destructive hover:bg-destructive/15"
                        onClick={() =>
                          setDraft({
                            ...draft,
                            steps: draft.steps.filter((_, i) => i !== idx),
                          })
                        }
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </div>

                  <div className="mt-2.5 flex items-center gap-2">
                    {isPreset ? (
                      <div className="flex flex-1 items-center justify-between rounded-sm border border-border/70 bg-muted/60 px-2.5 py-1.5 font-mono text-[11px] text-muted-foreground">
                        <span className="truncate">
                          {tool?.cli_args || "(库中默认无参数)"}
                        </span>
                        <Badge variant="secondary" className="ml-2 shrink-0 text-[10px]">
                          跟随库中设置
                        </Badge>
                      </div>
                    ) : (
                      <>
                        <Input
                          value={step.override_args}
                          onChange={(e) => updateStep(idx, { override_args: e.target.value })}
                          placeholder="输入该步骤独立覆盖的 CLI 参数..."
                          className="flex-1 font-mono"
                        />
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() =>
                            updateStep(idx, { override_args: tool?.cli_args || "" })
                          }
                          title="将脚本库当前参数复制到此输入框"
                        >
                          <Copy className="h-3 w-3" />
                          <span>复制库参数</span>
                        </Button>
                      </>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </CardContent>
      </Card>
    </div>
  );
}

