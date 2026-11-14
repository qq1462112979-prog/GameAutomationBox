import { useEffect, useState } from "react";
import { QrCode, RefreshCw, ShieldCheck } from "lucide-react";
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
import { Switch } from "@/components/ui/switch";

interface RemotePortalDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: () => Promise<void>;
  onNotify: (type: "info" | "error", text: string) => void;
}

interface RemoteInfoPayload {
  enabled?: boolean;
  require_pin?: boolean;
  pin_code?: string;
  custom_remote_url?: string;
  token_ttl_hours?: number;
  mobile_url?: string;
  recommended_urls?: string[];
}

export function RemotePortalDialog({
  open,
  onOpenChange,
  onSaved,
  onNotify,
}: RemotePortalDialogProps) {
  const [enabled, setEnabled] = useState(false);
  const [requirePin, setRequirePin] = useState(true);
  const [pinCode, setPinCode] = useState("");
  const [customUrl, setCustomUrl] = useState("");
  const [targetBaseUrl, setTargetBaseUrl] = useState("");
  const [qrSvg, setQrSvg] = useState("");
  const [qrUrl, setQrUrl] = useState("");
  const [saving, setSaving] = useState(false);

  const loadInfo = async () => {
    try {
      const info = (await gabApi.getRemoteInfo()) as RemoteInfoPayload;
      setEnabled(Boolean(info.enabled));
      setRequirePin(info.require_pin !== false);
      setPinCode(info.pin_code || "");
      setCustomUrl(info.custom_remote_url || "");
      const defaultBase =
        info.recommended_urls?.[0] || info.mobile_url || window.location.origin;
      setTargetBaseUrl(defaultBase);
    } catch (err) {
      onNotify("error", err instanceof Error ? err.message : "加载远程信息失败");
    }
  };

  useEffect(() => {
    if (open) {
      setQrSvg("");
      void loadInfo();
    }
  }, [open]);

  const handleSave = async () => {
    setSaving(true);
    try {
      await gabApi.saveRemoteConfig({
        enabled,
        require_pin: requirePin,
        pin_code: pinCode,
        custom_remote_url: customUrl,
        token_ttl_hours: 168,
      });
      await onSaved();
      onNotify("info", "已更新远程访问配置");
    } catch (err) {
      onNotify("error", err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  };

  const handleBuildQr = async (withPairingCode: boolean) => {
    if (!targetBaseUrl.trim()) return;
    try {
      const res = await gabApi.buildPairingQr({
        base_url: targetBaseUrl.trim(),
        with_pairing_code: withPairingCode,
      });
      setQrSvg(res.svg);
      setQrUrl(res.url);
    } catch (err) {
      onNotify("error", err instanceof Error ? err.message : "生成二维码失败");
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>安卓端与远程控制入口</DialogTitle>
          <DialogDescription>
            配置局域网 / Tailscale 远程访问、口令保护与 5 分钟一次性免密配对二维码。
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <div className="flex items-center justify-between rounded-md border border-border bg-background/50 px-3 py-2 text-xs">
            <div>
              <div className="font-medium">开启远程监听 (0.0.0.0)</div>
              <div className="text-[11px] text-muted-foreground">允许局域网或虚拟组网设备访问</div>
            </div>
            <Switch checked={enabled} onCheckedChange={setEnabled} />
          </div>

          <div className="flex items-center justify-between rounded-md border border-border bg-background/50 px-3 py-2 text-xs">
            <div>
              <div className="font-medium">非本机请求口令认证</div>
              <div className="text-[11px] text-muted-foreground">本机回环仍保持免密直连</div>
            </div>
            <Switch checked={requirePin} onCheckedChange={setRequirePin} />
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div className="space-y-1">
              <label className="text-[11px] text-muted-foreground">访问口令 (PIN)</label>
              <div className="flex gap-1.5">
                <Input
                  value={pinCode}
                  onChange={(e) => setPinCode(e.target.value)}
                  placeholder="4~16 位口令"
                  className="font-mono"
                />
                <Button
                  size="icon"
                  variant="outline"
                  onClick={() =>
                    void gabApi.generateRemotePin().then((r) => {
                      const nextPin = (r as RemoteInfoPayload).pin_code;
                      if (nextPin) setPinCode(nextPin);
                      onNotify("info", "已生成新 6 位口令");
                    })
                  }
                  title="随机生成新口令"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>

            <div className="space-y-1">
              <label className="text-[11px] text-muted-foreground">扫码接入地址</label>
              <Input
                value={targetBaseUrl}
                onChange={(e) => setTargetBaseUrl(e.target.value)}
                placeholder="http://192.168.x.x:8765"
                className="font-mono"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" onClick={() => void handleBuildQr(true)}>
              <QrCode className="h-3.5 w-3.5" />
              <span>生成 5 分钟免密配对二维码</span>
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                void gabApi
                  .allowFirewall()
                  .then((r) => onNotify("info", r.message || "防火墙规则已放行"))
                  .catch((e) =>
                    onNotify("error", e instanceof Error ? e.message : "放行失败"),
                  )
              }
            >
              <ShieldCheck className="h-3.5 w-3.5" />
              <span>放行 Windows 防火墙</span>
            </Button>
          </div>

          {qrSvg && (
            <div className="flex flex-col items-center gap-2 rounded-md border border-border bg-white p-3 text-slate-900">
              <div dangerouslySetInnerHTML={{ __html: qrSvg }} />
              <div className="max-w-full break-all font-mono text-[10px] text-slate-600">
                {qrUrl}
              </div>
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
          <Button disabled={saving} onClick={() => void handleSave()}>
            {saving ? "保存中..." : "保存远程配置"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

