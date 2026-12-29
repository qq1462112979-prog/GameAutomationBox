import { fileURLToPath, URL } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig(({ command, mode }) => {
  const isMobileApp = mode === "mobile-app";
  return {
    base: isMobileApp
      ? "./"
      : command === "build"
        ? "/static/dist/"
        : "/",
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: {
        "@": fileURLToPath(new URL("./src", import.meta.url)),
      },
    },
    build: {
      outDir: isMobileApp ? "dist-mobile" : "../gab/web/dist",
      emptyOutDir: true,
      sourcemap: false,
    },
    server: {
      host: "127.0.0.1",
      port: 5173,
      strictPort: true,
      proxy: {
        "/api": "http://127.0.0.1:8765",
        "/ws": { target: "ws://127.0.0.1:8765", ws: true },
        "/static": "http://127.0.0.1:8765",
        "/manifest.webmanifest": "http://127.0.0.1:8765",
      },
    },
  };
});
