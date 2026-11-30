import type { Track } from "../shared/types";
import type { Candidate, TrackProvider } from "./provider-interface";
export async function validateMp3(file: File): Promise<void> {
  if (
    !/\.mp3$/i.test(file.name) ||
    file.size < 128 ||
    file.size > 200 * 1024 * 1024
  )
    throw new Error("Выберите MP3 размером от 128 байт до 200 МБ.");
  const data = new Uint8Array(await file.slice(0, 1024 * 1024).arrayBuffer());
  let start = 0;
  if (data[0] === 73 && data[1] === 68 && data[2] === 51) {
    const b = [...data.slice(6, 10)];
    if (b.some((x) => x > 127)) throw new Error("Повреждённый ID3-заголовок");
    start =
      10 +
      ((b[0] ?? 0) << 21) +
      ((b[1] ?? 0) << 14) +
      ((b[2] ?? 0) << 7) +
      (b[3] ?? 0);
    if (start >= file.size) throw new Error("Файл не содержит MPEG audio");
  }
  const frames =
    start < data.length
      ? data.slice(start)
      : new Uint8Array(await file.slice(start, start + 65536).arrayBuffer());
  let found = false;
  for (let i = 0; i < Math.min(frames.length - 3, 65536); i++) {
    const a = frames[i]!,
      b = frames[i + 1]!,
      c = frames[i + 2]!;
    // MPEG sync, legal version, Layer III, legal bitrate and sample rate.
    if (
      a === 255 &&
      (b & 224) === 224 &&
      (b & 24) !== 8 &&
      (b & 6) === 2 &&
      c >> 4 > 0 &&
      c >> 4 < 15 &&
      (c & 12) !== 12
    ) {
      found = true;
      break;
    }
  }
  if (!found)
    throw new Error("MPEG Layer III не найден. Расширение файла недостаточно.");
}
export class LocalFileProvider implements TrackProvider {
  readonly id = "local";
  private candidate?: Candidate;
  private file?: File;
  private preview?: string;
  async choose(file: File, metadata: Partial<Track> = {}) {
    await validateMp3(file);
    this.dispose();
    this.file = file;
    this.preview = URL.createObjectURL(file);
    const duration = await new Promise<number>((resolve, reject) => {
      const audio = new Audio();
      const url = this.preview!;
      const timer = setTimeout(
        () => finish(new Error("Не удалось прочитать MP3 за 15 секунд")),
        15000,
      );
      function finish(error?: Error) {
        clearTimeout(timer);
        const duration = audio.duration;
        audio.onloadedmetadata = null;
        audio.onerror = null;
        audio.removeAttribute("src");
        audio.load();
        if (error) reject(error);
        else resolve(duration);
      }
      audio.onloadedmetadata = () =>
        Number.isFinite(audio.duration) && audio.duration > 0
          ? finish()
          : finish(new Error("Недопустимая длительность"));
      audio.onerror = () => finish(new Error("Браузер не распознаёт этот MP3"));
      audio.preload = "metadata";
      audio.src = url;
    }).catch((e) => {
      this.dispose();
      throw e;
    });
    this.candidate = {
      id: crypto.randomUUID(),
      source: "Ваш файл",
      title: metadata.title ?? file.name,
      artist: metadata.artist ?? "",
      format: "MP3",
      duration,
      downloadable: true,
      markers: file.name.match(/explicit|original|uncensored/gi) ?? [],
    };
    return this.candidate;
  }
  async searchTrack(
    _artist: string,
    _title: string,
    _metadata: Partial<Track>,
  ) {
    return this.getCandidates();
  }
  getCandidates() {
    return this.candidate ? [{ ...this.candidate }] : [];
  }
  async getPreview(id: string) {
    this.require(id);
    return this.preview!;
  }
  async getDownloadableAudio(id: string) {
    this.require(id);
    return this.file!;
  }
  dispose() {
    if (this.preview) URL.revokeObjectURL(this.preview);
    this.preview = undefined;
    this.file = undefined;
    this.candidate = undefined;
  }
  private require(id: string) {
    if (!this.candidate || id !== this.candidate.id)
      throw new Error("Выберите MP3 повторно");
  }
}
