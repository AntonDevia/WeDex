import {
  BlobReader,
  BlobWriter,
  TextReader,
  TextWriter,
  ZipReader,
  ZipWriter,
  type FileEntry,
} from "@zip.js/zip.js/lib/zip-core-custom.js";
import { database } from "./database";
import { digest, verifyFile, type FileStore } from "./audio-files";
import {
  isTrack,
  sourcesFor,
  type AudioFile,
  type Settings,
  type TrackReplacement,
} from "../shared/types";
import { normalizeHitmoBase } from "../shared/source-settings";
import { validateMp3 } from "../providers/local-file-provider";

const MAX_MANIFEST = 64 * 1024 ** 2;
const MAX_FILE = 200 * 1024 ** 2;
const uuid = (value: unknown): value is string =>
  typeof value === "string" &&
  /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/.test(value);
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const timestamp = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const invalid = () =>
  new Error(
    "Некорректный полный архив. Нужен ZIP, созданный кнопкой «Экспорт с MP3».",
  );
export type BackupProgress = (message: string) => void;
export interface BackupManifest {
  format: "yandex-local-versions/full";
  version: 1;
  exportedAt: string;
  settings: Settings;
  replacements: TrackReplacement[];
  files: AudioFile[];
}
export function parseBackupManifest(value: unknown): BackupManifest {
  if (
    !object(value) ||
    value.format !== "yandex-local-versions/full" ||
    value.version !== 1 ||
    typeof value.exportedAt !== "string" ||
    !Array.isArray(value.files) ||
    !Array.isArray(value.replacements) ||
    value.files.length > 10000 ||
    value.replacements.length > 10000
  )
    throw invalid();
  const s = value.settings;
  if (
    !object(s) ||
    typeof s.enabled !== "boolean" ||
    typeof s.logging !== "boolean"
  )
    throw invalid();
  const settings: Settings = { enabled: s.enabled, logging: s.logging };
  if (s.sources !== undefined) {
    const sources = s.sources;
    if (
      !object(sources) ||
      !object(sources.hitmo) ||
      !object(sources.soundcloud) ||
      !object(sources.youtube) ||
      typeof sources.hitmo.enabled !== "boolean" ||
      typeof sources.hitmo.baseUrl !== "string" ||
      typeof sources.soundcloud.enabled !== "boolean" ||
      typeof sources.youtube.enabled !== "boolean"
    )
      throw invalid();
    settings.sources = {
      hitmo: {
        enabled: sources.hitmo.enabled,
        baseUrl: normalizeHitmoBase(sources.hitmo.baseUrl),
      },
      soundcloud: { enabled: sources.soundcloud.enabled },
      youtube: { enabled: sources.youtube.enabled },
    };
  }
  const files: AudioFile[] = [];
  const ids = new Set<string>();
  let total = 0;
  for (const x of value.files) {
    if (
      !object(x) ||
      !uuid(x.id) ||
      ids.has(x.id) ||
      typeof x.name !== "string" ||
      !x.name ||
      x.name.length > 500 ||
      !Number.isSafeInteger(x.size) ||
      Number(x.size) < 128 ||
      Number(x.size) > MAX_FILE ||
      typeof x.duration !== "number" ||
      !Number.isFinite(x.duration) ||
      x.duration <= 0 ||
      x.duration >= 86400 ||
      x.mime !== "audio/mpeg" ||
      typeof x.sha256 !== "string" ||
      !/^[a-f\d]{64}$/.test(x.sha256) ||
      !timestamp(x.createdAt)
    )
      throw invalid();
    ids.add(x.id);
    total += Number(x.size);
    if (!Number.isSafeInteger(total)) throw invalid();
    files.push({
      id: x.id,
      name: x.name,
      size: Number(x.size),
      duration: x.duration,
      mime: "audio/mpeg",
      sha256: x.sha256,
      createdAt: x.createdAt,
    });
  }
  const tracks = new Set<string>(),
    recordIds = new Set<string>(),
    used = new Set<string>();
  const replacements: TrackReplacement[] = [];
  for (const x of value.replacements) {
    if (
      !isTrack(x) ||
      !object(x) ||
      !uuid(x.id) ||
      recordIds.has(x.id) ||
      !uuid(x.replacementFileId) ||
      !ids.has(x.replacementFileId) ||
      tracks.has(x.yandexTrackId) ||
      typeof x.enabled !== "boolean" ||
      !timestamp(x.createdAt) ||
      !timestamp(x.updatedAt)
    )
      throw invalid();
    recordIds.add(x.id);
    tracks.add(x.yandexTrackId);
    used.add(x.replacementFileId);
    replacements.push({
      id: x.id,
      yandexTrackId: x.yandexTrackId,
      title: x.title,
      artist: x.artist,
      album: x.album,
      duration: x.duration,
      replacementFileId: x.replacementFileId,
      enabled: x.enabled,
      createdAt: x.createdAt,
      updatedAt: x.updatedAt,
    });
  }
  if (used.size !== ids.size) throw invalid();
  return {
    format: "yandex-local-versions/full",
    version: 1,
    exportedAt: value.exportedAt,
    settings,
    replacements,
    files,
  };
}

