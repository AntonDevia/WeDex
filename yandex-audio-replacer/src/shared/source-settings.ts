import type { SourceSettings } from "./types";
export function normalizeHitmoBase(value: string): string {
  const url = new URL(
    value.includes("://") ? value.trim() : "https://" + value.trim(),
  );
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    !url.hostname.includes(".") ||
    /^\d+[.\d]*$/.test(url.hostname)
  )
    throw new Error("Укажите HTTPS-адрес сайта Hitmo.");
  return url.origin + "/";
}
export function requestedOrigins(sources: SourceSettings): string[] {
  const result: string[] = [];
  if (sources.hitmo.enabled)
    result.push(
      new URL(normalizeHitmoBase(sources.hitmo.baseUrl)).origin + "/*",
      "https://*.hitmos.fm/*",
    );
  if (sources.soundcloud.enabled) result.push("https://soundcloud.com/*");
  if (sources.youtube.enabled) result.push("https://www.youtube.com/*");
  return [...new Set(result)];
}
