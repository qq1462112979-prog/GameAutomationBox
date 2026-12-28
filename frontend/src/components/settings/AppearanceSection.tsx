import { useCallback, useEffect, useState, type CSSProperties } from "react";
import { Check, ChevronDown, RotateCcw } from "lucide-react";
import {
  CJK_FONT_OPTIONS,
  DEFAULT_CJK_FONT_THEME,
  applyCjkFontTheme,
  getStoredCjkFontTheme,
  type CjkFontTheme,
} from "../../lib/cjkFont.js";
import {
  OpticalCollapse,
  useOpticalConfig,
  type OpticalAmbientMode,
  type OpticalConfig,
  type OpticalFontPreset,
  type OpticalPrismMode,
  type OpticalTheme,
} from "../../optical/react/index.js";
import { updateOpticalSync } from "../../store/index.js";
import {
  InlinePairGrid,
  InlineSettingRow,
  SectionGroup,
} from "../ui/FormPrimitives.js";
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

const FONT_TAB_ITEMS: readonly GabTabItem[] = [
  { id: "geist", label: "Geist" },
  { id: "inter", label: "Inter" },
];

const CJK_FONT_TAB_ITEMS: readonly GabTabItem[] = CJK_FONT_OPTIONS.map((opt) => ({
  id: opt.id,
  label: opt.label,
}));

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
  const { config, updateConfig } = useOpticalConfig();
  const [tuning, setTuning] = useState<OpticalTuningState>(() => readStoredTuning());
  const [cjkFont, setCjkFont] = useState<CjkFontTheme>(() => getStoredCjkFontTheme());
  const [tuningOpen, setTuningOpen] = useState(false);

  const isDefaultTuning =
    tuning.glassBlurPx === DEFAULT_TUNING.glassBlurPx &&
    tuning.prismIntensity === DEFAULT_TUNING.prismIntensity &&
    tuning.dofBlurPx === DEFAULT_TUNING.dofBlurPx;

  const isAllDefault =
    config.theme === DEFAULT_OPTICAL_CONFIG.theme &&
    config.prism === DEFAULT_OPTICAL_CONFIG.prism &&
    config.ambient === DEFAULT_OPTICAL_CONFIG.ambient &&
    config.font === DEFAULT_OPTICAL_CONFIG.font &&
    cjkFont === DEFAULT_CJK_FONT_THEME &&
    config.reduced === DEFAULT_OPTICAL_CONFIG.reduced &&
    isDefaultTuning;

  const handleCjkFontChange = useCallback((id: string) => {
    const applied = applyCjkFontTheme(id as CjkFontTheme, true);
    setCjkFont(applied);
  }, []);

  useEffect(() => {
    applyOpticalTuningToDom(tuning, config.theme);
    persistTuning(tuning, isDefaultTuning);
  }, [tuning, config.theme, isDefaultTuning]);

  useEffect(() => {
    updateOpticalSync({ theme: config.theme });
  }, [config.theme]);

  const handleResetDefaults = useCallback(() => {
    updateConfig(DEFAULT_OPTICAL_CONFIG);
    setTuning({ ...DEFAULT_TUNING });
    applyOpticalTuningToDom(DEFAULT_TUNING, DEFAULT_OPTICAL_CONFIG.theme);
    persistTuning(DEFAULT_TUNING, true);
    const resetCjk = applyCjkFontTheme(DEFAULT_CJK_FONT_THEME, true);
    setCjkFont(resetCjk);
  }, [updateConfig]);

  return (
    <div data-testid="appearance-section">
      <SectionGroup
        indexed
        title="外观与主题"
        actions={
          <GabButton
            size="sm"
            variant="ghost"
            disabled={isAllDefault}
            onClick={handleResetDefaults}
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            恢复默认
          </GabButton>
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
                  <span className="block truncate gab-type-row-title">
                    {opt.label}
                  </span>
                  <span className="mt-0.5 block truncate gab-type-desc">
                    {opt.sublabel}
                  </span>
                </span>
              </button>
            );
          })}
        </div>

        {/* Dimensions 2–4: Canvas-blended Optical & Typography Controls */}
        <div className="space-y-3.5 pt-1">
          <h4 className="gab-type-subhead">光学与排版偏好</h4>
          <InlinePairGrid density="relaxed">
            <InlineSettingRow
              label="棱镜色散"
              description="边缘折射色散效果"
              control={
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
              }
            />

            <InlineSettingRow
              label="常驻流光"
              description="运行态卡片柔和微光"
              control={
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
              }
            />

            <InlineSettingRow
              label="西文字体"
              description="英文与等宽数字字族"
              control={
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
              }
            />

            <InlineSettingRow
              label="排版风格"
              description={
                CJK_FONT_OPTIONS.find((o) => o.id === cjkFont)?.hint ?? ""
              }
              control={
                <GabTabs
                  items={CJK_FONT_TAB_ITEMS}
                  value={cjkFont}
                  onChange={handleCjkFontChange}
                  variant="segmented"
                  size="sm"
                  ariaLabel="排版风格"
                />
              }
            />

            <InlineSettingRow
              label="动效减弱"
              description="降低动画与滤镜开销"
              control={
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
              }
            />
          </InlinePairGrid>
        </div>

        {/* Fine-Grained Optical Surface Sliders (collapsed by default to keep settings scannable) */}
        <div className="pt-1">
          <div className="flex items-center justify-between gap-2">
            <h4 className="gab-type-subhead">光学表面微调</h4>
            <GabButton
              size="sm"
              variant="ghost"
              aria-expanded={tuningOpen}
              onClick={() => setTuningOpen((prev) => !prev)}
            >
              <span>{tuningOpen ? "收起" : "展开"}</span>
              <ChevronDown
                className={`h-3.5 w-3.5 transition-transform duration-200 ${
                  tuningOpen ? "rotate-180" : ""
                }`}
                aria-hidden="true"
              />
            </GabButton>
          </div>
          <OpticalCollapse open={tuningOpen}>
            <div className="pt-3">
              <InlinePairGrid density="relaxed">
                <InlineSettingRow
                  label="玻璃模糊度"
                  htmlFor="opt-slider-glass-blur"
                  disabled={config.reduced}
                  control={
                    <div className="flex items-center gap-3">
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
                        className="optical-slider w-32 sm:w-36 disabled:cursor-not-allowed disabled:opacity-45"
                      />
                      <span className="gab-type-code w-10 text-right text-ink-secondary">
                        {tuning.glassBlurPx}px
                      </span>
                    </div>
                  }
                />

                <InlineSettingRow
                  label="棱镜强度"
                  htmlFor="opt-slider-prism-intensity"
                  disabled={config.reduced}
                  control={
                    <div className="flex items-center gap-3">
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
                            prismIntensity: Number(
                              Number(event.target.value).toFixed(2)
                            ),
                          }))
                        }
                        className="optical-slider w-32 sm:w-36 disabled:cursor-not-allowed disabled:opacity-45"
                      />
                      <span className="gab-type-code w-10 text-right text-ink-secondary">
                        {Math.round(tuning.prismIntensity * 100)}%
                      </span>
                    </div>
                  }
                />

                <InlineSettingRow
                  label="弹层景深"
                  htmlFor="opt-slider-dof-blur"
                  disabled={config.reduced}
                  control={
                    <div className="flex items-center gap-3">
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
                        className="optical-slider w-32 sm:w-36 disabled:cursor-not-allowed disabled:opacity-45"
                      />
                      <span className="gab-type-code w-10 text-right text-ink-secondary">
                        {tuning.dofBlurPx}px
                      </span>
                    </div>
                  }
                />
              </InlinePairGrid>
            </div>
          </OpticalCollapse>
        </div>
      </SectionGroup>
    </div>
  );
}

export default AppearanceSection;
