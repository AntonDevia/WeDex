import "fake-indexeddb/auto";
import { beforeEach, describe, it, expect, vi } from "vitest";
import { readFile } from "node:fs/promises";
import {
  BlobReader,
  BlobWriter,
  ZipReader,
  ZipWriter,
} from "@zip.js/zip.js/lib/zip-core-custom.js";
import { Library } from "../../src/storage/track-mapping";
import { database } from "../../src/storage/database";
import type { FileStore } from "../../src/storage/audio-files";
import { digest } from "../../src/storage/audio-files";
import {
  parseBackupManifest,
  type BackupManifest,
} from "../../src/storage/backup";
const memory = new Map<string, File>();
const store: FileStore = {
  write: async (id, file) => {
    memory.set(id, new File([file], "stored.mp3"));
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
const track = (id = "1001") => ({
  yandexTrackId: id,
  title: "Fixture",
  artist: "Fixture Artist",
  duration: 90,
});
let mp3: File;
beforeEach(async () => {
  vi.stubGlobal("navigator", {
    locks: {
      request: async (_name: string, fn: () => Promise<unknown>) => fn(),
    },
  });
  for (const name of ["trackReplacements", "audioFiles", "settings"] as const)
    await (await database()).clear(name);
  memory.clear();
  mp3 = new File(
    [await readFile("tests/fixtures/replacement.mp3")],
    "version.mp3",
    { type: "audio/mpeg" },
  );
});
async function unpack(blob: Blob) {
  const reader = new ZipReader(new BlobReader(blob), { useWebWorkers: false });
  try {
    const result = new Map<string, Blob>();
    for (const entry of await reader.getEntries())
      if (!entry.directory)
        result.set(entry.filename, await entry.getData(new BlobWriter()));
    return result;
  } finally {
    await reader.close();
  }
}
async function pack(entries: Map<string, Blob>) {
  const writer = new ZipWriter(new BlobWriter(), {
    level: 0,
    useWebWorkers: false,
  });
  for (const [name, blob] of entries)
    await writer.add(name, new BlobReader(blob));
  return writer.close();
}
async function reset() {
  for (const name of ["trackReplacements", "audioFiles", "settings"] as const)
    await (await database()).clear(name);
  memory.clear();
}

describe("complete portable backup", () => {
  it.runIf(process.env.LARGE_BACKUP_TEST === "1")(
    "streams an actual 4.5 GiB ZIP64 archive across the 32-bit offset boundary",
    async () => {
      const size = 192 * 1024 ** 2;
      const block = new Blob([new Uint8Array(8 * 1024 ** 2)]);
      const file = new File(
        [mp3, new Blob(Array<Blob>(24).fill(block)).slice(0, size - mp3.size)],
        "large-synthetic.mp3",
        { type: "audio/mpeg" },
      );
      const sha256 = await digest(file),
        db = await database();
      const tx = db.transaction(
        ["audioFiles", "trackReplacements"],
        "readwrite",
      );
      void tx.done.catch(() => {});
      for (let i = 0; i < 24; i++) {
        const id = crypto.randomUUID();
        memory.set(id, file);
        await tx
          .objectStore("audioFiles")
          .put({
            id,
            name: file.name,
            size,
            duration: 18,
            mime: "audio/mpeg",
            sha256,
            createdAt: Date.now(),
          });
        await tx
          .objectStore("trackReplacements")
          .put({
            ...track(String(i + 1)),
            id: crypto.randomUUID(),
            replacementFileId: id,
            enabled: true,
            createdAt: Date.now(),
            updatedAt: Date.now(),
          });
      }
      await tx.done;
      let written = 0,
        maxChunk = 0,
        closed = false,
        tailSize = 0;
      const tail: Uint8Array[] = [];
      await library.exportBackupTo(
        new WritableStream<Uint8Array>({
          write(chunk) {
            written += chunk.byteLength;
            maxChunk = Math.max(maxChunk, chunk.byteLength);
            tail.push(chunk.slice());
            tailSize += chunk.byteLength;
            while (tailSize > 1024 ** 2 && tail.length > 1)
              tailSize -= tail.shift()!.byteLength;
          },
          close() {
            closed = true;
          },
        }),
      );
      expect(written).toBeGreaterThan(4 * 1024 ** 3);
      expect(closed).toBe(true);
      expect(maxChunk).toBeLessThanOrEqual(2 * 1024 ** 2);
      const end = new Uint8Array(
        await new Blob(tail as BlobPart[]).arrayBuffer(),
      );
      const view = new DataView(end.buffer);
      let offset = -1;
      for (let i = 0; i + 56 <= end.length; i++)
        if (view.getUint32(i, true) === 0x06064b50) offset = i;
      expect(offset).toBeGreaterThanOrEqual(0);
      expect(view.getBigUint64(offset + 48, true)).toBeGreaterThan(0xffffffffn);
    },
    180000,
  );
  it("streams a ZIP64 archive to the provided sink and closes it only after successful export", async () => {
    await library.add(track(), mp3, 18);
    const chunks: Uint8Array[] = [];
    let closed = false;
    await library.exportBackupTo(
      new WritableStream<Uint8Array>({
        write(chunk) {
          chunks.push(chunk.slice());
        },
        close() {
          closed = true;
        },
      }),
    );
    expect(closed).toBe(true);
    const reader = new ZipReader(
      new BlobReader(new Blob(chunks as BlobPart[])),
      { useWebWorkers: false },
    );
    try {
      const entries = await reader.getEntries();
      expect(entries).toHaveLength(2);
      expect(entries.every((x) => x.zip64)).toBe(true);
      expect(
        await library.importBackup(new Blob(chunks as BlobPart[])),
      ).toMatchObject({ skipped: 1 });
    } finally {
      await reader.close();
    }
  });
  it("aborts a target on validation failure without committing a partial archive", async () => {
    const a = await library.add(track(), mp3, 18);
    memory.delete(a.replacementFileId);
    let closed = false,
      aborted = false;
    await expect(
      library.exportBackupTo(
        new WritableStream<Uint8Array>({
          write() {},
          close() {
            closed = true;
          },
          abort() {
            aborted = true;
          },
        }),
      ),
    ).rejects.toThrow("отсутствует");
    expect(aborted).toBe(true);
    expect(closed).toBe(false);
  });
  it("accepts a valid catalog larger than 4 GiB without imposing a total-byte cap", () => {
    const files = Array.from({ length: 40 }, () => ({
      id: crypto.randomUUID(),
      name: "large.mp3",
      size: 128 * 1024 ** 2,
      duration: 18,
      mime: "audio/mpeg" as const,
      sha256: "a".repeat(64),
      createdAt: Date.now(),
    }));
    const replacements = files.map((file, i) => ({
      ...track(String(i + 1)),
      id: crypto.randomUUID(),
      replacementFileId: file.id,
      enabled: true,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }));
    expect(
      parseBackupManifest({
        format: "yandex-local-versions/full",
        version: 1,
        exportedAt: new Date().toISOString(),
        settings: { enabled: true, logging: false },
        files,
        replacements,
      }).files,
    ).toHaveLength(40);
  });
  it("round-trips MP3 bytes, shared references, disabled flags and source settings into an empty device", async () => {
    const a = await library.add(track(), mp3, 18);
    await library.bind(track("1002"), a.replacementFileId);
    await library.toggle(a.id, false);
    await library.setSettings({
      enabled: false,
      logging: true,
      sources: {
        hitmo: { enabled: true, baseUrl: "https://new-mirror.example/" },
        soundcloud: { enabled: false },
        youtube: { enabled: true },
      },
    });
    const backup = await library.exportBackup();
    const entries = await unpack(backup);
    expect(entries.size).toBe(2);
    expect(
      new Uint8Array(
        await entries.get(`audio/${a.replacementFileId}.mp3`)!.arrayBuffer(),
      ),
    ).toEqual(new Uint8Array(await mp3.arrayBuffer()));
    const settings = await library.settings();
    await reset();
    expect(await library.importBackup(backup)).toMatchObject({
      imported: 2,
      files: 1,
      skipped: 0,
      settingsRestored: true,
    });
    const records = await library.list();
    expect(records).toHaveLength(2);
    expect(records[0]?.replacementFileId).toBe(records[1]?.replacementFileId);
    expect((await library.find("1001"))?.enabled).toBe(false);
    expect((await library.find("1002"))?.enabled).toBe(true);
    expect(await library.settings()).toEqual(settings);
    expect((await library.integrity()).every((x) => x.healthy)).toBe(true);
    expect(
      await store
        .read(records[0]!.replacementFileId)
        .then((x) => x.arrayBuffer()),
    ).toEqual(await mp3.arrayBuffer());
  });
  it("keeps a healthy local replacement on duplicate import without adding unused MP3; can keep local settings", async () => {
    const a = await library.add(track(), mp3, 18);
    const backup = await library.exportBackup();
    await library.toggle(a.id, false);
    await library.setSettings({ enabled: false, logging: true });
    expect(await library.importBackup(backup, false)).toMatchObject({
      imported: 0,
      files: 0,
      skipped: 1,
      settingsRestored: false,
    });
    expect((await library.find("1001"))?.enabled).toBe(false);
    expect(memory.size).toBe(1);
    expect(await library.settings()).toEqual({ enabled: false, logging: true });
  });
  it("repairs a JSON-only or missing-file mapping from a complete archive", async () => {
    const a = await library.add(track(), mp3, 18);
    const backup = await library.exportBackup();
    const mappings = await library.exportMappings();
    await reset();
    await library.importMappings(mappings);
    expect(await library.importBackup(backup)).toMatchObject({
      imported: 1,
      files: 1,
    });
    expect((await library.find("1001"))?.enabled).toBe(true);
    const restored = (await library.find("1001"))!;
    memory.delete(restored.replacementFileId);
    expect(await library.importBackup(backup)).toMatchObject({
      imported: 1,
      files: 1,
    });
    expect((await library.find("1001"))?.replacementFileId).not.toBe(
      a.replacementFileId,
    );
  });
  it("refuses incomplete or corrupt local libraries instead of exporting a broken backup", async () => {
    const a = await library.add(track(), mp3, 18);
    memory.delete(a.replacementFileId);
    await expect(library.exportBackup()).rejects.toThrow("отсутствует");
    memory.set(
      a.replacementFileId,
      new File([new Uint8Array(mp3.size)], "bad.mp3"),
    );
    await expect(library.exportBackup()).rejects.toThrow("повреждён");
  });
  it("rejects damaged bytes and rolls back staged files before publishing any mappings or settings", async () => {
    await library.add(track(), mp3, 18);
    await library.add(track("1002"), mp3, 18);
    const entries = await unpack(await library.exportBackup());
    const manifest = JSON.parse(
      await entries.get("manifest.json")!.text(),
    ) as BackupManifest;
    entries.set(
      `audio/${manifest.files[1]!.id}.mp3`,
      new Blob([new Uint8Array(mp3.size)]),
    );
    const damaged = await pack(entries);
    await reset();
    await library.setSettings({ enabled: false, logging: false });
    await expect(library.importBackup(damaged)).rejects.toThrow("повреждён");
    expect(memory.size).toBe(0);
    expect(await library.list()).toEqual([]);
    expect(await library.fileList()).toEqual([]);
    expect((await library.settings()).enabled).toBe(false);
  });
  it("cleans staged files when OPFS runs out of space and retains the local library", async () => {
    await library.add(track(), mp3, 18);
    await library.add(track("1002"), mp3, 18);
    const backup = await library.exportBackup();
    await reset();
    await library.add(track("9999"), mp3, 18);
    let count = 0;
    const failStore: FileStore = {
      ...store,
      write: async (id, file) => {
        await store.write(id, file);
        if (++count === 2) throw new Error("QuotaExceededError");
      },
    };
    await expect(new Library(failStore).importBackup(backup)).rejects.toThrow(
      "QuotaExceededError",
    );
    expect(memory.size).toBe(1);
    expect((await library.list()).map((x) => x.yandexTrackId)).toEqual([
      "9999",
    ]);
  });
  it("rejects unknown paths and broken references without changing local data", async () => {
    await library.add(track(), mp3, 18);
    const entries = await unpack(await library.exportBackup());
    entries.set("../outside.mp3", mp3);
    await expect(library.importBackup(await pack(entries))).rejects.toThrow();
    entries.delete("../outside.mp3");
    const manifest = JSON.parse(
      await entries.get("manifest.json")!.text(),
    ) as BackupManifest;
    manifest.replacements[0]!.replacementFileId = crypto.randomUUID();
    entries.set("manifest.json", new Blob([JSON.stringify(manifest)]));
    await expect(library.importBackup(await pack(entries))).rejects.toThrow();
    expect(memory.size).toBe(1);
    expect(await library.list()).toHaveLength(1);
  });
  it("supports an empty backup and rejects metadata-only JSON as a full archive", async () => {
    expect(
      await library.importBackup(await library.exportBackup()),
    ).toMatchObject({ imported: 0, files: 0 });
    await expect(
      library.importBackup(
        new Blob([JSON.stringify(await library.exportMappings())]),
      ),
    ).rejects.toThrow();
  });
});
