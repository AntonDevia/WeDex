import { defineConfig } from "vite";
import { resolve } from "node:path";
export default defineConfig({
  base: "./",
  build: {
    outDir: "dist",
    emptyOutDir: true,
    rollupOptions: {
      input: {
        search: resolve("src/ui/search/index.html"),
        popup: resolve("src/ui/popup/index.html"),
        offscreen: resolve("src/audio/offscreen.html"),
        "service-worker": resolve("src/background/service-worker.ts"),
      },
      output: {
        entryFileNames: "[name].js",
        chunkFileNames: "chunks/[name]-[hash].js",
      },
    },
  },
});
