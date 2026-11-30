import type { AudioFile } from "../shared/types";
const validId = (id: string) => {
  if (!/^[a-f\d-]{36}$/.test(id)) throw new Error("Некорректный ID файла");
  return id;
};
export interface FileStore {
  write(id: string, file: Blob): Promise<void>;
  read(id: string): Promise<File>;
  remove(id: string): Promise<void>;
  list(): Promise<string[]>;
}
async function directory() {
  return (await navigator.storage.getDirectory()).getDirectoryHandle("mp3", {
    create: true,
  });
}
export const audioFiles: FileStore = {
  async write(id, file) {
    const handle = await (
      await directory()
    ).getFileHandle(validId(id), { create: true });
    const stream = await handle.createWritable();
    try {
      await stream.write(file);
      await stream.close();
    } catch (e) {
      await stream.abort().catch(() => {});
      throw e;
    }
  },
  async read(id) {
    return (await (await directory()).getFileHandle(validId(id))).getFile();
  },
  async remove(id) {
    try {
      await (await directory()).removeEntry(validId(id));
    } catch (e) {
      if (!(e instanceof DOMException && e.name === "NotFoundError")) throw e;
    }
  },
  async list() {
    const result: string[] = [];
    // FileSystemDirectoryHandle.entries is implemented in Chrome, but omitted by some TS DOM versions.
    const dir = (await directory()) as FileSystemDirectoryHandle & {
      keys(): AsyncIterableIterator<string>;
    };
    for await (const key of dir.keys()) result.push(key);
    return result;
  },
};
export async function digest(blob: Blob): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
  return [...new Uint8Array(bytes)]
    .map((x) => x.toString(16).padStart(2, "0"))
    .join("");
}
export async function verifyFile(
  meta: AudioFile,
  store: FileStore = audioFiles,
): Promise<boolean> {
  try {
    const file = await store.read(meta.id);
    return file.size === meta.size && (await digest(file)) === meta.sha256;
  } catch {
    return false;
  }
}
