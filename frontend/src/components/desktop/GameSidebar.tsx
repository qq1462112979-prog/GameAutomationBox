import { Gamepad2, LayoutGrid } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import type { GameEntry, RunningToolSummary, ToolConfig } from "@/types/gab";

interface GameSidebarProps {
  games: GameEntry[];
  tools: ToolConfig[];
  runningTools: Record<string, RunningToolSummary>;
  selectedGameId: string;
  onSelectGame: (gameId: string) => void;
}

export function GameSidebar({
  games,
  tools,
  runningTools,
  selectedGameId,
  onSelectGame,
}: GameSidebarProps) {
  const sortedGames = [...games].sort((a, b) => a.sort_order - b.sort_order);

  return (
    <aside className="flex w-56 shrink-0 flex-col border-r border-border bg-popover/60 p-3">
      <div className="mb-2 flex items-center justify-between px-2">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
          游戏库 ({games.length})
        </span>
      </div>

      <nav className="flex-1 space-y-1 overflow-y-auto pr-0.5">
        <button
          type="button"
          onClick={() => onSelectGame("all")}
          className={cn(
            "flex w-full items-center justify-between rounded-md px-2.5 py-2 text-left text-xs transition-colors",
            selectedGameId === "all"
              ? "bg-primary/15 font-medium text-primary"
              : "text-muted-foreground hover:bg-secondary/70 hover:text-foreground",
          )}
        >
          <span className="flex items-center gap-2 truncate">
            <LayoutGrid className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">全部游戏与脚本</span>
          </span>
          <Badge variant="secondary" className="px-1.5 py-0 text-[10px]">
            {tools.length}
          </Badge>
        </button>

        {sortedGames.map((game) => {
          const gameTools = tools.filter((t) => t.game_id === game.id);
          const hasRunning = gameTools.some((t) => Boolean(runningTools[t.id]));
          const active = selectedGameId === game.id;

          return (
            <button
              key={game.id}
              type="button"
              onClick={() => onSelectGame(game.id)}
              className={cn(
                "flex w-full items-center justify-between rounded-md px-2.5 py-2 text-left text-xs transition-colors",
                active
                  ? "bg-primary/15 font-medium text-primary"
                  : "text-muted-foreground hover:bg-secondary/70 hover:text-foreground",
              )}
            >
              <span className="flex min-w-0 items-center gap-2">
                {game.game_exec_path ? (
                  <img
                    src={`/api/games/icon?path=${encodeURIComponent(game.game_exec_path)}`}
                    alt=""
                    className="h-4 w-4 shrink-0 rounded-sm object-contain"
                    onError={(e) => {
                      (e.currentTarget as HTMLImageElement).style.display = "none";
                    }}
                  />
                ) : (
                  <Gamepad2 className="h-3.5 w-3.5 shrink-0" />
                )}
                <span className="truncate">{game.name}</span>
              </span>

              <span className="ml-1.5 flex shrink-0 items-center gap-1.5">
                {hasRunning && (
                  <span
                    className="h-1.5 w-1.5 rounded-full bg-emerald-400"
                    title="有脚本正在运行"
                  />
                )}
                <Badge variant="secondary" className="px-1.5 py-0 text-[10px]">
                  {gameTools.length}
                </Badge>
              </span>
            </button>
          );
        })}
      </nav>
    </aside>
  );
}

