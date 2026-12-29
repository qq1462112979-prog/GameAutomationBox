import { useId, useState } from "react";
import { FileText, Loader2 } from "lucide-react";
import { triggerDailyReport } from "../../../api/client.js";
import { useToast } from "../../overlay/index.js";
import {
  InlinePairGrid,
  InlineSettingRow,
  InlineSwitchField,
  SectionGroup,
  describeError,
} from "../../ui/FormPrimitives.js";
import { GabButton, GabStatusText, OpticalInput } from "../../ui/index.js";

export interface RemoteDailyReportSectionProps {
  isLocal: boolean;
  enabled: boolean;
  time: string;
  timeError?: string | null;
  onToggleEnabled: (next: boolean) => void;
  onTimeChange: (next: string) => void;
}

/**
 * Section 05: Daily run report scheduling + manual trigger, plus offline sync
 * hint for the standalone Android remote client.
 */
export function RemoteDailyReportSection({
  isLocal,
  enabled,
  time,
  timeError = null,
  onToggleEnabled,
  onTimeChange,
}: RemoteDailyReportSectionProps) {
  const toast = useToast();
  const timeInputId = useId();
  const [triggering, setTriggering] = useState(false);

  const handleTriggerDailyReport = async () => {
    if (!isLocal || triggering) return;
    setTriggering(true);
    try {
      const res = await triggerDailyReport({ force: true });
      const summary = res.item?.summary?.trim();
      toast.push({
        tone: "success",
        title: "今日日报已生成",
        description: summary || "已写入远程离线通知箱",
      });
    } catch (err) {
      toast.push({
        tone: "error",
        title: "生成今日日报失败",
        description: describeError(err, "无法触发日报生成"),
      });
    } finally {
      setTriggering(false);
    }
  };

  return (
    <SectionGroup
      index="05"
      title="离线日报与同步"
      description="每日定时汇总运行历史并写入离线通知箱，Android 客户端可离线查看日报与增量日历缓存"
      divider
      actions={
        <div className="flex flex-wrap items-center justify-end gap-2.5">
          <GabStatusText tone={enabled ? "success" : "neutral"}>
            {enabled ? "已启用自动日报" : "自动日报已关闭"}
          </GabStatusText>
          <GabButton
            variant="tonal"
            size="sm"
            onClick={() => void handleTriggerDailyReport()}
            disabled={!isLocal || triggering}
          >
            {triggering ? (
              <Loader2
                className="h-3.5 w-3.5 animate-spin"
                aria-hidden="true"
              />
            ) : (
              <FileText className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            立即生成今日日报
          </GabButton>
        </div>
      }
      bodyClassName="space-y-4"
    >
      <InlinePairGrid density="relaxed">
        <InlineSwitchField
          label="启用每日运行日报"
          description="到达设定时间后自动生成当日运行日报并写入离线通知箱"
          checked={enabled}
          disabled={!isLocal}
          onChange={onToggleEnabled}
        />
        <InlineSettingRow
          label="日报生成时间"
          description={
            timeError ? (
              <span className="text-status-warning" role="status">
                {timeError}
              </span>
            ) : (
              "每天按此时刻生成（24 小时制 HH:MM）"
            )
          }
          htmlFor={timeInputId}
          disabled={!isLocal}
          control={
            <OpticalInput
              id={timeInputId}
              type="time"
              surface="z2"
              value={time}
              disabled={!isLocal}
              onChange={(event) => onTimeChange(event.target.value)}
              wrapperClassName="w-36"
              className="optical-tabular font-mono text-xs"
            />
          }
        />
      </InlinePairGrid>
    </SectionGroup>
  );
}

export default RemoteDailyReportSection;
