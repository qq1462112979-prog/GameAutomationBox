import { Layers, Maximize2, Minus, Smartphone, X } from "lucide-react";
import { gabApi } from "@/api/client";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { ConnectionMode } from "@/hooks/useGabStore";

interface TauriWindowHandle {
  minimize: () => Promise<void>;
  toggleMaximize: () => Promise<void>;
  close: () => Promise<void>;
}

declare global {
  interface Window {
    __TAURI__?: {
      window?: {
        getCurrentWindow: () => TauriWindowHandle;
      };
    };
  }
}

interface TopbarProps {
  connectionMode: ConnectionMode;
  remoteEnabled: boolean;
  onOpenRemote?: () => void;
}

export function Topbar({ connectionMode, remoteEnabled, onOpenRemote }: TopbarProps) {
  const handleMinimize = async () => {
    try {
      if (window.__TAURI__?.window) {
        await window.__TAURI__.window.getCurrentWindow().minimize();
        return;
      }
      await gabApi.windowMinimize();
    } catch {
      // 忽略浏览器环境无窗口句柄
    }
  };

  const handleMaximize = async () => {
    try {
      if (window.__TAURI__?.window) {
        await window.__TAURI__.window.getCurrentWindow().toggleMaximize();
        return;
      }
      await gabApi.windowMaximize();
    } catch {
      // 忽略
    }
  };

  const handleClose = async () => {
    try {
      if (window.__TAURI__?.window) {
        await window.__TAURI__.window.getCurrentWindow().close();
        return;
      }
      await gabApi.windowClose();
    } catch {
      // 忽略
    }
  };

  const statusText =
    connectionMode === "ws"
      ? "服务在线"
      : connectionMode === "poll"
        ? "轮询模式"
        : connectionMode === "connecting"
          ? "连接中..."
          : "离线";

  const dotColor =
    connectionMode === "ws"
      ? "bg-emerald-400"
      : connectionMode === "poll"
        ? "bg-amber-400"
        : "bg-destructive";

  return (
    <header
      data-tauri-drag-region
      className="flex h-12 shrink-0 select-none items-center justify-between border-b border-border bg-popover px-4"
    >
      <div className="flex items-center gap-2.5" data-tauri-drag-region>
        <div className="flex h-7 w-7 items-center justify-center rounded-md bg-primary/15 text-primary">
          <Layers className="h-4 w-4" />
        </div>
        <span className="text-sm font-semibold tracking-tight text-foreground">
          GameAutomationBox
        </span>
        <Badge variant="success" className="font-mono">
          v0.2.0
        </Badge>
        <span className="hidden text-xs text-muted-foreground sm:inline">
          二游自动化日常控制台
        </span>
      </div>

      <div className="flex items-center gap-2">
        <div className="flex items-center gap-1.5 rounded-sm border border-border bg-background/60 px-2.5 py-1 text-xs text-muted-foreground">
          <span className={`h-1.5 w-1.5 rounded-full ${dotColor}`} />
          <span>{statusText}</span>
        </div>

        <Button
          size="sm"
          variant="outline"
          onClick={onOpenRemote}
          title="配置安卓移动入口与局域网/远程扫码控制"
        >
          <Smartphone className="h-3.5 w-3.5" />
          <span>安卓入口</span>
          {remoteEnabled && <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />}
        </Button>

        <div className="ml-1 flex items-center gap-1 border-l border-border pl-2">
          <Button
            size="icon"
            variant="ghost"
            className="h-7 w-7 text-muted-foreground hover:text-foreground"
            onClick={() => void handleMinimize()}
            title="最小化"
          >
            <Minus className="h-3.5 w-3.5" />
          </Button>
          <Button
            size="icon"
            variant="ghost"
            className="h-7 w-7 text-muted-foreground hover:text-foreground"
            onClick={() => void handleMaximize()}
            title="最大化/还原"
          >
            <Maximize2 className="h-3 w-3" />
          </Button>
          <Button
            size="icon"
            variant="ghost"
            className="h-7 w-7 text-muted-foreground hover:bg-destructive/20 hover:text-destructive"
            onClick={() => void handleClose()}
            title="关闭窗口"
          >
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>
    </header>
  );
}

