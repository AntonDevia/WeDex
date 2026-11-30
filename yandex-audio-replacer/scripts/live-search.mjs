import { JSDOM } from "jsdom";
import { transformWithEsbuild } from "vite";
import { readFile } from "node:fs/promises";
globalThis.DOMParser = new JSDOM("").window.DOMParser;
const source = await transformWithEsbuild(
  await readFile("src/providers/external.ts", "utf8"),
  "external.ts",
  { format: "esm" },
);
const { parseHitmo, parseSoundCloud, parseYouTube } = await import(
  "data:text/javascript;base64," + Buffer.from(source.code).toString("base64")
);
const query = encodeURIComponent(process.argv[2] ?? "Merche Trujillo Le Deseo");
const sources = [
  [
    "Hitmo",
    `https://rus.hitmos.fm/search?q=${query}`,
    (s) => parseHitmo(s, "https://rus.hitmos.fm/"),
  ],
  [
    "SoundCloud",
    `https://soundcloud.com/search/sounds?q=${query}`,
    parseSoundCloud,
  ],
  [
    "YouTube Music",
    `https://www.youtube.com/results?search_query=${query}`,
    parseYouTube,
  ],
];
await Promise.all(
  sources.map(async ([name, url, parse]) => {
    try {
      const response = await fetch(url, {
        credentials: "omit",
        signal: AbortSignal.timeout(20000),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const candidates = parse(await response.text());
      const result = {
        source: name,
        candidates: candidates.length,
        downloadable: candidates.filter((x) => x.downloadable).length,
      };
      if (name === "Hitmo") {
        const downloadable = candidates.find((x) => x.download);
        if (downloadable) {
          const probe = await fetch(downloadable.download, {
            credentials: "omit",
            headers: { Range: "bytes=0-8191" },
            signal: AbortSignal.timeout(15000),
          });
          const reader = probe.body.getReader();
          const { value } = await reader.read();
          await reader.cancel();
          result.audioProbe = {
            status: probe.status,
            type: probe.headers.get("content-type"),
            received: value?.length ?? 0,
            hasAudioHeader:
              !!value &&
              (new TextDecoder().decode(value.slice(0, 3)) === "ID3" ||
                value.some(
                  (x, i) => x === 255 && ((value[i + 1] ?? 0) & 224) === 224,
                )),
          };
        }
      }
      console.log(JSON.stringify(result));
    } catch (error) {
      console.log(JSON.stringify({ source: name, error: error.message }));
      process.exitCode = 1;
    }
  }),
);
