import { useState } from "react";
import { AlertTriangle, FileText, Trash2 } from "lucide-react";
import { gabApi } from "@/api/client";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { AnomalyReport, TaskRunRecord } from "@/types/gab";

interface HistoryPanelProps {
  history: TaskRunRecord[];
  anomalies: AnomalyReport[];
  onRefresh: () => Promise<void>;
  onNotify: (type: "info" | "error", text: string) => void;
}

export function HistoryPanel({
  history,
  anomalies,
  onRefresh,
  onNotify,
}: HistoryPanelProps) {
  const [logModalTitle, setLogModalTitle] = useState("");
  const [logLines, setLogLines] = useState<string[] | null>(null);

  const openLog = async (rec: TaskRunRecord) => {
    setLogModalTitle(`${rec.tool_name} · ${rec.start_time}`);
    try {
      const res = await gabApi.getHistoryLog(rec.run_id);
      if (res.lines) {
        setLogLines(res.lines);
      } else if (res.content) {
        setLogLines(res.content.split(/\r?\n/));
      } else {
        setLogLines(["(该次运行暂无留存日志)"]);
      }
    } catch (err) {
      onNotify("error", err instanceof Error ? err.message : "读取运行日志失败");
    }
  };

  const handleClearAnomalies = async () => {
    try {
      await gabApi.clearAnomalies();
      await onRefresh();
      onNotify("info", "已清空异常报告");
    } catch (err) {
      onNotify("error", err instanceof Error ? err.message : "清空异常报告失败");
    }
  };

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader className="pb-2.5">
          <CardTitle>近期运行历史 ({history.length})</CardTitle>
        </CardHeader>
        <CardContent className="max-h-[420px] space-y-2 overflow-y-auto">
          {history.length === 0 ? (
            <div className="py-8 text-center text-xs text-muted-foreground">暂无运行记录</div>
          ) : (
            history.map((rec) => (
              <div
                key={rec.run_id}
                className="flex items-center justify-between rounded-md border border-border bg-background/50 px-3 py-2 text-xs"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex items-center gap-2">
                    <span className="truncate font-medium text-foreground">{rec.tool_name}</span>
                    <Badge
                      variant={
                        rec.status === "completed"
                          ? "success"
                          : rec.status === "running"
                            ? "default"
                            : "destructive"
                      }
                    >
                      {rec.status}
                    </Badge>
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    {rec.start_time} · 耗时 {Math.round(rec.duration_seconds)}s
                  </div>
                </div>
                <Button size="sm" variant="outline" onClick={() => void openLog(rec)}>
                  <FileText className="h-3 w-3" />
                  <span>日志</span>
                </Button>
              </div>
            ))
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between pb-2.5">
          <CardTitle className="flex items-center gap-1.5">
            <AlertTriangle className="h-4 w-4 text-amber-400" />
            <span>异常自检报告 ({anomalies.length})</span>
          </CardTitle>
          {anomalies.length > 0 && (
            <Button size="sm" variant="ghost" onClick={() => void handleClearAnomalies()}>
              <Trash2 className="h-3 w-3" />
              <span>清空</span>
            </Button>
          )}
        </CardHeader>
        <CardContent className="max-h-[420px] space-y-2 overflow-y-auto">
          {anomalies.length === 0 ? (
            <div className="py-8 text-center text-xs text-muted-foreground">
              一切正常，暂无异常报告
            </div>
          ) : (
            anomalies.map((item) => (
              <div
                key={item.id}
                className="space-y-1 rounded-md border border-destructive/30 bg-destructive/5 p-3 text-xs"
              >
                <div className="flex items-center justify-between">
                  <span className="font-medium text-foreground">{item.tool_name}</span>
                  <Badge variant="destructive">{item.anomaly_type}</Badge>
                </div>
                <p className="text-muted-foreground">{item.summary}</p>
                <div className="text-[11px] text-muted-foreground/80">
                  {item.timestamp} · 处置: {item.policy_taken}
                </div>
              </div>
            ))
          )}
        </CardContent>
      </Card>

      <Dialog open={logLines !== null} onOpenChange={(o) => !o && setLogLines(null)}>
        <DialogContent className="max-w-3xl">
          <DialogHeader>
            <DialogTitle>{logModalTitle}</DialogTitle>
          </DialogHeader>
          <div className="max-h-[60vh] overflow-y-auto rounded-md border border-border bg-background p-3 font-mono text-[11px] leading-relaxed text-slate-300">
            {logLines?.map((line, i) => (
              <div key={i} className="whitespace-pre-wrap break-all">
                {line}
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

