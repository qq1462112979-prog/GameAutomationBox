import type { ReactNode } from "react";
import type {
  GamePlatform,
  ProcessControlPolicy,
  WindowControlConfig,
} from "../../api/types.js";
import { OpticalCollapse } from "../../optical/react/index.js";
import { SectionGroup } from "../ui/FormPrimitives.js";
import { ProcessPolicyPanel } from "./CustomPolicyEditor.js";
import { GameWindowPanel } from "./GameWindowPanel.js";

export interface PolicySectionBlockProps {
  /** Top-level indexed section heading (e.g. "默认启停策略" / "启停策略"). */
  title: string;
  indexed?: boolean;
  divider?: boolean;
  platform: GamePlatform;
  fallbackProcessNames?: readonly string[];
  disabled?: boolean;
  policy: ProcessControlPolicy;
  customConfig: Record<string, unknown> | null | undefined;
  onPolicyChange: (
    nextPolicy: ProcessControlPolicy,
    nextCustomConfig: Record<string, unknown>
  ) => void;
  policyAriaLabel?: string;
  /** Optional header right-side control (e.g. Process inherit/override segmented tabs). */
  headerActions?: ReactNode;
  /** When provided, replaces the policy editor with a compact inherited summary line. */
  inheritedSummary?: ReactNode;
}

export interface WindowSectionBlockProps {
  /** Top-level indexed section heading (e.g. "默认窗口控制" / "窗口控制"). */
  title: string;
  indexed?: boolean;
  divider?: boolean;
  platform: GamePlatform;
  fallbackProcessNames?: readonly string[];
  disabled?: boolean;
  windowControl: WindowControlConfig;
  onWindowControlChange: (next: WindowControlConfig) => void;
  /** Optional header right-side control (e.g. Process inherit/override segmented tabs). */
  headerActions?: ReactNode;
  /** When provided, replaces the window editor with a compact inherited summary line. */
  inheritedSummary?: ReactNode;
  windowActive?: boolean;
  gameName?: string;
  execPath?: string;
  emulatorDir?: string;
  emulatorIndex?: number;
}

/**
 * SSOT top-level section for Process Policy (`启停策略` / `默认启停策略`).
 * Consumed by both GameModal (direct game defaults) and ProcessDetailView (optional per-process override).
 */
export function PolicySectionBlock({
  title,
  indexed = true,
  divider = true,
  platform,
  fallbackProcessNames = [],
  disabled = false,
  policy,
  customConfig,
  onPolicyChange,
  policyAriaLabel = "启停策略",
  headerActions,
  inheritedSummary,
}: PolicySectionBlockProps) {
  return (
    <SectionGroup
      indexed={indexed}
      title={title}
      divider={divider}
      actions={headerActions}
      bodyClassName="min-w-0"
    >
      <OpticalCollapse
        open
        contentKey={inheritedSummary ? "inherit" : "override"}
        slide
        className="-mx-1"
        contentClassName="px-1 py-0.5"
      >
        {inheritedSummary ?? (
          <ProcessPolicyPanel
            policy={policy}
            customConfig={customConfig}
            fallbackProcessNames={fallbackProcessNames}
            platform={platform}
            surface="none"
            onChange={onPolicyChange}
            disabled={disabled}
            ariaLabel={policyAriaLabel}
          />
        )}
      </OpticalCollapse>
    </SectionGroup>
  );
}

/**
 * SSOT top-level section for Window Control (`窗口控制` / `默认窗口控制`).
 * Consumed by both GameModal (direct game defaults) and ProcessDetailView (optional per-process override).
 */
export function WindowSectionBlock({
  title,
  indexed = true,
  divider = true,
  platform,
  fallbackProcessNames = [],
  disabled = false,
  windowControl,
  onWindowControlChange,
  headerActions,
  inheritedSummary,
  windowActive = true,
  gameName = "",
  execPath = "",
  emulatorDir = "",
  emulatorIndex = 0,
}: WindowSectionBlockProps) {
  return (
    <SectionGroup
      indexed={indexed}
      title={title}
      divider={divider}
      actions={headerActions}
      bodyClassName="min-w-0"
    >
      <OpticalCollapse
        open
        contentKey={inheritedSummary ? "inherit" : "override"}
        slide
        className="-mx-1"
        contentClassName="px-1 py-0.5"
      >
        {inheritedSummary ?? (
          <GameWindowPanel
            value={windowControl}
            platform={platform}
            surface="none"
            gameName={gameName}
            execPath={execPath}
            emulatorDir={emulatorDir}
            emulatorIndex={emulatorIndex}
            processNames={fallbackProcessNames}
            disabled={disabled}
            active={windowActive}
            onChange={onWindowControlChange}
          />
        )}
      </OpticalCollapse>
    </SectionGroup>
  );
}
