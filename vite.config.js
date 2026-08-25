import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      "/api": "http://127.0.0.1:8765",
      "/data.json": "http://127.0.0.1:8765",
      "/notes.json": "http://127.0.0.1:8765",
    },
    watch: {
      // SQLite DBs under snapshots/notes can be locked; watching them crashes Vite (EBUSY).
      ignored: [
        "**/snapshots/**",
        "**/workspaces/**",
        "**/.code-review-graph/**",
        "**/*.db",
        "**/*.db-*",
      ],
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
  },
});
