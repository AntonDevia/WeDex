import { database } from "./database";
import {
  exportFullBackup,
  importFullBackup,
  type BackupProgress,
} from "./backup";
import { audioFiles, digest, verifyFile, type FileStore } from "./audio-files";
import {
  defaults,
  isTrack,
  type AudioFile,
  type Settings,
  type Track,
  type TrackReplacement,
} from "../shared/types";

// Web Locks spans search frames, popup and offscreen on the same extension origin.
const exclusive = <T>(fn: () => Promise<T>) =>
  navigator.locks.request("library-write", fn);
export class Library {
  constructor(private files: FileStore = audioFiles) {}
  async settings() {
    return (
      (await (await database()).get("settings", "settings")) ?? { ...defaults }
    );
  }
  async setSettings(value: Settings) {
    await exclusive(async () => {
      await (await database()).put("settings", value, "settings");
    });
  }
  exportBackup(progress?: BackupProgress) {
    return exportFullBackup(this.files, progress);
  }
  exportBackupTo(
    output: WritableStream<Uint8Array>,
    progress?: BackupProgress,
  ) {
    return exportFullBackup(this.files, progress, output);
  }
  async importBackup(
    archive: Blob,
    restoreSettings = true,
    progress?: BackupProgress,
  ) {
    const result = await importFullBackup(
      this.files,
      archive,
      restoreSettings,
      progress,
    );
    await this.collect().catch(() => {});
    return result;
  }
  async list() {
    return (await database()).getAll("trackReplacements");
  }
  async fileList() {
    return (await database()).getAll("audioFiles");
  }
  async find(trackId: string) {
    return (await database()).getFromIndex(
      "trackReplacements",
      "byTrack",
      trackId,
    );
  }
  async add(track: Track, file: File, duration: number) {
    if (!isTrack(track)) throw new Error("Некорректные данные трека");
    if (!Number.isFinite(duration) || duration <= 0)
      throw new Error("Не удалось определить длительность MP3");
    return exclusive(async () => {
      const id = crypto.randomUUID();
      const meta: AudioFile = {
        id,
        name: file.name,
        size: file.size,
        duration,
        mime: "audio/mpeg",
        sha256: await digest(file),
        createdAt: Date.now(),
      };
      await this.files.write(id, file);
      try {
        const db = await database();
        const tx = db.transaction(
          ["trackReplacements", "audioFiles"],
          "readwrite",
        );
        void tx.done.catch(() => {});
        const existing = await tx
          .objectStore("trackReplacements")
          .index("byTrack")
          .get(track.yandexTrackId);
        const record: TrackReplacement = {
          ...track,
          id: existing?.id ?? crypto.randomUUID(),
          replacementFileId: id,
          enabled: true,
          createdAt: existing?.createdAt ?? Date.now(),
          updatedAt: Date.now(),
        };
        await tx.objectStore("audioFiles").put(meta);
        await tx.objectStore("trackReplacements").put(record);
        await tx.done;
        await this.collectUnlocked();
        return record;
      } catch (e) {
        // Do not delete a file if a DB commit succeeded and only GC failed.
        const refs = await (
          await database()
        ).countFromIndex("trackReplacements", "byFile", id);
        if (!refs) await this.files.remove(id).catch(() => {});
        throw e;
      }
    });
  }
  async bind(track: Track, fileId: string) {
    if (!isTrack(track)) throw new Error("Некорректные данные трека");
    return exclusive(async () => {
      const db = await database();
      if (!(await db.get("audioFiles", fileId)))
        throw new Error("Файл не найден. Добавьте MP3.");
      const tx = db.transaction("trackReplacements", "readwrite");
      void tx.done.catch(() => {});
      const existing = await tx.store.index("byTrack").get(track.yandexTrackId);
      await tx.store.put({
        ...track,
        id: existing?.id ?? crypto.randomUUID(),
        replacementFileId: fileId,
        enabled: true,
        createdAt: existing?.createdAt ?? Date.now(),
        updatedAt: Date.now(),
      });
      await tx.done;
      await this.collectUnlocked();
    });
  }
  async toggle(id: string, enabled: boolean) {
    return exclusive(async () => {
      const tx = (await database()).transaction(
        "trackReplacements",
        "readwrite",
      );
      void tx.done.catch(() => {});
      const record = await tx.store.get(id);
      if (!record) throw new Error("Привязка не найдена");
      await tx.store.put({ ...record, enabled, updatedAt: Date.now() });
      await tx.done;
    });
  }
  async edit(id: string, track: Track) {
    if (!isTrack(track)) throw new Error("Некорректные данные трека");
    return exclusive(async () => {
      const tx = (await database()).transaction(
        "trackReplacements",
        "readwrite",
      );
      void tx.done.catch(() => {});
      const record = await tx.store.get(id);
      if (!record) throw new Error("Привязка не найдена");
      await tx.store.put({ ...record, ...track, updatedAt: Date.now() });
      await tx.done;
    });
  }
  async remove(id: string) {
    return exclusive(async () => {
      await (await database()).delete("trackReplacements", id);
      await this.collectUnlocked();
    });
  }
  async collect() {
    return exclusive(() => this.collectUnlocked());
  }
  private async collectUnlocked() {
    const db = await database();
    const used = new Set(
      (await db.getAll("trackReplacements")).map((x) => x.replacementFileId),
    );
    for (const meta of await db.getAll("audioFiles"))
      if (!used.has(meta.id)) {
        await this.files.remove(meta.id);
        await db.delete("audioFiles", meta.id);
      }
    const known = new Set((await db.getAll("audioFiles")).map((x) => x.id));
    // Files left by a crash before the metadata transaction are safe to collect under this lock.
    for (const id of await this.files.list())
      if (!known.has(id) && /^[a-f\d-]{36}$/.test(id))
        await this.files.remove(id);
  }
  async integrity() {
    return exclusive(async () => {
      const result: { id: string; name: string; healthy: boolean }[] = [];
      for (const meta of await this.fileList())
        result.push({
          id: meta.id,
          name: meta.name,
          healthy: await verifyFile(meta, this.files),
        });
      return result;
    });
  }
  async exportMappings() {
    return {
      version: 1 as const,
      exportedAt: new Date().toISOString(),
      replacements: await this.list(),
    };
  }
  async importMappings(value: unknown) {
    if (!value || typeof value !== "object")
      throw new Error("Некорректный JSON");
    const data = value as { version?: unknown; replacements?: unknown };
    if (
      data.version !== 1 ||
      !Array.isArray(data.replacements) ||
      data.replacements.length > 10000
    )
      throw new Error("Неподдерживаемый формат экспорта");
    const records: TrackReplacement[] = [];
    const seen = new Set<string>();
    for (const item of data.replacements) {
      if (!isTrack(item)) throw new Error("Некорректная запись трека");
      const x = item as TrackReplacement;
      if (
        typeof x.replacementFileId !== "string" ||
        !/^[a-f\d-]{36}$/.test(x.replacementFileId) ||
        seen.has(x.yandexTrackId)
      )
        throw new Error("Некорректный или повторяющийся ID");
      seen.add(x.yandexTrackId);
      records.push({
        yandexTrackId: x.yandexTrackId,
        title: x.title,
        artist: x.artist,
        album: x.album,
        duration: x.duration,
        id: crypto.randomUUID(),
        replacementFileId: x.replacementFileId,
        enabled: false,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
    }
    return exclusive(async () => {
      const tx = (await database()).transaction(
        "trackReplacements",
        "readwrite",
      );
      void tx.done.catch(() => {});
      let count = 0;
      // Existing local mappings win. Imported mappings remain disabled until explicitly enabled.
      for (const record of records)
        if (!(await tx.store.index("byTrack").get(record.yandexTrackId))) {
          await tx.store.put(record);
          count++;
        }
      await tx.done;
      return count;
    });
  }
}
export const library = new Library();
