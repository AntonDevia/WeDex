import { spawnSync } from "node:child_process";
import { mkdir } from "node:fs/promises";
await mkdir("tests/fixtures", { recursive: true });
for (const [file, freq, seconds] of [
  ["original.wav", 220, 90],
  ["replacement.mp3", 660, 18],
]) {
  const result = spawnSync(
    "ffmpeg",
    [
      "-y",
      "-hide_banner",
      "-loglevel",
      "error",
      "-f",
      "lavfi",
      "-i",
      `sine=frequency=${freq}:duration=${seconds}`,
      "-ar",
      "22050",
      "-ac",
      "1",
      ...(file.endsWith(".mp3") ? ["-codec:a", "libmp3lame", "-q:a", "6"] : []),
      "tests/fixtures/" + file,
    ],
    { encoding: "utf8", windowsHide: true },
  );
  if (result.status !== 0)
    throw new Error(result.stderr || result.error?.message || "ffmpeg failed");
}
