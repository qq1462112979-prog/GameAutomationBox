import { useMemo, useState } from "react";
import { AlertTriangle, Clock, History, ListChecks, PlayCircle, PowerOff, RefreshCw } from "lucide-react";
import { gabApi } from "@/api/client";
import { GameControlBar } from "@/components/desktop/GameControlBar";
import { GameSidebar } from "@/components/desktop/GameSidebar";
import { HistoryPanel } from "@/components/desktop/HistoryPanel";
import { QueuePanel } from "@/components/desktop/QueuePanel";
import { RemotePortalDialog } from "@/components/desktop/RemotePortalDialog";
import { SchedulePanel } from "@/components/desktop/SchedulePanel";
import { TerminalPanel } from "@/components/desktop/TerminalPanel";
import { ToolCard } from "@/components/desktop/ToolCard";
import { ToolConfigDialog } from "@/components/desktop/ToolConfigDialog";
import { Topbar } from "@/components/desktop/Topbar";
import { RemoteAuthGate } from "@/components/shared/RemoteAuthGate";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useGabStore } from "@/hooks/useGabStore";
import type { ToolConfig } from "@/types/gab";

export function App() {
  const store = useGabStore();
  const [selectedGameId, setSelectedGameId] = useState<string>("all");
  const [busyToolId, setBusyToolId] = useState<string | null>(null);
  const [launchingGameId, setLaunchingGameId] = useState<string | null>(null);
  const [editingTool, setEditingTool] = useState<ToolConfig | null>(null);
  const [remoteDialogOpen, setRemoteDialogOpen] = useState(false);
  const [notice, setNotice] = useState<{ type: "info" | "error"; text: string } | null>(null);

  const games = store.config?.games ?? [];
  const tools = store.config?.tools ?? [];

  const selectedGame = useMemo(
    () => games.find((g) => g.id === selectedGameId) ?? null,
    [games, selectedGameId],
  );

  const visibleTools = useMemo(() => {
    if (selectedGameId === "all") return tools;
    return tools.filter((t) => t.game_id === selectedGameId);
  }, [selectedGameId, tools]);

  const showNotice = (type: "info" | "error", text: string) => {
    setNotice({ type, text });
    window.setTimeout(() => {
      setNotice((prev) => (prev?.text === text ? null : prev));
    }, 3500);
  };

  if (store.authRequired) {
    return (
      <RemoteAuthGate
        onSubmitPin={store.submitPin}
        onSubmitPairCode={store.submitPairCode}
      />
    );
  }

  const handleRunTool = async (toolId: string) => {
    setBusyToolId(toolId);
    try {
      await gabApi.runTool(toolId);
      showNotice("info", "已下发脚本运行指令");
      await store.refreshState();
    } catch (err) {
      showNotice("error", err instanceof Error ? err.message : "启动脚本失败");
    } finally {
      setBusyToolId(null);
    }
  };

  const handleStopTool = async (toolId: string) => {
    setBusyToolId(toolId);
    try {
      await gabApi.stopTool(toolId);
      showNotice("info", "已请求停止脚本");
      await store.refreshState();
    } catch (err) {
      showNotice("error", err instanceof Error ? err.message : "停止脚本失败");
    } finally {
      setBusyToolId(null);
    }
  };

  const handleLaunchGui = async (toolId: string) => {
    setBusyToolId(toolId);
    try {
      await gabApi.launchToolGui(toolId);
      showNotice("info", "已拉起原生脚本客户端");
    } catch (err) {
      showNotice("error", err instanceof Error ? err.message : "启动客户端失败");
    } finally {
      setBusyToolId(null);
    }
  };

  const handleLaunchGame = async (gameId: string) => {
    setLaunchingGameId(gameId);
    try {
      await gabApi.launchGame(gameId);
      showNotice("info", "已发送启动游戏/模拟器指令");
    } catch (err) {
      showNotice("error", err instanceof Error ? err.message : "启动游戏失败");
    } finally {
      setLaunchingGameId(null);
    }
  };

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-background text-foreground">
      <Topbar
        connectionMode={store.connectionMode}
        remoteEnabled={Boolean(store.config?.remote.enabled)}
        onOpenRemote={() => setRemoteDialogOpen(true)}
      />

      {store.shutdownRemainingSeconds !== null && store.shutdownRemainingSeconds > 0 && (
        <div className="flex items-center justify-between border-b border-destructive/30 bg-destructive/15 px-4 py-1.5 text-xs text-destructive">
          <span className="flex items-center gap-2 font-medium">
            <PowerOff className="h-3.5 w-3.5" />
            系统将在 {store.shutdownRemainingSeconds} 秒后执行定时关机/休眠动作
          </span>
          <Button
            size="sm"
            variant="destructive"
            className="h-6 px-2.5 text-[11px]"
            onClick={() => void gabApi.cancelShutdown()}
          >
            立即取消
          </Button>
        </div>
      )}

      {notice && (
        <div
          className={`flex items-center justify-between border-b px-4 py-1.5 text-xs ${
            notice.type === "error"
              ? "border-destructive/30 bg-destructive/15 text-destructive"
              : "border-primary/30 bg-primary/15 text-primary"
          }`}
        >
          <span>{notice.text}</span>
          <button
            type="button"
            className="text-[11px] opacity-70 hover:opacity-100"
            onClick={() => setNotice(null)}
          >
            关闭
          </button>
        </div>
      )}

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <GameSidebar
          games={games}
          tools={tools}
          runningTools={store.runningTools}
          selectedGameId={selectedGameId}
          onSelectGame={setSelectedGameId}
        />

        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <main className="flex-1 overflow-y-auto p-4">
            {store.loading ? (
              <div className="py-12 text-center text-xs text-muted-foreground">
                正在同步 GAB 核心服务状态...
              </div>
            ) : store.error ? (
              <Card className="border-destructive/40">
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-destructive">
                    <AlertTriangle className="h-4 w-4" />
                    无法连接后端服务
                  </CardTitle>
                  <CardDescription>{store.error}</CardDescription>
                </CardHeader>
                <CardContent>
                  <Button size="sm" onClick={() => void store.refreshState()}>
                    <RefreshCw className="h-3.5 w-3.5" />
                    <span>重试连接</span>
                  </Button>
                </CardContent>
              </Card>
            ) : (
              <Tabs defaultValue="console">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <TabsList>
                    <TabsTrigger value="console" className="gap-1.5">
                      <PlayCircle className="h-3.5 w-3.5" />
                      <span>脚本控制台</span>
                    </TabsTrigger>
                    <TabsTrigger value="queues" className="gap-1.5">
                      <ListChecks className="h-3.5 w-3.5" />
                      <span>任务序列 ({store.config?.queues.length ?? 0})</span>
                    </TabsTrigger>
                    <TabsTrigger value="schedules" className="gap-1.5">
                      <Clock className="h-3.5 w-3.5" />
                      <span>定时计划 ({store.config?.schedules.length ?? 0})</span>
                    </TabsTrigger>
                    <TabsTrigger value="history" className="gap-1.5">
                      <History className="h-3.5 w-3.5" />
                      <span>历史与异常 ({store.history.length})</span>
                    </TabsTrigger>
                  </TabsList>

                  {store.queueState.running && (
                    <div className="flex items-center gap-2">
                      <Badge variant="success" className="animate-pulse">
                        队列执行中：{store.queueState.queue_name || "日常序列"}
                      </Badge>
                      <Button
                        size="sm"
                        variant="destructive"
                        className="h-7 px-2.5"
                        onClick={() => void gabApi.stopQueue()}
                      >
                        中止队列
                      </Button>
                    </div>
                  )}
                </div>

                <TabsContent value="console" className="space-y-4">
                  {selectedGame && (
                    <GameControlBar
                      game={selectedGame}
                      launching={launchingGameId === selectedGame.id}
                      onLaunchGame={(id) => void handleLaunchGame(id)}
                    />
                  )}

                  {visibleTools.length === 0 ? (
                    <Card>
                      <CardContent className="py-10 text-center text-xs text-muted-foreground">
                        当前视图下暂无脚本条目。
                      </CardContent>
                    </Card>
                  ) : (
                    <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
                      {visibleTools.map((tool) => (
                        <ToolCard
                          key={tool.id}
                          tool={tool}
                          runningInfo={store.runningTools[tool.id]}
                          busy={busyToolId === tool.id}
                          onRun={(id) => void handleRunTool(id)}
                          onStop={(id) => void handleStopTool(id)}
                          onLaunchGui={(id) => void handleLaunchGui(id)}
                          onConfigure={(t) => setEditingTool(t)}
                        />
                      ))}
                    </div>
                  )}
                </TabsContent>

                <TabsContent value="queues">
                  <QueuePanel
                    queues={store.config?.queues ?? []}
                    tools={tools}
                    queueState={store.queueState}
                    onRefresh={store.refreshState}
                    onNotify={showNotice}
                  />
                </TabsContent>

                <TabsContent value="schedules">
                  <SchedulePanel
                    schedules={store.config?.schedules ?? []}
                    queues={store.config?.queues ?? []}
                    tools={tools}
                    onRefresh={store.refreshState}
                    onNotify={showNotice}
                  />
                </TabsContent>

                <TabsContent value="history">
                  <HistoryPanel
                    history={store.history}
                    anomalies={store.anomalies}
                    onRefresh={store.refreshState}
                    onNotify={showNotice}
                  />
                </TabsContent>
              </Tabs>
            )}
          </main>

          <TerminalPanel
            logs={store.logs}
            runningTools={store.runningTools}
            onClearLogs={store.clearLogs}
          />
        </div>
      </div>

      <ToolConfigDialog
        tool={editingTool}
        open={editingTool !== null}
        onOpenChange={(o) => !o && setEditingTool(null)}
        onSaved={store.refreshState}
        onNotify={showNotice}
      />

      <RemotePortalDialog
        open={remoteDialogOpen}
        onOpenChange={setRemoteDialogOpen}
        onSaved={store.refreshState}
        onNotify={showNotice}
      />
    </div>
  );
}
