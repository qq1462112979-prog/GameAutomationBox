import { useCallback, useEffect, useState, type CSSProperties } from "react";
import { Check, RotateCcw } from "lucide-react";
import {
  useOpticalConfig,
  type OpticalAmbientMode,
  type OpticalConfig,
  type OpticalFontPreset,
  type OpticalPrismMode,
  type OpticalTheme,
} from "../../optical/react/index.js";
import { updateOpticalSync } from "../../store/index.js";
import { SectionGroup } from "../ui/FormPrimitives.js";
import { GabButton, GabTabs, type GabTabItem } from "../ui/index.js";

interface ThemePresetOption {
  value: OpticalTheme;
  label: string;
  sublabel: string;
  swatches: readonly [string, string, string];
}

interface OpticalTuningState {
  glassBlurPx: number;
  prismIntensity: number;
  dofBlurPx: number;
}

const TUNING_STORAGE_KEY = "gab_optical_tuning_v3";

const DEFAULT_OPTICAL_CONFIG: Required<OpticalConfig> = {
  theme: "oled",
  prism: "on",
  ambient: "on",
  font: "geist",
  reduced: false,
};

const DEFAULT_TUNING: OpticalTuningState = {
  glassBlurPx: 22,
  prismIntensity: 0.86,
  dofBlurPx: 4,
};

const THEME_PRESETS: readonly ThemePresetOption[] = [
  {
    value: "oled",
    label: "OLED 纯黑",
    sublabel: "纯黑高对比",
    swatches: ["#000000", "#121215", "#ffffff"],
  },
  {
    value: "white",
    label: "Optical White",
    sublabel: "日间柔和浅色",
    swatches: ["#f7f8fa", "#ffffff", "#090b10"],
  },
  {
    value: "deep-cyan",
    label: "Deep Cyan",
    sublabel: "深青曜石",
    swatches: ["#030609", "#131e28", "#22d3ee"],
  },
  {
    value: "eclipse-red",
    label: "Eclipse Red",
    sublabel: "蚀红低蓝光",
    swatches: ["#060405", "#1e1619", "#fb7185"],
  },
];

const PRISM_TAB_ITEMS: readonly GabTabItem[] = [
  { id: "on", label: "全光谱棱镜" },
  { id: "apo", label: "APO 消色差" },
];

const AMBIENT_TAB_ITEMS: readonly GabTabItem[] = [
  { id: "on", label: "常驻流光" },
  { id: "off", label: "静音省电" },
];

const PRESET_TAB_ITEMS: readonly GabTabItem[] = [
  { id: "balanced", label: "BALANCED" },
  { id: "quiet", label: "QUIET" },
  { id: "apo", label: "APO" },
];

const FONT_TAB_ITEMS: readonly GabTabItem[] = [
  { id: "geist", label: "Geist" },
  { id: "inter", label: "Inter" },
];

const MOTION_TAB_ITEMS: readonly GabTabItem[] = [
  { id: "standard", label: "标准" },
  { id: "reduced", label: "减弱" },
];

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function readStoredTuning(): OpticalTuningState {
  if (typeof window === "undefined") return { ...DEFAULT_TUNING };
  try {
    const raw = window.localStorage.getItem(TUNING_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_TUNING };
    const parsed = JSON.parse(raw) as Partial<OpticalTuningState>;
    return {
      glassBlurPx:
        typeof parsed.glassBlurPx === "number" && Number.isFinite(parsed.glassBlurPx)
          ? clamp(Math.round(parsed.glassBlurPx), 8, 32)
          : DEFAULT_TUNING.glassBlurPx,
      prismIntensity:
        typeof parsed.prismIntensity === "number" && Number.isFinite(parsed.prismIntensity)
          ? Number(clamp(parsed.prismIntensity, 0.2, 1.2).toFixed(2))
          : DEFAULT_TUNING.prismIntensity,
      dofBlurPx:
        typeof parsed.dofBlurPx === "number" && Number.isFinite(parsed.dofBlurPx)
          ? clamp(Math.round(parsed.dofBlurPx), 0, 10)
          : DEFAULT_TUNING.dofBlurPx,
    };
  } catch {
    return { ...DEFAULT_TUNING };
  }
}

