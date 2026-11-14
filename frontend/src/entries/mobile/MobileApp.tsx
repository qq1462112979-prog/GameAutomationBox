import { useEffect, useState } from "react";
import {
  AlertTriangle,
  History,
  Layers,
  ListChecks,
  LogOut,
  Play,
  PowerOff,
  RefreshCw,
  Square,
  TerminalSquare,
} from "lucide-react";
import { gabApi } from "@/api/client";
import { RemoteAuthGate } from "@/components/shared/RemoteAuthGate";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useGabStore } from "@/hooks/useGabStore";

export function MobileApp() {
  const store = useGabStore();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pairingAutoDone, setPairingAutoDone] = useState(false);

  // 扫码 ?pair=xxxxxx 自动免密配对
  useEffect(() => {
    if (pairingAutoDone) return;
    const params = new URLSearchParams(window.location.search);
    const pairCode = params.get("pair");
    if (pairCode) {
      setPairingAutoDone(true);
      void store
        .submitPairCode(pairCode)
        .then(() => {
          params.delete("pair");
          const next = params.toString();
          const cleanUrl = `${window.location.pathname}${next ? `?${next}` : ""}`;
          window.history.replaceState({}, "", cleanUrl);
        })
        .catch(() => {
          // 失败时交由 RemoteAuthGate 手动处理
        });
    }
  }, [pairingAutoDone, store]);

  const showToast = (msg: string) => {
    setNotice(msg);
    window.setTimeout(() => setNotice((p) => (p === msg ? null : p)), 3000);
  };

  if (store.authRequired) {
    return (
      <RemoteAuthGate
        onSubmitPin={store.submitPin}
        onSubmitPairCode={store.submitPairCode}
      />
    );
  }

  const tools = store.config?.tools ?? [];
  const queues = store.config?.queues ?? [];

  const handleRunTool = async (toolId: string) => {
    setBusyId(toolId);
    try {
      await gabApi.runTool(toolId);
      showToast("已下发运行指令");
      await store.refreshState();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "启动失败");
    } finally {
      setBusyId(null);
    }
  };

  const handleStopTool = async (toolId: string) => {
    setBusyId(toolId);
    try {
      await gabApi.stopTool(toolId);
      showToast("已发送停止指令");
      await store.refreshState();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "停止失败");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground">
      <header className="sticky top-0 z-20 flex h-12 items-center justify-between border-b border-border bg-popover/95 px-4 backdrop-blur">
        <div className="flex items-center gap-2">
          <div className="flex h-7 w-7 items-center justify-center rounded-md bg-primary/15 text-primary">
            <Layers className="h-4 w-4" />
          </div>
          <span className="text-sm font-semibold">GAB Mobile</span>
          <Badge variant={store.connectionMode === "ws" ? "success" : "warning"}>
            {store.connectionMode === "ws" ? "WS 在线" : "轮询"}
          </Badge>
        </div>

        <div className="flex items-center gap-1">
          <Button
            size="icon"
            variant="ghost"
            className="h-8 w-8"
            onClick={() => void store.refreshState()}
            title="刷新"
          >
            <RefreshCw className="h-4 w-4" />
          </Button>
          <Button
            size="icon"
            variant="ghost"
            className="h-8 w-8 text-muted-foreground"
            onClick={() =>
              void gabApi.logoutRemote().then(() => window.location.reload())
            }
            title="退出登录"
          >
            <LogOut className="h-4 w-4" />
          </Button>
        </div>
      </header>

      {store.shutdownRemainingSeconds !== null && store.shutdownRemainingSeconds > 0 && (
        <div className="flex items-center justify-between border-b border-destructive/30 bg-destructive/15 px-4 py-2 text-xs text-destructive">
          <span className="flex items-center gap-1.5 font-medium">
            <PowerOff className="h-3.5 w-3.5" />
            {store.shutdownRemainingSeconds}s 后将关机/休眠
          </span>
          <Button
            size="sm"
            variant="destructive"
            className="h-7 px-2.5"
            onClick={() => void gabApi.cancelShutdown()}
          >
            取消
          </Button>
        </div>
      )}

      {notice && (
        <div className="border-b border-primary/30 bg-primary/15 px-4 py-1.5 text-center text-xs text-primary">
          {notice}
        </div>
      )}

      <main className="flex-1 p-3.5">
        <Tabs defaultValue="control">
          <TabsList className="grid w-full grid-cols-3 h-9">
            <TabsTrigger value="control" className="gap-1.5">
              <ListChecks className="h-3.5 w-3.5" />
              <span>控制</span>
            </TabsTrigger>
            <TabsTrigger value="logs" className="gap-1.5">
              <TerminalSquare className="h-3.5 w-3.5" />
              <span>终端 ({store.logs.length})</span>
            </TabsTrigger>
            <TabsTrigger value="history" className="gap-1.5">
              <History className="h-3.5 w-3.5" />
              <span>记录</span>
            </TabsTrigger>
          </TabsList>

          <TabsContent value="control" className="space-y-3">
            {queues.length > 0 && (
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="flex items-center justify-between">
                    <span>一键任务序列</span>
                    {store.queueState.running && (
                      <Badge variant="success" className="animate-pulse">
                        执行中
                      </Badge>
                    )}
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-2">
                  {queues.map((q) => (
                    <div
                      key={q.id}
                      className="flex items-center justify-between rounded-md border border-border bg-background/60 p-2.5"
                    >
                      <div className="min-w-0">
                        <div className="truncate text-xs font-medium">{q.name}</div>
                        <div className="text-[11px] text-muted-foreground">
                          共 {q.steps.filter((s) => s.enabled).length} 个启用步骤
                        </div>
                      </div>
                      {store.queueState.running ? (
                        <Button
                          size="sm"
                          variant="destructive"
                          onClick={() => void gabApi.stopQueue()}
                        >
                          <Square className="h-3.5 w-3.5" />
                          <span>中止</span>
                        </Button>
                      ) : (
                        <Button
                          size="sm"
                          onClick={() =>
                            void gabApi
                              .runQueue(q.id)
                              .then(() => showToast(`已启动队列 ${q.name}`))
                          }
                        >
                          <Play className="h-3.5 w-3.5" />
                          <span>启动</span>
                        </Button>
                      )}
                    </div>
                  ))}
                </CardContent>
              </Card>
            )}

            <div className="space-y-2.5">
              {tools.map((tool) => {
                const isRunning = Boolean(store.runningTools[tool.id]);
                return (
                  <Card key={tool.id}>
                    <CardContent className="flex items-center justify-between gap-3 p-3.5">
                      <div className="min-w-0 space-y-1">
                        <div className="flex items-center gap-2">
                          <span
                            className={`h-2 w-2 shrink-0 rounded-full ${
                              isRunning ? "bg-emerald-400 animate-pulse" : "bg-muted-foreground/50"
                            }`}
                          />
                          <span className="truncate text-sm font-medium">{tool.name}</span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <Badge variant="outline" className="font-mono text-[10px]">
                            {tool.adapter_id}
                          </Badge>
                          <Badge variant={isRunning ? "success" : "secondary"}>
                            {isRunning ? "运行中" : "待命"}
                          </Badge>
                        </div>
                      </div>

                      {isRunning ? (
                        <Button
                          variant="destructive"
                          className="h-9 px-4"
                          disabled={busyId === tool.id}
                          onClick={() => void handleStopTool(tool.id)}
                        >
                          <Square className="h-3.5 w-3.5" />
                          <span>停止</span>
                        </Button>
                      ) : (
                        <Button
                          className="h-9 px-4"
                          disabled={busyId === tool.id || !tool.enabled}
                          onClick={() => void handleRunTool(tool.id)}
                        >
                          <Play className="h-3.5 w-3.5" />
                          <span>执行</span>
                        </Button>
                      )}
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          </TabsContent>

          <TabsContent value="logs">
            <Card>
              <CardHeader className="flex flex-row items-center justify-between pb-2">
                <CardTitle>实时终端</CardTitle>
                <Button size="sm" variant="ghost" onClick={store.clearLogs}>
                  清空
                </Button>
              </CardHeader>
              <CardContent>
                <div className="h-[62vh] overflow-y-auto rounded-md border border-border bg-background p-2.5 font-mono text-[11px] leading-relaxed text-slate-300">
                  {store.logs.length === 0
                    ? "暂无日志"
                    : store.logs.map((line, i) => (
                        <div key={i} className="whitespace-pre-wrap break-all">
                          {line}
                        </div>
                      ))}
                </div>
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="history" className="space-y-2.5">
            {store.anomalies.length > 0 && (
              <Card className="border-destructive/40">
                <CardHeader className="pb-2">
                  <CardTitle className="flex items-center gap-1.5 text-destructive">
                    <AlertTriangle className="h-4 w-4" />
                    <span>异常提醒 ({store.anomalies.length})</span>
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-2 text-xs">
                  {store.anomalies.slice(0, 5).map((a) => (
                    <div key={a.id} className="rounded-sm bg-destructive/10 p-2">
                      <div className="font-medium">{a.tool_name}</div>
                      <div className="text-muted-foreground">{a.summary}</div>
                    </div>
                  ))}
                </CardContent>
              </Card>
            )}

            <Card>
              <CardHeader className="pb-2">
                <CardTitle>近期运行记录</CardTitle>
              </CardHeader>
              <CardContent className="space-y-2">
                {store.history.length === 0 ? (
                  <div className="py-6 text-center text-xs text-muted-foreground">暂无记录</div>
                ) : (
                  store.history.slice(0, 20).map((rec) => (
                    <div
                      key={rec.run_id}
                      className="flex items-center justify-between rounded-sm border border-border bg-background/50 px-2.5 py-2 text-xs"
                    >
                      <div>
                        <div className="font-medium">{rec.tool_name}</div>
                        <div className="text-[11px] text-muted-foreground">{rec.start_time}</div>
                      </div>
                      <Badge variant={rec.status === "completed" ? "success" : "secondary"}>
                        {rec.status}
                      </Badge>
                    </div>
                  ))
                )}
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      </main>
    </div>
  );
}
