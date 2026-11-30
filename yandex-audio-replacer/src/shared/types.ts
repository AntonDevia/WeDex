export interface Track {
  yandexTrackId: string;
  artist: string;
  title: string;
  album?: string;
  duration: number;
}
export interface PlayerSnapshot {
  document: string;
  sequence: number;
  track: Track | null;
  playing: boolean;
  position: number;
  volume: number;
  observedAt: number;
  source: "mini" | "wave-queue" | "wave-link" | "unavailable";
  warning?: string;
}
export type SyncState =
  | "IDLE"
  | "PREPARING"
  | "REPLACING"
  | "PAUSED"
  | "RESTORING"
  | "ERROR";
export interface TrackReplacement extends Track {
  id: string;
  replacementFileId: string;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
}
export interface AudioFile {
  id: string;
  name: string;
  size: number;
  duration: number;
  mime: "audio/mpeg";
  sha256: string;
  createdAt: number;
}
export interface Settings {
  enabled: boolean;
  logging: boolean;
  sources?: SourceSettings;
}
export interface SourceSettings {
  hitmo: { enabled: boolean; baseUrl: string };
  soundcloud: { enabled: boolean };
  youtube: { enabled: boolean };
}
export interface SearchContext {
  id: string;
  tabId: number;
  track: Track;
  createdAt: number;
}
export interface Diagnostic {
  tabId: number;
  snapshot: PlayerSnapshot;
  state: SyncState;
  error?: string;
}
export type Response<T = unknown> =
  | { ok: true; value: T }
  | { ok: false; error: string };
export type WorkerRequest =
  | { target: "worker"; type: "SNAPSHOT"; snapshot: PlayerSnapshot }
  | { target: "worker"; type: "CREATE_SEARCH"; track: Track }
  | { target: "worker"; type: "SEARCH_CONTEXT"; id: string }
  | { target: "worker"; type: "PREVIEW_PAUSE"; id: string }
  | { target: "worker"; type: "PREVIEW_END"; id: string }
  | { target: "worker"; type: "DIAGNOSTICS" }
  | { target: "worker"; type: "CHANGED" }
  | { target: "worker"; type: "STOP_ALL" }
  | { target: "worker"; type: "MAIN_PROBE"; tabId: number }
  | {
      target: "worker";
      type: "AUDIO_EVENT";
      tabId: number;
      token: string;
      event: "ended" | "error";
      error?: string;
    }
  | { target: "worker"; type: "WATCHDOG"; liveTabs: number[] };
export type AudioCommand =
  | { type: "PREPARE"; fileId: string }
  | {
      type: "SYNC";
      position: number;
      playing: boolean;
      volume: number;
      forceSeek: boolean;
    }
  | { type: "STOP" };
export interface AudioRequest {
  target: "offscreen";
  tabId: number;
  token: string;
  serial: number;
  command: AudioCommand;
}
export const defaults: Settings = { enabled: true, logging: false };
export const sourceDefaults: SourceSettings = {
  hitmo: { enabled: true, baseUrl: "https://rus.hitmos.fm/" },
  soundcloud: { enabled: true },
  youtube: { enabled: true },
};
export function sourcesFor(settings: Settings): SourceSettings {
  return {
    hitmo: { ...sourceDefaults.hitmo, ...settings.sources?.hitmo },
    soundcloud: {
      ...sourceDefaults.soundcloud,
      ...settings.sources?.soundcloud,
    },
    youtube: { ...sourceDefaults.youtube, ...settings.sources?.youtube },
  };
}
export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
export function trackIdFromUrl(url: string): string | null {
  return url.match(/\/track\/(\d+)(?:[/?#]|$)/)?.[1] ?? null;
}
export function isTrack(value: unknown): value is Track {
  if (!value || typeof value !== "object") return false;
  const x = value as Partial<Track>;
  return (
    typeof x.yandexTrackId === "string" &&
    /^\d{1,20}$/.test(x.yandexTrackId) &&
    typeof x.title === "string" &&
    x.title.length > 0 &&
    x.title.length <= 1000 &&
    typeof x.artist === "string" &&
    x.artist.length <= 1000 &&
    (x.album === undefined ||
      (typeof x.album === "string" && x.album.length <= 1000)) &&
    typeof x.duration === "number" &&
    Number.isFinite(x.duration) &&
    x.duration >= 0 &&
    x.duration < 86400
  );
}
export function isSnapshot(value: unknown): value is PlayerSnapshot {
  if (!value || typeof value !== "object") return false;
  const x = value as Partial<PlayerSnapshot>;
  return (
    (x.track === null || isTrack(x.track)) &&
    typeof x.document === "string" &&
    x.document.length < 100 &&
    Number.isSafeInteger(x.sequence) &&
    (x.sequence ?? -1) >= 0 &&
    typeof x.playing === "boolean" &&
    typeof x.position === "number" &&
    Number.isFinite(x.position) &&
    x.position >= 0 &&
    x.position < 86400 &&
    typeof x.volume === "number" &&
    x.volume >= 0 &&
    x.volume <= 1 &&
    typeof x.observedAt === "number" &&
    Number.isFinite(x.observedAt) &&
    ["mini", "wave-queue", "wave-link", "unavailable"].includes(x.source ?? "")
  );
}