function persistTuning(tuning: OpticalTuningState, isDefault: boolean): void {
  if (typeof window === "undefined") return;
  try {
    if (isDefault) {
      window.localStorage.removeItem(TUNING_STORAGE_KEY);
    } else {
      window.localStorage.setItem(TUNING_STORAGE_KEY, JSON.stringify(tuning));
    }
  } catch {
    // Ignore storage quota or sandbox restrictions.
  }
}

function applyOpticalTuningToDom(
  tuning: OpticalTuningState,
  theme: OpticalTheme
): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const isLight = theme === "white";

  if (tuning.glassBlurPx === DEFAULT_TUNING.glassBlurPx) {
    root.style.removeProperty("--opt-glass-filter");
    root.style.removeProperty("--opt-glass-filter-refract");
  } else {
    const sat = isLight ? "175%" : "185%";
    const bright = isLight ? "1" : "1.06";
    const refractBlur = Math.max(4, Math.round(tuning.glassBlurPx * 0.45));
    root.style.setProperty(
      "--opt-glass-filter",
      `blur(${tuning.glassBlurPx}px) saturate(${sat}) brightness(${bright})`
    );
    root.style.setProperty(
      "--opt-glass-filter-refract",
      `url(#optical-refract) blur(${refractBlur}px) saturate(${sat}) brightness(${bright})`
    );
  }

  if (tuning.prismIntensity === DEFAULT_TUNING.prismIntensity) {
    root.style.removeProperty("--opt-ca-intensity");
  } else {
    root.style.setProperty("--opt-ca-intensity", String(tuning.prismIntensity));
  }

  if (tuning.dofBlurPx === DEFAULT_TUNING.dofBlurPx) {
    root.style.removeProperty("--opt-dof-viewport-filter");
  } else {
    const dofSat = isLight ? "86%" : "100%";
    const dofBright = isLight ? "0.93" : "0.42";
    root.style.setProperty(
      "--opt-dof-viewport-filter",
      `blur(${tuning.dofBlurPx}px) saturate(${dofSat}) brightness(${dofBright})`
    );
  }
}

function sliderStyle(value: number, min: number, max: number): CSSProperties {
  const ratio = max > min ? clamp((value - min) / (max - min), 0, 1) : 0;
  return { "--opt-slider-ratio": String(ratio) } as CSSProperties;
}

/**
 * Exposes upstream `@optical-lens/template v3.0` real 4D controls (theme, prism,
 * ambient, font, reduced motion) and optical surface sliders without modifying
 * vendored `frontend/src/optical/`.
 */