export function exportFullBackup(
  store: FileStore,
  progress?: BackupProgress,
): Promise<Blob>;
export function exportFullBackup(
  store: FileStore,
  progress: BackupProgress | undefined,
  output: WritableStream<Uint8Array>,
): Promise<void>;
export async function exportFullBackup(
  store: FileStore,
  progress: BackupProgress = () => {},
  output?: WritableStream<Uint8Array>,
): Promise<Blob | void> {
  try {
    return await navigator.locks.request("library-write", async () => {
      progress("Проверяем библиотеку…");
      const db = await database();
      const replacements = await db.getAll("trackReplacements");
      const used = new Set(replacements.map((x) => x.replacementFileId));
      const files = (await db.getAll("audioFiles")).filter((x) =>
        used.has(x.id),
      );
      if (files.length !== used.size)
        throw new Error(
          "У некоторых замен нет MP3. Добавьте файлы перед полным экспортом.",
        );
      const settings = (await db.get("settings", "settings")) ?? {
        enabled: true,
        logging: false,
      };
      const manifest = parseBackupManifest({
        format: "yandex-local-versions/full",
        version: 1,
        exportedAt: new Date().toISOString(),
        settings: { ...settings, sources: sourcesFor(settings) },
        replacements,
        files,
      });
      const manifestJson = JSON.stringify(manifest, null, 2);
      if (new Blob([manifestJson]).size > MAX_MANIFEST)
        throw new Error("Каталог архива превышает 64 МБ.");
      const blobWriter = output ? undefined : new BlobWriter("application/zip");
      const writer = new ZipWriter(output ?? blobWriter!, {
        level: 0,
        useWebWorkers: false,
        zip64: true,
        preventClose: !!output,
      });
      try {
        await writer.add("manifest.json", new TextReader(manifestJson));
        for (const [i, meta] of files.entries()) {
          progress(
            `Собираем архив: ${i + 1} / ${files.length} MP3 · ${meta.name}`,
          );
          let file: File;
          try {
            file = await store.read(meta.id);
          } catch {
            throw new Error(`MP3 отсутствует: ${meta.name}`);
          }
          if (file.size !== meta.size || (await digest(file)) !== meta.sha256)
            throw new Error(
              `MP3 повреждён: ${meta.name}. Добавьте его повторно.`,
            );
          await writer.add(`audio/${meta.id}.mp3`, new BlobReader(file));
        }
        await writer.close();
        if (output) {
          const handle = output.getWriter();
          try {
            await handle.close();
          } finally {
            handle.releaseLock();
          }
          return;
        }
        return blobWriter!.getData();
      } catch (error) {
        if (!output) await writer.close().catch(() => {});
        throw error;
      }
    });
  } catch (error) {
    if (output) await output.abort(error).catch(() => {});
    throw error;
  }
}

