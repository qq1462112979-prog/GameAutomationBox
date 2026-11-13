/** @type {import('tailwindcss').Config} */
module.exports = {
  darkMode: ["class"],
  content: [
    "./gab/web/**/*.{html,js}",
  ],
  theme: {
    extend: {
      colors: {
        border: "var(--border-subtle)",
        "border-strong": "var(--border-strong)",
        input: "var(--border-subtle)",
        ring: "var(--c-primary)",
        background: "var(--bg-base)",
        foreground: "var(--text-primary)",
        primary: {
          DEFAULT: "var(--c-primary)",
          hover: "var(--c-primary-hover)",
          soft: "var(--c-primary-soft)",
          foreground: "#ffffff",
        },
        secondary: {
          DEFAULT: "#1e293b",
          hover: "#334155",
          foreground: "#f8fafc",
        },
        destructive: {
          DEFAULT: "var(--c-danger)",
          hover: "var(--c-danger-hover)",
          soft: "var(--c-danger-soft)",
          foreground: "#ffffff",
        },
        success: {
          DEFAULT: "var(--c-active)",
          soft: "var(--c-active-soft)",
          foreground: "#ffffff",
        },
        warning: {
          DEFAULT: "#f59e0b",
          soft: "rgba(245, 158, 11, 0.14)",
          foreground: "#ffffff",
        },
        muted: {
          DEFAULT: "#0f172a",
          foreground: "var(--text-secondary)",
        },
        accent: {
          DEFAULT: "#1e293b",
          foreground: "#f8fafc",
        },
        popover: {
          DEFAULT: "var(--bg-surface)",
          foreground: "var(--text-primary)",
        },
        card: {
          DEFAULT: "var(--bg-card)",
          elevated: "var(--bg-card-elevated)",
          foreground: "var(--text-primary)",
        },
      },
      borderRadius: {
        lg: "var(--radius-lg, 8px)",
        md: "var(--radius-md, 6px)",
        sm: "var(--radius-sm, 4px)",
      },
      fontFamily: {
        sans: ["Noto Sans SC", "Source Han Sans SC", "HarmonyOS Sans SC", "MiSans", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "微软雅黑", "system-ui", "-apple-system", "sans-serif"],
        mono: ["Consolas", "Cascadia Code", "Courier New", "monospace"],
      },
    },
  },
  plugins: [],
}