export function AppearanceSection() {
  const { config, updateConfig, refractionMode } = useOpticalConfig();
  const [tuning, setTuning] = useState<OpticalTuningState>(() => readStoredTuning());

  const isDefaultTuning =
    tuning.glassBlurPx === DEFAULT_TUNING.glassBlurPx &&
    tuning.prismIntensity === DEFAULT_TUNING.prismIntensity &&
    tuning.dofBlurPx === DEFAULT_TUNING.dofBlurPx;

  const isAllDefault =
    config.theme === DEFAULT_OPTICAL_CONFIG.theme &&
    config.prism === DEFAULT_OPTICAL_CONFIG.prism &&
    config.ambient === DEFAULT_OPTICAL_CONFIG.ambient &&
    config.font === DEFAULT_OPTICAL_CONFIG.font &&
    config.reduced === DEFAULT_OPTICAL_CONFIG.reduced &&
    isDefaultTuning;

  useEffect(() => {
    applyOpticalTuningToDom(tuning, config.theme);
    persistTuning(tuning, isDefaultTuning);
  }, [tuning, config.theme, isDefaultTuning]);

  useEffect(() => {
    updateOpticalSync({ theme: config.theme });
  }, [config.theme]);

  const activePreset =
    config.prism === "apo"
      ? "apo"
      : config.ambient === "off"
        ? "quiet"
        : "balanced";

  const handlePresetChange = useCallback(
    (presetId: string) => {
      if (presetId === "apo") {
        updateConfig({ prism: "apo", ambient: "off" });
      } else if (presetId === "quiet") {
        updateConfig({ prism: "on", ambient: "off" });
      } else {
        updateConfig({ prism: "on", ambient: "on" });
      }
    },
    [updateConfig]
  );

  const handleResetDefaults = useCallback(() => {
    updateConfig(DEFAULT_OPTICAL_CONFIG);
    setTuning({ ...DEFAULT_TUNING });
    applyOpticalTuningToDom(DEFAULT_TUNING, DEFAULT_OPTICAL_CONFIG.theme);
    persistTuning(DEFAULT_TUNING, true);
  }, [updateConfig]);

  return (
    <div data-testid="appearance-section">
      <SectionGroup
        index="01"
        title="外观与 4D 光学主题"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <span className="gab-type-code text-ink-muted">
              {refractionMode}
            </span>
            <GabTabs
              items={PRESET_TAB_ITEMS}
              value={activePreset}
              onChange={handlePresetChange}
              variant="segmented"
              size="sm"
              ariaLabel="光学预设模式"
            />
            <GabButton
              size="sm"
              variant="ghost"
              disabled={isAllDefault}
              onClick={handleResetDefaults}
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              恢复默认
            </GabButton>
          </div>
        }
        bodyClassName="space-y-3"
      >
        {/* Dimension 1: 4 Upstream Theme Presets — single-channel prism focus, zero luminance jump */}
        <div
          role="radiogroup"
          aria-label="表面阶梯主题"
          className="grid grid-cols-2 gap-2.5 lg:grid-cols-4"
        >
          {THEME_PRESETS.map((opt) => {
            const active = config.theme === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                role="radio"
                aria-checked={active}
                aria-label={opt.label}
                onClick={() => updateConfig({ theme: opt.value })}
                className={`optical-prism prism-hover relative flex cursor-pointer flex-col gap-2.5 rounded-opt-lg bg-surface-1 p-3.5 text-left focus-visible:outline-[1.5px] focus-visible:outline-offset-2 focus-visible:outline-[var(--opt-focus-outline)] ${
                  active ? "prism-active" : ""
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5" aria-hidden="true">
                    {opt.swatches.map((hex) => (
                      <span
                        key={hex}
                        className="h-3.5 w-3.5 rounded-full shadow-[inset_0_0_0_1px_var(--opt-divider)]"
                        style={{ backgroundColor: hex }}
                      />
                    ))}
                  </span>
                  {active ? (
                    <span
                      className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-accent-fg text-canvas"
                      aria-hidden="true"
                    >
                      <Check className="h-2.5 w-2.5" />
                    </span>
                  ) : null}
                </div>
                <span className="min-w-0">
                  <span className="block truncate text-xs font-semibold text-ink-primary">
                    {opt.label}
                  </span>
                  <span className="mt-0.5 block truncate text-[11px] text-ink-muted">
                    {opt.sublabel}
                  </span>
                </span>
              </button>
            );
          })}
        </div>

        {/* Dimensions 2–4: Upstream 4D Orthogonal Controls */}
        <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
          <div className="gab-panel p-3.5">
            <p className="gab-type-card text-ink-primary">棱镜色散模式</p>
            <div className="mt-2.5">
              <GabTabs
                items={PRISM_TAB_ITEMS}
                value={config.prism}
                onChange={(id) =>
                  updateConfig({ prism: id as OpticalPrismMode })
                }
                variant="segmented"
                size="sm"
                ariaLabel="棱镜色散模式"
              />
            </div>
          </div>

          <div className="gab-panel p-3.5">
            <p className="gab-type-card text-ink-primary">常驻流光</p>
            <div className="mt-2.5">
              <GabTabs
                items={AMBIENT_TAB_ITEMS}
                value={config.ambient}
                onChange={(id) =>
                  updateConfig({ ambient: id as OpticalAmbientMode })
                }
                variant="segmented"
                size="sm"
                ariaLabel="环境光晕渲染"
              />
            </div>
          </div>

          <div className="gab-panel p-3.5">
            <p className="gab-type-card text-ink-primary">字体体系</p>
            <div className="mt-2.5">
              <GabTabs
                items={FONT_TAB_ITEMS}
                value={config.font}
                onChange={(id) =>
                  updateConfig({ font: id as OpticalFontPreset })
                }
                variant="segmented"
                size="sm"
                ariaLabel="字体体系"
              />
            </div>
          </div>

          <div className="gab-panel p-3.5">
            <p className="gab-type-card text-ink-primary">动效与减弱视觉</p>
            <div className="mt-2.5">
              <GabTabs
                items={MOTION_TAB_ITEMS}
                value={config.reduced ? "reduced" : "standard"}
                onChange={(id) =>
                  updateConfig({ reduced: id === "reduced" })
                }
                variant="segmented"
                size="sm"
                ariaLabel="动效与减弱视觉"
              />
            </div>
          </div>
        </div>

        {/* Fine-Grained Optical Surface Sliders */}
        <div className="gab-panel grid grid-cols-1 gap-3 p-3.5 md:grid-cols-3">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2 text-xs">
              <label
                htmlFor="opt-slider-glass-blur"
                className="font-medium text-ink-primary"
              >
                玻璃模糊度
              </label>
              <span className="optical-tabular font-mono text-[11px] text-ink-muted">
                {tuning.glassBlurPx}px
              </span>
            </div>
            <input
              id="opt-slider-glass-blur"
              type="range"
              min={8}
              max={32}
              step={1}
              disabled={config.reduced}
              value={tuning.glassBlurPx}
              style={sliderStyle(tuning.glassBlurPx, 8, 32)}
              onChange={(event) =>
                setTuning((prev) => ({
                  ...prev,
                  glassBlurPx: Number(event.target.value),
                }))
              }
              className="optical-slider w-full disabled:cursor-not-allowed disabled:opacity-45"
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2 text-xs">
              <label
                htmlFor="opt-slider-prism-intensity"
                className="font-medium text-ink-primary"
              >
                棱镜折射强度
              </label>
              <span className="optical-tabular font-mono text-[11px] text-ink-muted">
                {Math.round(tuning.prismIntensity * 100)}%
              </span>
            </div>
            <input
              id="opt-slider-prism-intensity"
              type="range"
              min={0.2}
              max={1.2}
              step={0.05}
              disabled={config.reduced}
              value={tuning.prismIntensity}
              style={sliderStyle(tuning.prismIntensity, 0.2, 1.2)}
              onChange={(event) =>
                setTuning((prev) => ({
                  ...prev,
                  prismIntensity: Number(Number(event.target.value).toFixed(2)),
                }))
              }
              className="optical-slider w-full disabled:cursor-not-allowed disabled:opacity-45"
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2 text-xs">
              <label
                htmlFor="opt-slider-dof-blur"
                className="font-medium text-ink-primary"
              >
                弹层景深模糊
              </label>
              <span className="optical-tabular font-mono text-[11px] text-ink-muted">
                {tuning.dofBlurPx}px
              </span>
            </div>
            <input
              id="opt-slider-dof-blur"
              type="range"
              min={0}
              max={10}
              step={1}
              disabled={config.reduced}
              value={tuning.dofBlurPx}
              style={sliderStyle(tuning.dofBlurPx, 0, 10)}
              onChange={(event) =>
                setTuning((prev) => ({
                  ...prev,
                  dofBlurPx: Number(event.target.value),
                }))
              }
              className="optical-slider w-full disabled:cursor-not-allowed disabled:opacity-45"
            />
          </div>
        </div>
      </SectionGroup>
    </div>
  );
}

export default AppearanceSection;
