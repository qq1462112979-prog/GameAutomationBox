/**
 * ============================================================================
 * VERCEL × OPTICAL LENS — Tailwind CSS v3 Drop-in Preset
 *
 * Usage in `tailwind.config.ts`:
 *   import { opticalTailwindV3Preset } from '@optical-lens/template/tailwind-v3-preset';
 *   export default {
 *     presets: [opticalTailwindV3Preset],
 *     content: ['./src/**\/*.{ts,tsx,vue,html}'],
 *   };
 * ============================================================================
 */

export const opticalTailwindV3Preset = {
  darkMode: [
    'variant',
    [
      '&:where([data-theme="oled"], [data-theme="oled"] *)',
      '&:where([data-theme="deep-cyan"], [data-theme="deep-cyan"] *)',
      '&:where([data-theme="eclipse-red"], [data-theme="eclipse-red"] *)',
      '&:where(:root:not([data-theme]), :root:not([data-theme]) *)',
    ],
  ],
  theme: {
    extend: {
      fontFamily: {
        sans: ['var(--opt-font-sans)'],
        mono: ['var(--opt-font-mono)'],
      },
      colors: {
        canvas: 'var(--opt-canvas)',
        'surface-1': 'var(--opt-surface-1)',
        'surface-2': 'var(--opt-surface-2)',
        'surface-3': 'var(--opt-surface-3)',
        'surface-hover': 'var(--opt-surface-hover)',
        ink: {
          primary: 'var(--opt-text-primary)',
          secondary: 'var(--opt-text-secondary)',
          muted: 'var(--opt-text-muted)',
          subtle: 'var(--opt-text-subtle)',
        },
        divider: 'var(--opt-divider)',
        accent: {
          bg: 'var(--opt-accent-bg)',
          fg: 'var(--opt-accent-fg)',
        },
        status: {
          info: 'var(--opt-status-info)',
          success: 'var(--opt-status-success)',
          warning: 'var(--opt-status-warning)',
          danger: 'var(--opt-status-danger)',
        },
      },
      borderRadius: {
        'opt-sm': 'var(--opt-radius-sm)',
        'opt-md': 'var(--opt-radius-md)',
        'opt-lg': 'var(--opt-radius-lg)',
        'opt-xl': 'var(--opt-radius-xl)',
      },
      zIndex: {
        'opt-curtain': 'var(--opt-z-curtain)',
        'opt-pb': 'var(--opt-z-progressive-blur)',
        'opt-nav': 'var(--opt-z-nav)',
        'opt-toast': 'var(--opt-z-toast)',
        'opt-drawer': 'var(--opt-z-drawer)',
        'opt-palette': 'var(--opt-z-palette)',
      },
      transitionTimingFunction: {
        optical: 'var(--opt-ease)',
      },
    },
  },
} as const;

export default opticalTailwindV3Preset;