export async function importFullBackup(
  store: FileStore,
  archive: Blob,
  restoreSettings = true,
  progress: BackupProgress = () => {},
) {
  if (!Number.isSafeInteger(archive.size) || archive.size < 0) throw invalid();
  return navigator.locks.request("library-write", async () => {
    progress("Читаем архив…");
    const reader = new ZipReader(new BlobReader(archive), {
      useWebWorkers: false,
      checkSignature: true,
    });
    const staged: string[] = [];
    let committed = false;
    try {
      const entries = new Map<string, FileEntry>();
      let total = 0,
        count = 0;
      for await (const entry of reader.getEntriesGenerator()) {
        if (
          ++count > 10001 ||
          entry.directory ||
          entry.encrypted ||
          entry.compressionMethod !== 0 ||
          entries.has(entry.filename) ||
          (entry.filename !== "manifest.json" &&
            !/^audio\/[a-f\d-]{36}\.mp3$/.test(entry.filename)) ||
          entry.uncompressedSize !== entry.compressedSize ||
          !Number.isSafeInteger(entry.uncompressedSize) ||
          entry.uncompressedSize < 0 ||
          entry.uncompressedSize >
            (entry.filename === "manifest.json" ? MAX_MANIFEST : MAX_FILE)
        )
          throw invalid();
        total += entry.uncompressedSize;
        if (!Number.isSafeInteger(total)) throw invalid();
        entries.set(entry.filename, entry);
      }
      const manifestEntry = entries.get("manifest.json");
      if (!manifestEntry) throw invalid();
      const manifest = parseBackupManifest(
        JSON.parse(await manifestEntry.getData(new TextWriter())),
      );
      if (entries.size !== manifest.files.length + 1) throw invalid();
      for (const meta of manifest.files)
        if (entries.get(`audio/${meta.id}.mp3`)?.uncompressedSize !== meta.size)
          throw new Error(
            `В архиве отсутствует или повреждён MP3: ${meta.name}`,
          );
      const db = await database();
      const accepted: TrackReplacement[] = [];
      let skipped = 0;
      for (const record of manifest.replacements) {
        const existing = await db.getFromIndex(
          "trackReplacements",
          "byTrack",
          record.yandexTrackId,
        );
        const local = existing
          ? await db.get("audioFiles", existing.replacementFileId)
          : undefined;
        if (local && (await verifyFile(local, store))) {
          skipped++;
          continue;
        }
        accepted.push({ ...record, id: existing?.id ?? crypto.randomUUID() });
      }
      const used = new Set(accepted.map((x) => x.replacementFileId));
      const restored = new Map<string, AudioFile>();
      for (const [i, meta] of manifest.files.entries()) {
        progress(
          `Проверяем и переносим: ${i + 1} / ${manifest.files.length} MP3 · ${meta.name}`,
        );
        const blob = await entries
          .get(`audio/${meta.id}.mp3`)!
          .getData(new BlobWriter("audio/mpeg"));
        if (blob.size !== meta.size || (await digest(blob)) !== meta.sha256)
          throw new Error(`MP3 в архиве повреждён: ${meta.name}`);
        const file = new File([blob], meta.name, { type: "audio/mpeg" });
        await validateMp3(file);
        if (!used.has(meta.id)) continue;
        const id = crypto.randomUUID();
        staged.push(id);
        await store.write(id, file);
        restored.set(meta.id, { ...meta, id });
      }
      const tx = db.transaction(
        ["trackReplacements", "audioFiles", "settings"],
        "readwrite",
      );
      void tx.done.catch(() => {});
      for (const meta of restored.values())
        await tx.objectStore("audioFiles").put(meta);
      for (const record of accepted)
        await tx.objectStore("trackReplacements").put({
          ...record,
          replacementFileId: restored.get(record.replacementFileId)!.id,
        });
      if (restoreSettings)
        await tx.objectStore("settings").put(manifest.settings, "settings");
      await tx.done;
      committed = true;
      return {
        imported: accepted.length,
        skipped,
        files: restored.size,
        settingsRestored: restoreSettings,
      };
    } finally {
      await reader.close().catch(() => {});
      if (!committed)
        await Promise.all(staged.map((id) => store.remove(id).catch(() => {})));
    }
  });
}
