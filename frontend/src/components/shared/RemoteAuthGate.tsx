import { useState } from "react";
import { LockKeyhole } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";

interface RemoteAuthGateProps {
  onSubmitPin: (pin: string) => Promise<void>;
  onSubmitPairCode: (code: string) => Promise<void>;
}

export function RemoteAuthGate({ onSubmitPin, onSubmitPairCode }: RemoteAuthGateProps) {
  const [mode, setMode] = useState<"pin" | "pair">("pin");
  const [value, setValue] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!value.trim()) return;
    setSubmitting(true);
    setErrorMsg(null);
    try {
      if (mode === "pin") {
        await onSubmitPin(value.trim());
      } else {
        await onSubmitPairCode(value.trim());
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "认证失败，请检查输入");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-background p-4">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <div className="flex items-center gap-2">
            <div className="flex h-8 w-8 items-center justify-center rounded-md bg-primary/15 text-primary">
              <LockKeyhole className="h-4 w-4" />
            </div>
            <div>
              <CardTitle>GAB 远程访问认证</CardTitle>
              <CardDescription>非本机访问需输入访问口令或一次性配对码</CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3">
            <div className="grid grid-cols-2 gap-1.5 rounded-md border border-border bg-background p-1">
              <button
                type="button"
                onClick={() => {
                  setMode("pin");
                  setValue("");
                  setErrorMsg(null);
                }}
                className={`rounded-sm py-1 text-xs font-medium transition-colors ${
                  mode === "pin"
                    ? "bg-card text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                访问口令 (PIN)
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode("pair");
                  setValue("");
                  setErrorMsg(null);
                }}
                className={`rounded-sm py-1 text-xs font-medium transition-colors ${
                  mode === "pair"
                    ? "bg-card text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                6 位配对码
              </button>
            </div>

            <Input
              type={mode === "pin" ? "password" : "text"}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              placeholder={mode === "pin" ? "请输入远程访问口令" : "请输入一次性配对码"}
              autoFocus
            />

            {errorMsg && <p className="text-xs text-destructive">{errorMsg}</p>}

            <Button type="submit" className="w-full" disabled={submitting}>
              {submitting ? "验证中..." : "解锁控制台"}
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}

