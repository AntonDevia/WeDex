import { openDB, type DBSchema } from "idb";
import type { AudioFile, Settings, TrackReplacement } from "../shared/types";
export interface LibrarySchema extends DBSchema {
  trackReplacements: {
    key: string;
    value: TrackReplacement;
    indexes: { byTrack: string; byFile: string };
  };
  audioFiles: { key: string; value: AudioFile };
  settings: { key: "settings"; value: Settings };
}
export const database = () =>
  openDB<LibrarySchema>("yandex-local-versions", 1, {
    upgrade(db) {
      const mappings = db.createObjectStore("trackReplacements", {
        keyPath: "id",
      });
      mappings.createIndex("byTrack", "yandexTrackId", { unique: true });
      mappings.createIndex("byFile", "replacementFileId");
      db.createObjectStore("audioFiles", { keyPath: "id" });
      db.createObjectStore("settings");
    },
    blocked() {
      console.warn(
        "Закройте другие страницы управления расширением для обновления базы.",
      );
    },
    blocking(_a, _b, event) {
      (event.target as IDBOpenDBRequest).result.close();
    },
  });
