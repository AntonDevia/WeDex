import "fake-indexeddb/auto";
import { beforeEach, describe, it, expect, vi } from "vitest";
import { Library } from "../../src/storage/track-mapping";
import { database } from "../../src/storage/database";
import type { FileStore } from "../../src/storage/audio-files";
const memory = new Map<string, File>();
const store: FileStore = {
  write: async (id, file) => {
    memory.set(id, new File([file], "fixture.mp3"));
  },
  read: async (id) => {
    const file = memory.get(id);
    if (!file) throw new Error("missing");
    return file;
  },
  remove: async (id) => {
    memory.delete(id);
  },
  list: async () => [...memory.keys()],
};
const library = new Library(store);
const track = (id = "1") => ({
  yandexTrackId: id,
  title: "Song",
  artist: "Artist",
  duration: 20,
});
beforeEach(async () => {
  vi.stubGlobal("navigator", {
    locks: {
      request: async (_name: string, fn: () => Promise<unknown>) => fn(),
    },
  });
  const db = await database();
  for (const name of ["trackReplacements", "audioFiles", "settings"] as const)
    await db.clear(name);
  memory.clear();
});
describe("persistent library", () => {
  it("stores file, hash and metadata; multiple IDs retain shared file until last deletion", async () => {
    const a = await library.add(
      track(),
      new File(["original-audio"], "x.mp3"),
      20,
    );
    await library.bind(track("2"), a.replacementFileId);
    expect(await library.list()).toHaveLength(2);
    await library.remove(a.id);
    expect(memory.size).toBe(1);
    const b = (await library.list())[0]!;
    await library.remove(b.id);
    expect(memory.size).toBe(0);
    expect(await library.fileList()).toHaveLength(0);
  });
  it("upsert cleans replaced files without deleting shared originals", async () => {
    const a = await library.add(track(), new File(["one"], "one.mp3"), 20);
    await library.bind(track("2"), a.replacementFileId);
    await library.add(track(), new File(["two"], "two.mp3"), 20);
    expect(memory.size).toBe(2);
    await library.remove((await library.find("2"))!.id);
    expect(memory.size).toBe(1);
  });
  it("detects missing and same-size corrupted audio using hashes", async () => {
    const record = await library.add(
      track(),
      new File(["abcd"], "one.mp3"),
      20,
    );
    expect((await library.integrity())[0]?.healthy).toBe(true);
    memory.set(record.replacementFileId, new File(["efgh"], "one.mp3"));
    expect((await library.integrity())[0]?.healthy).toBe(false);
    memory.delete(record.replacementFileId);
    expect((await library.integrity())[0]?.healthy).toBe(false);
  });
  it("imports metadata disabled without inventing files; preserves local mappings", async () => {
    const a = await library.add(track(), new File(["one"], "one.mp3"), 20);
    const data = await library.exportMappings();
    data.replacements.push({ ...a, id: "ignored", yandexTrackId: "2" });
    expect(await library.importMappings(data)).toBe(1);
    expect((await library.find("1"))?.enabled).toBe(true);
    expect((await library.find("2"))?.enabled).toBe(false);
    expect(memory.size).toBe(1);
  });
  it("validates whole import before a write; rejects path-like file IDs", async () => {
    await expect(
      library.importMappings({
        version: 1,
        replacements: [{ ...track(), replacementFileId: "../../secret" }],
      }),
    ).rejects.toThrow();
    expect(await library.list()).toHaveLength(0);
  });
  it("rejects colliding edits and retains original mapping", async () => {
    const a = await library.add(track(), new File(["one"], "one.mp3"), 20);
    await library.bind(track("2"), a.replacementFileId);
    await expect(library.edit(a.id, track("2"))).rejects.toThrow();
    expect((await library.find("1"))?.id).toBe(a.id);
  });
});
