// Adapted from WeDex src/providers/external.rs, MIT, Copyright (c) 2026 WeDex contributors.
import type { Track } from "../shared/types";
import type { Candidate, TrackProvider } from "./provider-interface";
type JsonObject = Record<string, unknown>;
const object = (x: unknown): x is JsonObject =>
  !!x && typeof x === "object" && !Array.isArray(x);
const text = (x: unknown) => (typeof x === "string" ? x : "");
const markers = (s: string) =>
  s.match(/explicit|original|uncensored|без цензуры/gi) ?? [];
export const parseTime = (s: string) =>
  /^\d+(?:[:.]\d{1,2}){1,2}$/.test(s.trim())
    ? s
        .trim()
        .split(/[:.]/)
        .reduce((sum, x) => sum * 60 + Number(x), 0)
    : 0;
export const sourceOrigins = {
  hitmo: ["https://*.hitmos.fm/*", "https://ru.hitmo-top.cc/*"],
  soundcloud: ["https://soundcloud.com/*"],
  youtube: ["https://www.youtube.com/*"],
};
function safeUrl(
  value: string,
  base: string,
  kind: "hitmo" | "soundcloud" | "youtube",
) {
  if (!value.trim()) return null;
  try {
    const url = new URL(value, base);
    const allowed =
      kind === "hitmo"
        ? url.hostname === new URL(base).hostname ||
          url.hostname === "hitmos.fm" ||
          url.hostname.endsWith(".hitmos.fm") ||
          url.hostname === "ru.hitmo-top.cc"
        : kind === "soundcloud"
          ? url.hostname === "soundcloud.com"
          : ["www.youtube.com", "music.youtube.com"].includes(url.hostname);
    return url.protocol === "https:" &&
      allowed &&
      !url.username &&
      !url.password
      ? url.href
      : null;
  } catch {
    return null;
  }
}
export async function readResponse(
  response: Response,
  limit = 4 * 1024 * 1024,
): Promise<Uint8Array> {
  if (!response.ok) throw new Error(`Сервис ответил HTTP ${response.status}`);
  if (Number(response.headers.get("content-length")) > limit)
    throw new Error("Слишком большой ответ сервиса");
  if (!response.body) throw new Error("Пустой ответ сервиса");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) throw new Error("Ответ превышает допустимый размер");
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}
async function html(url: string) {
  const response = await fetch(url, {
    credentials: "omit",
    signal: AbortSignal.timeout(20000),
  });
  return new TextDecoder().decode(await readResponse(response));
}
// Balanced JSON parser: no eval, Function, downloaded scripts or remote code.
export function jsonAt(source: string, start: number): unknown {
  let depth = 0,
    quoted = false,
    escaped = false;
  for (let i = start; i < source.length; i++) {
    const c = source[i];
    if (quoted) {
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') quoted = false;
      continue;
    }
    if (c === '"') {
      quoted = true;
      continue;
    }
    if (c === "[" || c === "{") depth++;
    if (c === "]" || c === "}") {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(source.slice(start, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}
interface HitmoCandidate extends Candidate {
  preview?: string;
  download?: string;
}
export function parseHitmo(body: string, base: string): HitmoCandidate[] {
  const doc = new DOMParser().parseFromString(body, "text/html");
  const results: HitmoCandidate[] = [];
  const add = (
    id: string,
    title: string,
    artist: string,
    duration: number,
    pageUrl: string,
    preview?: string,
    download?: string,
  ) => {
    if (
      !title ||
      !pageUrl ||
      results.some((x) => x.id === id) ||
      results.length >= 50
    )
      return;
    results.push({
      id,
      source: "Hitmo",
      title,
      artist,
      duration,
      format: "MP3",
      pageUrl,
      preview,
      download,
      downloadable: !!download,
      markers: markers(title),
      downloadNote: download
        ? "На странице есть ссылка скачивания"
        : "Ссылка скачивания не найдена",
    });
  };
  for (const row of doc.querySelectorAll(".tracks__item")) {
    const title = row.querySelector(".track__title")?.textContent?.trim() ?? "";
    const artist = row.querySelector(".track__desc")?.textContent?.trim() ?? "";
    const page = safeUrl(
      row
        .querySelector("a.track__info-l[href],a.track__download-btn[href]")
        ?.getAttribute("href") ?? "",
      base,
      "hitmo",
    );
    const download = safeUrl(
      row.querySelector("a.track__download-btn[href]")?.getAttribute("href") ??
        "",
      base,
      "hitmo",
    );
    if (page)
      add(
        row.getAttribute("data-musid") ?? page,
        title,
        artist,
        parseTime(row.querySelector(".track__fulltime")?.textContent ?? ""),
        page,
        download ?? undefined,
        download ?? undefined,
      );
  }
  let flight = "";
  const needle = "self.__next_f.push(";
  for (const script of doc.querySelectorAll("script")) {
    const source = script.textContent ?? "";
    let i = 0;
    while ((i = source.indexOf(needle, i)) !== -1) {
      const data = jsonAt(source, i + needle.length);
      if (Array.isArray(data) && typeof data[1] === "string") flight += data[1];
      i += needle.length;
    }
  }
  let count = 0;
  const walk = (value: unknown, depth = 0) => {
    if (depth > 80 || ++count > 50000) return;
    if (object(value)) {
      const title = text(value.title),
        artist = text(value.artist),
        id = String(value.id ?? "");
      if (title && artist && id && typeof value.play === "string") {
        const preview = safeUrl(value.play, base, "hitmo") ?? undefined;
        const download =
          typeof value.download === "string"
            ? (safeUrl(value.download, base, "hitmo") ?? undefined)
            : undefined;
        const page = safeUrl("/song/" + encodeURIComponent(id), base, "hitmo");
        if (page)
          add(
            id,
            title,
            artist,
            typeof value.duration === "number" ? value.duration : 0,
            page,
            preview,
            download,
          );
      }
      for (const child of Object.values(value)) walk(child, depth + 1);
    } else if (Array.isArray(value))
      for (const child of value) walk(child, depth + 1);
  };
  for (const line of flight.split("\n")) {
    try {
      walk(JSON.parse(line.slice(line.indexOf(":") + 1)));
    } catch {
      /* Non-JSON Flight records are ignored. */
    }
  }
  if (!results.length && /captcha|Access denied/i.test(body))
    throw new Error("Hitmo требует проверку в браузере. Откройте сайт.");
  return results;
}
export class HitmoProvider implements TrackProvider {
  readonly id = "hitmo";
  private candidates: HitmoCandidate[] = [];
  constructor(private base = "https://rus.hitmos.fm/") {}
  async searchTrack(artist: string, title: string, _metadata: Partial<Track>) {
    const url = new URL("search", this.base);
    url.searchParams.set("q", `${artist} ${title}`.trim());
    this.candidates = parseHitmo(await html(url.href), this.base);
    return this.getCandidates();
  }
  getCandidates() {
    return this.candidates.map(
      ({ preview: _p, download: _d, ...candidate }) => candidate,
    );
  }
  async getPreview(id: string) {
    const candidate = this.find(id);
    if (!candidate.preview)
      throw new Error("Предпрослушивание не предоставлено");
    return candidate.preview;
  }
  async getDownloadableAudio(id: string) {
    const candidate = this.find(id);
    if (!candidate.download)
      throw new Error("Источник не предоставил ссылку скачивания");
    const response = await fetch(candidate.download, {
      credentials: "omit",
      signal: AbortSignal.timeout(90000),
    });
    if (!safeUrl(response.url, this.base, "hitmo"))
      throw new Error("Скачивание перенаправлено на неподдерживаемый домен");
    const bytes = await readResponse(response, 200 * 1024 * 1024);
    return new File(
      [bytes.buffer as ArrayBuffer],
      `${candidate.artist} - ${candidate.title}`
        .replace(/[<>:"/\\|?*]/g, "_")
        .slice(0, 180) + ".mp3",
      { type: "audio/mpeg" },
    );
  }
  dispose() {
    this.candidates = [];
  }
  private find(id: string) {
    const candidate = this.candidates.find((x) => x.id === id);
    if (!candidate) throw new Error("Результат поиска устарел");
    return candidate;
  }
}
export function parseSoundCloud(body: string): Candidate[] {
  const doc = new DOMParser().parseFromString(body, "text/html");
  const results: Candidate[] = [];
  // Public server-rendered search HTML, observed 10 Nov 2026. No client_id scraping or cookies.
  for (const a of doc.querySelectorAll("h2 a[href]")) {
    const url = safeUrl(
      a.getAttribute("href") ?? "",
      "https://soundcloud.com",
      "soundcloud",
    );
    const title = a.textContent?.trim() ?? "";
    if (
      !url ||
      !title ||
      new URL(url).pathname.split("/").filter(Boolean).length !== 2 ||
      results.some((x) => x.id === url)
    )
      continue;
    results.push({
      id: url,
      source: "SoundCloud",
      title,
      artist: new URL(url).pathname.split("/")[1] ?? "",
      duration: 0,
      format: "На сайте",
      downloadable: false,
      pageUrl: url,
      markers: markers(title),
      downloadNote:
        "Загрузку разрешает автор на странице трека. Скачайте там и импортируйте MP3.",
    });
    if (results.length >= 25) break;
  }
  return results;
}
export class SoundCloudProvider implements TrackProvider {
  readonly id = "soundcloud";
  private candidates: Candidate[] = [];
  async searchTrack(artist: string, title: string, _metadata: Partial<Track>) {
    this.candidates = parseSoundCloud(
      await html(
        "https://soundcloud.com/search/sounds?q=" +
          encodeURIComponent(`${artist} ${title}`),
      ),
    );
    return this.getCandidates();
  }
  getCandidates() {
    return [...this.candidates];
  }
  async getPreview(id: string) {
    const x = this.candidates.find((x) => x.id === id);
    if (!x?.pageUrl) throw new Error("Результат устарел");
    return x.pageUrl;
  }
  async getDownloadableAudio(_id: string): Promise<File> {
    throw new Error(
      "Скачайте разрешённый автором файл на странице SoundCloud и импортируйте MP3.",
    );
  }
  dispose() {
    this.candidates = [];
  }
}
export function parseYouTube(body: string): Candidate[] {
  const results: Candidate[] = [];
  const match =
    /(?:var\s+ytInitialData\s*=|window\["ytInitialData"\]\s*=)\s*/.exec(body);
  if (!match) return results;
  const data = jsonAt(body, match.index + match[0].length);
  let count = 0;
  const walk = (value: unknown, depth = 0) => {
    if (depth > 80 || ++count > 100000) return;
    if (object(value)) {
      if (object(value.videoRenderer)) {
        const row = value.videoRenderer;
        const id = text(row.videoId);
        const runs = (value: unknown) =>
          object(value) && Array.isArray(value.runs)
            ? value.runs
                .filter(object)
                .map((x) => text(x.text))
                .join("")
            : object(value)
              ? text(value.simpleText)
              : "";
        const title = runs(row.title),
          artist = runs(row.ownerText);
        if (
          /^[\w-]{11}$/.test(id) &&
          title &&
          !results.some((x) => x.id === id) &&
          results.length < 25
        )
          results.push({
            id,
            source: "YouTube Music",
            title,
            artist,
            duration: parseTime(runs(row.lengthText)),
            format: "На сайте",
            downloadable: false,
            pageUrl: "https://music.youtube.com/watch?v=" + id,
            markers: markers(title),
            downloadNote:
              "Прослушивание в сервисе. yt-dlp требует отдельной программы.",
          });
      }
      for (const child of Object.values(value)) walk(child, depth + 1);
    } else if (Array.isArray(value))
      for (const child of value) walk(child, depth + 1);
  };
  walk(data);
  return results;
}
export class YouTubeSearchProvider implements TrackProvider {
  readonly id = "youtube";
  private candidates: Candidate[] = [];
  async searchTrack(artist: string, title: string, _metadata: Partial<Track>) {
    this.candidates = parseYouTube(
      await html(
        "https://www.youtube.com/results?search_query=" +
          encodeURIComponent(`${artist} ${title}`),
      ),
    );
    return this.getCandidates();
  }
  getCandidates() {
    return [...this.candidates];
  }
  async getPreview(id: string) {
    const x = this.candidates.find((x) => x.id === id);
    if (!x?.pageUrl) throw new Error("Результат устарел");
    return x.pageUrl;
  }
  async getDownloadableAudio(_id: string): Promise<File> {
    throw new Error(
      "Сохранение YouTube-аудио не поддерживается в самостоятельном расширении.",
    );
  }
  dispose() {
    this.candidates = [];
  }
}
export function candidateScore(candidate: Candidate, track: Track) {
  const tokens = (s: string) =>
    new Set(
      s
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, " ")
        .trim()
        .split(/\s+/),
    );
  const similarity = (a: string, b: string) => {
    const aa = tokens(a),
      bb = tokens(b);
    return (
      [...aa].filter((x) => bb.has(x)).length / Math.max(aa.size, bb.size, 1)
    );
  };
  return Math.round(
    50 * similarity(candidate.title, track.title) +
      30 * similarity(candidate.artist, track.artist) +
      (candidate.duration && track.duration
        ? 15 *
          Math.max(0, 1 - Math.abs(candidate.duration - track.duration) / 15)
        : 0) +
      (candidate.markers.length ? 5 : 0),
  );
}
