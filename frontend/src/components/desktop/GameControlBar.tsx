import { MonitorPlay, Cpu, Shield } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { GameEntry } from "@/types/gab";

const POLICY_LABELS: Record<string, string> = {
  standard: "标准日常 (完结全关)",
  pipeline: "流水线串联 (保模拟器)",
  keep_alive: "前台常驻保活",
  night_idle: "夜间无人值守",
  custom: "自定义策略",
};

interface GameControlBarProps {
  game: GameEntry;
  launching: boolean;
  onLaunchGame: (gameId: string) => void;
}

export function GameControlBar({ game, launching, onLaunchGame }: GameControlBarProps) {
  return (
    <Card className="flex flex-wrap items-center justify-between gap-3 p-3.5">
      <div className="flex min-w-0 items-center gap-3">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-border bg-background/70">
          {game.game_exec_path ? (
            <img
              src={`/api/games/icon?path=${encodeURIComponent(game.game_exec_path)}`}
              alt=""
              className="h-6 w-6 object-contain"
            />
          ) : (
            <Cpu className="h-4 w-4 text-primary" />
          )}
        </div>
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h2 className="truncate text-sm font-semibold text-foreground">{game.name}</h2>
            <Badge variant="outline">
              {game.platform === "pc" ? "PC 客户端" : `模拟器 #${game.emulator_index}`}
            </Badge>
            <Badge variant="secondary" className="gap-1">
              <Shield className="h-3 w-3 text-primary" />
              {POLICY_LABELS[game.process_policy] || game.process_policy}
            </Badge>
          </div>
          <p className="mt-0.5 truncate text-xs text-muted-foreground">
            {game.platform === "pc"
              ? game.game_exec_path || "未配置游戏客户端路径"
              : game.emulator_dir || "未配置模拟器目录"}
          </p>
          {game.game_process_names.length > 0 && (
            <div className="mt-1 flex flex-wrap items-center gap-1">
              <span className="text-[11px] text-muted-foreground">关联进程:</span>
              {game.game_process_names.map((proc) => (
                <Badge key={proc} variant="outline" className="font-mono text-[10px] py-0">
                  {proc}
                </Badge>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="flex items-center gap-2">
        <Button
          size="sm"
          variant="secondary"
          disabled={launching}
          onClick={() => onLaunchGame(game.id)}
        >
          <MonitorPlay className="h-3.5 w-3.5" />
          <span>{launching ? "启动中..." : "启动游戏 / 模拟器"}</span>
        </Button>
      </div>
    </Card>
  );
}

