import type {
  AudioCommand,
  PlayerSnapshot,
  Settings,
  SyncState,
  TrackReplacement,
} from "../shared/types";
import { errorText } from "../shared/types";
export interface SyncPorts {
  settings(): Promise<Settings>;
  mapping(trackId: string): Promise<TrackReplacement | undefined>;
  audio(token: string, command: AudioCommand): Promise<void>;
  acquireMute(): Promise<boolean>;
  releaseMute(): Promise<void>;
  ownsMute(): Promise<boolean>;
}
const identity = (s: PlayerSnapshot | null) =>
  s ? `${s.document}:${s.track?.yandexTrackId ?? "?"}` : "";
export class SyncController {
  state: SyncState = "IDLE";
  error?: string;
  snapshot: PlayerSnapshot | null = null;
  lastReceived = 0;
  private generation = 0;
  private revision = 0;
  private applied = 0;
  private running: Promise<void> | null = null;
  private active: { token: string; key: string; file: string } | null = null;
  private suppressed = "";
  private suppressedOnEnd = false;
  private lastPosition = 0;
  private lastObserved = 0;
  constructor(private ports: SyncPorts) {}
  accept(snapshot: PlayerSnapshot): Promise<void> {
    if (
      this.snapshot?.document === snapshot.document &&
      snapshot.sequence <= this.snapshot.sequence
    )
      return this.idle();
    if (
      identity(snapshot) !== identity(this.snapshot) ||
      (this.suppressedOnEnd &&
        snapshot.position + 2 < (this.snapshot?.position ?? 0))
    ) {
      this.generation++;
      this.suppressed = "";
      this.suppressedOnEnd = false;
      this.error = undefined;
    }
    this.snapshot = snapshot;
    this.lastReceived = Date.now();
    this.revision++;
    return this.drain();
  }
  refresh(): Promise<void> {
    this.generation++;
    this.suppressed = "";
    this.error = undefined;
    this.revision++;
    return this.drain();
  }
  async stop(reason?: string, suppress = true, ended = false): Promise<void> {
    this.generation++;
    if (suppress) this.suppressed = identity(this.snapshot);
    this.suppressedOnEnd = ended;
    // Queue cleanup behind any in-flight prepare/mute operation. Generation makes that operation inert.
    await this.idle();
    await this.restore(reason ? "ERROR" : "IDLE");
    this.error = reason;
  }
  async audioEvent(token: string, event: "ended" | "error", message?: string) {
    if (this.active?.token !== token) return;
    await this.stop(
      event === "error" ? (message ?? "Ошибка MP3") : undefined,
      true,
      event === "ended",
    );
  }
  async checkConnection(now = Date.now()) {
    if (this.active && now - this.lastReceived > 20000)
      await this.stop(
        "Нет свежего состояния сайта. Возвращён оригинал.",
        false,
      );
  }
  idle(): Promise<void> {
    return this.running ?? Promise.resolve();
  }
  private drain(): Promise<void> {
    if (!this.running)
      this.running = this.run().finally(() => {
        this.running = null;
      });
    return this.running;
  }
  private async run() {
    while (this.applied !== this.revision) {
      this.applied = this.revision;
      const gen = this.generation;
      try {
        await this.apply(gen);
      } catch (e) {
        if (gen !== this.generation) continue;
        this.suppressed = identity(this.snapshot);
        this.error = errorText(e);
        await this.restore("ERROR").catch(() => {
          this.state = "ERROR";
        });
      }
    }
  }
  private async restore(state: SyncState) {
    this.state = "RESTORING";
    const active = this.active;
    this.active = null;
    // Never unmute while replacement audio might still be sounding. If stop fails,
    // worker transport closes offscreen as a fallback before resolving/rejecting.
    try {
      await this.ports.audio(active?.token ?? "", { type: "STOP" });
    } catch (e) {
      this.state = "ERROR";
      throw e;
    }
    await this.ports.releaseMute();
    this.state = state;
  }
  private async apply(gen: number) {
    let s = this.snapshot;
    if (!s) return;
    const settings = await this.ports.settings();
    const mapping = s.track
      ? await this.ports.mapping(s.track.yandexTrackId)
      : undefined;
    if (gen !== this.generation) return;
    if (
      !settings.enabled ||
      !s.track ||
      !mapping?.enabled ||
      this.suppressed === identity(s)
    ) {
      if (this.active) await this.restore(this.error ? "ERROR" : "IDLE");
      else if (!this.error) this.state = "IDLE";
      return;
    }
    if (!s.playing) {
      if (this.active) await this.restore("PAUSED");
      else this.state = "PAUSED";
      return;
    }
    if (
      this.active &&
      (this.active.key !== identity(s) ||
        this.active.file !== mapping.replacementFileId)
    )
      await this.restore("IDLE");
    if (gen !== this.generation) return;
    if (!this.active) {
      this.state = "PREPARING";
      const token = crypto.randomUUID();
      await this.ports.audio(token, {
        type: "PREPARE",
        fileId: mapping.replacementFileId,
      });
      if (gen !== this.generation) {
        await this.ports.audio(token, { type: "STOP" });
        return;
      }
      if (!(await this.ports.acquireMute())) {
        await this.ports.audio(token, { type: "STOP" });
        this.suppressed = identity(s);
        this.state = "IDLE";
        return;
      }
      if (gen !== this.generation) {
        await this.ports.audio(token, { type: "STOP" });
        await this.ports.releaseMute();
        return;
      }
      this.active = {
        token,
        key: identity(s),
        file: mapping.replacementFileId,
      };
      this.lastObserved = 0;
    } else if (!(await this.ports.ownsMute())) {
      await this.restore("IDLE");
      this.suppressed = identity(s);
      return;
    }
    if (gen !== this.generation) return;
    // A newer pause/seek on the same track can arrive while the MP3 is decoding.
    s = this.snapshot!;
    if (!s.playing) {
      await this.restore("PAUSED");
      return;
    }
    const elapsed = this.lastObserved
      ? (s.observedAt - this.lastObserved) / 1000
      : 0;
    const forceSeek =
      !this.lastObserved ||
      Math.abs(s.position - this.lastPosition - elapsed) > 1.5;
    await this.ports.audio(this.active.token, {
      type: "SYNC",
      position: s.position,
      playing: true,
      volume: s.volume,
      forceSeek,
    });
    this.lastPosition = s.position;
    this.lastObserved = s.observedAt;
    this.state = "REPLACING";
  }
}
