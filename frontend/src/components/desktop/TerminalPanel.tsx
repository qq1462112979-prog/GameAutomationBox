import { useEffect, useRef, useState } from "react";
import { Send, TerminalSquare, Trash2 } from "lucide-react";
import { gabApi } from "@/api/client";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { RunningToolSummary } from "@/types/gab";

interface TerminalPanelProps {
  logs: string[];
  runningTools: Record<string, RunningToolSummary>;
  onClearLogs: () => void;
}

export function TerminalPanel({ logs, runningTools, onClearLogs }: TerminalPanelProps) {
  const [autoScroll, setAutoScroll] = useState(true);
  const [stdinText, setStdinText] = useState("");
  const containerRef = useRef<HTMLDivElement | null>(null);

  const runningEntries = Object.values(runningTools);
  const activeToolId = runningEntries[0]?.tool_id;

  useEffect(() => {
    if (autoScroll && containerRef.current) {
      containerRef.current.scrollTop = containerRef.current.scrollHeight;
    }
  }, [logs, autoScroll]);

  const handleSendStdin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeToolId || !stdinText.trim()) return;
    const payload = stdinText;
    setStdinText("");
    try {
      await gabApi.sendToolStdin(activeToolId, payload);
    } catch {
      // 错误日志由后端/WS 反馈
    }
  };

  return (
    <section className="flex h-60 shrink-0 flex-col border-t border-border bg-popover/90">
      <div className="flex h-9 items-center justify-between border-b border-border px-4">
        <div className="flex items-center gap-2">
          <TerminalSquare className="h-3.5 w-3.5 text-primary" />
          <span className="text-xs font-semibold text-foreground">实时运行终端</span>
          <Badge variant="secondary" className="font-mono text-[10px]">
            {logs.length} 行
          </Badge>
        </div>

        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant={autoScroll ? "secondary" : "ghost"}
            className="h-6 px-2 text-[11px]"
            onClick={() => setAutoScroll((v) => !v)}
          >
            自动滚屏: {autoScroll ? "开" : "关"}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="h-6 px-2 text-[11px] text-muted-foreground hover:text-foreground"
            onClick={() => {
              onClearLogs();
              void gabApi.clearServerLogs().catch(() => {});
            }}
          >
            <Trash2 className="h-3 w-3" />
            <span>清空</span>
          </Button>
        </div>
      </div>

      <div
        ref={containerRef}
        className="flex-1 overflow-y-auto bg-background/90 px-4 py-2 font-mono text-[12px] leading-relaxed text-slate-300"
      >
        {logs.length === 0 ? (
          <div className="py-4 text-center text-xs text-muted-foreground">
            暂无运行日志，启动脚本或任务序列后将在此实时输出。
          </div>
        ) : (
          logs.map((line, idx) => (
            <div key={idx} className="whitespace-pre-wrap break-all">
              {line}
            </div>
          ))
        )}
      </div>

      {activeToolId && (
        <form
          onSubmit={(e) => void handleSendStdin(e)}
          className="flex items-center gap-2 border-t border-border bg-card/50 px-4 py-1.5"
        >
          <span className="shrink-0 text-[11px] text-muted-foreground">
            向 [{runningEntries[0]?.tool_name || activeToolId}] 发送输入:
          </span>
          <Input
            value={stdinText}
            onChange={(e) => setStdinText(e.target.value)}
            placeholder="输入交互内容并回车..."
            className="h-7 font-mono text-xs"
          />
          <Button type="submit" size="sm" className="h-7 px-2.5">
            <Send className="h-3 w-3" />
            <span>发送</span>
          </Button>
        </form>
      )}
    </section>
  );
}

