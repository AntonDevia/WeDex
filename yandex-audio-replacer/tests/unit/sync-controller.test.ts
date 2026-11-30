import { describe, it, expect, vi } from "vitest";
import {
  SyncController,
  type SyncPorts,
} from "../../src/audio/sync-controller";
import type {
  AudioCommand,
  PlayerSnapshot,
  TrackReplacement,
} from "../../src/shared/types";
function snapshot(
  id = "1",
  sequence = 1,
  playing = true,
  position = 2,
): PlayerSnapshot {
  return {
    document: "doc",
    sequence,
    track: {
      yandexTrackId: id,
      title: "Song " + id,
      artist: "Artist",
      duration: 200,
    },
    position,
    playing,
    volume: 0.5,
    observedAt: Date.now(),
    source: "mini",
  };
}
function setup() {
  const events: string[] = [];
  let muted = false;
  let enabled = true;
  const mapping: TrackReplacement = {
    id: "record",
    yandexTrackId: "1",
    title: "Song",
    artist: "Artist",
    duration: 200,
    replacementFileId: "file",
    enabled: true,
    createdAt: 0,
    updatedAt: 0,
  };
  const commands: AudioCommand[] = [];
  const ports: SyncPorts = {
    settings: async () => ({ enabled, logging: false }),
    mapping: async (id) => (id === "1" ? mapping : undefined),
    audio: vi.fn(async (_token, command) => {
      commands.push(command);
      events.push(command.type);
    }),
    acquireMute: vi.fn(async () => {
      events.push("mute");
      if (muted) return false;
      muted = true;
      return true;
    }),
    releaseMute: vi.fn(async () => {
      events.push("unmute");
      muted = false;
    }),
    ownsMute: async () => muted,
  };
  const c = new SyncController(ports);
  return {
    c,
    ports,
    events,
    commands,
    manualMute: () => {
      muted = true;
    },
    lostMute: () => {
      muted = false;
    },
    disable: () => {
      enabled = false;
    },
  };
}
describe("replacement state machine", () => {
  it("leaves an unmapped track untouched", async () => {
    const x = setup();
    await x.c.accept(snapshot("2"));
    expect(x.events).toEqual([]);
    expect(x.c.state).toBe("IDLE");
  });
  it("prepares then mutes then starts; restores on unmapped next", async () => {
    const x = setup();
    await x.c.accept(snapshot());
    expect(x.events).toEqual(["PREPARE", "mute", "SYNC"]);
    expect(x.c.state).toBe("REPLACING");
    await x.c.accept(snapshot("2", 2));
    expect(x.events.slice(-2)).toEqual(["STOP", "unmute"]);
    expect(x.c.state).toBe("IDLE");
  });
  it("pause releases audio and mute; resume prepares again", async () => {
    const x = setup();
    await x.c.accept(snapshot());
    await x.c.accept(snapshot("1", 2, false));
    expect(x.c.state).toBe("PAUSED");
    expect(x.events.slice(-2)).toEqual(["STOP", "unmute"]);
    await x.c.accept(snapshot("1", 3, true));
    expect(x.c.state).toBe("REPLACING");
    expect(x.events.filter((x) => x === "PREPARE")).toHaveLength(2);
  });
  it("never plays a stale async preparation after rapid next", async () => {
    const x = setup();
    let done!: () => void;
    const wait = new Promise<void>((resolve) => {
      done = resolve;
    });
    x.ports.audio = vi.fn(async (_token, command) => {
      x.events.push(command.type);
      if (command.type === "PREPARE") await wait;
    });
    const first = x.c.accept(snapshot());
    await vi.waitFor(() => expect(x.events).toContain("PREPARE"));
    const next = x.c.accept(snapshot("2", 2));
    done();
    await Promise.all([first, next]);
    expect(x.events).not.toContain("SYNC");
    expect(x.ports.acquireMute).not.toHaveBeenCalled();
    expect(x.c.state).toBe("IDLE");
  });
  it("observes pause received during decoding before starting audio", async () => {
    const x = setup();
    let done!: () => void;
    const wait = new Promise<void>((resolve) => {
      done = resolve;
    });
    x.ports.audio = vi.fn(async (_t, command) => {
      x.events.push(command.type);
      if (command.type === "PREPARE") await wait;
    });
    const first = x.c.accept(snapshot());
    await vi.waitFor(() => expect(x.events).toContain("PREPARE"));
    const pause = x.c.accept(snapshot("1", 2, false));
    done();
    await Promise.all([first, pause]);
    expect(x.events).not.toContain("SYNC");
    expect(x.c.state).toBe("PAUSED");
  });
  it("does not make a replacement audible when user had muted", async () => {
    const x = setup();
    x.manualMute();
    await x.c.accept(snapshot());
    expect(x.events).not.toContain("SYNC");
    expect(x.ports.releaseMute).not.toHaveBeenCalled();
  });
  it("stops replacement after user unmutes; suppresses remute for same track", async () => {
    const x = setup();
    await x.c.accept(snapshot());
    x.lostMute();
    await x.c.accept(snapshot("1", 2));
    await x.c.accept(snapshot("1", 3));
    expect(x.c.state).toBe("IDLE");
    expect(x.ports.acquireMute).toHaveBeenCalledTimes(1);
  });
  it("a decode failure leaves original and prevents repeated retry storms", async () => {
    const x = setup();
    x.ports.audio = vi.fn(async (_t, command) => {
      if (command.type === "PREPARE") throw new Error("bad MP3");
    });
    await x.c.accept(snapshot());
    expect(x.c.state).toBe("ERROR");
    expect(x.c.error).toBe("bad MP3");
    expect(x.ports.acquireMute).not.toHaveBeenCalled();
    await x.c.accept(snapshot("1", 2));
    expect(x.ports.audio).toHaveBeenCalledTimes(2);
  });
  it("corrects seeks and forwards volume", async () => {
    const x = setup();
    await x.c.accept(snapshot());
    const next = snapshot("1", 2, true, 100);
    next.volume = 0.2;
    await x.c.accept(next);
    expect(x.commands.at(-1)).toMatchObject({
      type: "SYNC",
      position: 100,
      volume: 0.2,
      forceSeek: true,
    });
  });
  it("global disable restores original immediately", async () => {
    const x = setup();
    await x.c.accept(snapshot());
    x.disable();
    await x.c.refresh();
    expect(x.c.state).toBe("IDLE");
    expect(x.events.slice(-2)).toEqual(["STOP", "unmute"]);
  });
  it("watchdog restores after loss of content connection", async () => {
    const x = setup();
    await x.c.accept(snapshot());
    await x.c.checkConnection(Date.now() + 21000);
    expect(x.c.state).toBe("ERROR");
    expect(x.events.slice(-2)).toEqual(["STOP", "unmute"]);
  });
  it("ignores older sequence numbers within a document", async () => {
    const x = setup();
    await x.c.accept(snapshot("1", 5));
    await x.c.accept(snapshot("2", 4));
    expect(x.c.snapshot?.track?.yandexTrackId).toBe("1");
  });
  it("isolates simultaneous tabs", async () => {
    const a = setup(),
      b = setup();
    await Promise.all([a.c.accept(snapshot()), b.c.accept(snapshot())]);
    await a.c.accept(snapshot("2", 2));
    expect(a.c.state).toBe("IDLE");
    expect(b.c.state).toBe("REPLACING");
  });
  it("will not unmute while stop transport cannot guarantee audio stopped", async () => {
    const x = setup();
    await x.c.accept(snapshot());
    x.ports.audio = vi.fn(async () => {
      throw new Error("stop transport broken");
    });
    await expect(x.c.stop()).rejects.toThrow();
    expect(x.ports.releaseMute).not.toHaveBeenCalled();
  });
  it("permits replay after an ended short MP3 when the source is rewound", async () => {
    const x = setup();
    let token = "";
    x.ports.audio = vi.fn(async (t) => {
      token = t;
    });
    await x.c.accept(snapshot("1", 1, true, 20));
    await x.c.audioEvent(token, "ended");
    expect(x.c.state).toBe("IDLE");
    await x.c.accept(snapshot("1", 2, true, 21));
    expect(x.c.state).toBe("IDLE");
    await x.c.accept(snapshot("1", 3, true, 0));
    expect(x.c.state).toBe("REPLACING");
  });
});
