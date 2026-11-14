import { Monitor, Play, Settings2, Square, Terminal } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import type { RunningToolSummary, ToolConfig } from "@/types/gab";

interface ToolCardProps {
  tool: ToolConfig;
  runningInfo?: RunningToolSummary;
  busy?: boolean;
  onRun: (toolId: string) => void;
  onStop: (toolId: string) => void;
  onLaunchGui: (toolId: string) => void;
  onConfigure: (tool: ToolConfig) => void;
}

export function ToolCard({
  tool,
  runningInfo,
  busy = false,
  onRun,
  onStop,
  onLaunchGui,
  onConfigure,
}: ToolCardProps) {
  const isRunning = Boolean(runningInfo);
  const statusBadge = isRunning
    ? { variant: "success" as const, label: "运行中" }
    : tool.last_status === "error" || tool.last_status === "stuck"
      ? { variant: "destructive" as const, label: tool.last_status === "stuck" ? "曾卡死" : "异常" }
      : tool.last_status === "success"
        ? { variant: "outline" as const, label: "上次成功" }
        : { variant: "secondary" as const, label: "待命" };

  return (
    <Card className="flex flex-col justify-between transition-colors hover:border-border-strong">
      <CardHeader className="pb-2.5">
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <span
              className={`h-2 w-2 shrink-0 rounded-full ${
                isRunning
                  ? "bg-emerald-400 animate-pulse"
                  : tool.last_status === "error" || tool.last_status === "stuck"
                    ? "bg-destructive"
                    : "bg-muted-foreground/50"
              }`}
            />
            <CardTitle className="truncate">{tool.name}</CardTitle>
          </div>
          <Badge variant={statusBadge.variant} className="shrink-0">
            {statusBadge.label}
          </Badge>
        </div>

        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          <Badge variant="outline" className="font-mono text-[10px]">
            {tool.adapter_id}
          </Badge>
          {tool.watchdog.enabled && (
            <Badge variant="secondary" className="text-[10px]">
              看门狗 {tool.watchdog.max_duration_minutes}m
            </Badge>
          )}
          {tool.require_admin && (
            <Badge variant="warning" className="text-[10px]">
              UAC 提权
            </Badge>
          )}
        </div>
      </CardHeader>

      <CardContent className="space-y-1.5 pb-3 text-xs text-muted-foreground">
        <div className="flex items-center gap-1.5 rounded-sm border border-border bg-background/60 px-2 py-1 font-mono text-[11px]">
          <Terminal className="h-3 w-3 shrink-0 text-primary" />
          <span className="truncate" title={tool.cli_args || "无参数"}>
            {tool.cli_args || "(无默认 CLI 参数)"}
          </span>
        </div>
        {tool.last_run_time && (
          <div className="text-[11px] text-muted-foreground/80">
            上次运行：{tool.last_run_time}
          </div>
        )}
      </CardContent>

      <CardFooter className="flex items-center justify-between gap-2 border-t border-border/70 pt-3">
        <div className="flex items-center gap-1.5">
          {isRunning ? (
            <Button
              size="sm"
              variant="destructive"
              disabled={busy}
              onClick={() => onStop(tool.id)}
            >
              <Square className="h-3 w-3" />
              <span>停止</span>
            </Button>
          ) : (
            <Button
              size="sm"
              variant="default"
              disabled={busy || !tool.enabled}
              onClick={() => onRun(tool.id)}
            >
              <Play className="h-3 w-3" />
              <span>执行日常</span>
            </Button>
          )}

          {tool.gui_exec_path && (
            <Button
              size="icon"
              variant="outline"
              className="h-7 w-7"
              disabled={busy}
              onClick={() => onLaunchGui(tool.id)}
              title="无参启动原生客户端 (GUI)"
            >
              <Monitor className="h-3.5 w-3.5" />
            </Button>
          )}
        </div>

        <Button
          size="icon"
          variant="ghost"
          className="h-7 w-7 text-muted-foreground hover:text-foreground"
          onClick={() => onConfigure(tool)}
          title="脚本参数与 Watchdog 三阶段配置"
        >
          <Settings2 className="h-3.5 w-3.5" />
        </Button>
      </CardFooter>
    </Card>
  );
}

