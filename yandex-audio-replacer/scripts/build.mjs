import { build } from "vite";
import { copyFile, mkdir } from "node:fs/promises";
await build();
// Manifest content scripts cannot import ESM chunks. Bundle separately as a single IIFE.
await build({
  configFile: false,
  build: {
    outDir: "dist",
    emptyOutDir: false,
    lib: {
      entry: "src/content/index.ts",
      name: "LocalVersions",
      formats: ["iife"],
      fileName: () => "content.js",
    },
  },
});
await copyFile("manifest.json", "dist/manifest.json");
await copyFile("LICENSE", "dist/LICENSE");
await copyFile("THIRD_PARTY.md", "dist/THIRD_PARTY.md");
await mkdir("dist/icons", { recursive: true });
for (const size of [16, 48, 128])
  await copyFile(`public/icons/${size}.png`, `dist/icons/${size}.png`);
