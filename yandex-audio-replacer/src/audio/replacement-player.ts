import { audioFiles, verifyFile } from "../storage/audio-files";
import { database } from "../storage/database";
import type { AudioRequest, Response } from "../shared/types";
import { errorText } from "../shared/types";
interface Slot {
  serial: number;
  token: string;
  audio: HTMLAudioElement;
  url?: string;
  lastSync: number;
}
const slots = new Map<number, Slot>();
function clear(slot: Slot) {
  slot.audio.onended = null;
  slot.audio.onerror = null;
  slot.audio.pause();
  slot.audio.removeAttribute("src");
  slot.audio.load();
  slot.audio.remove();
  if (slot.url) URL.revokeObjectURL(slot.url);
  slot.url = undefined;
}
function report(
  tabId: number,
  slot: Slot,
  event: "ended" | "error",
  error?: string,
) {
  clear(slot);
  void chrome.runtime
    .sendMessage({
      target: "worker",
      type: "AUDIO_EVENT",
      tabId,
      token: slot.token,
      event,
      error,
    })
    .catch(() => {});
}
async function handle(message: AudioRequest) {
  const { tabId, token, serial, command } = message;
  let slot = slots.get(tabId);
  if (slot && serial <= slot.serial) return;
  if (!slot) {
    slot = { serial, token, audio: new Audio(), lastSync: Date.now() };
    slots.set(tabId, slot);
  }
  slot.serial = serial;
  slot.lastSync = Date.now();
  if (command.type === "STOP") {
    clear(slot);
    slot.token = token;
    return;
  }
  if (command.type === "PREPARE") {
    clear(slot);
    slot.token = token;
    const meta = await (await database()).get("audioFiles", command.fileId);
    if (!meta || !(await verifyFile(meta)))
      throw new Error(
        "MP3 отсутствует или повреждён. Загрузите файл повторно.",
      );
    const file = await audioFiles.read(command.fileId);
    if (slot.serial !== serial) return;
    const current = slot;
    current.audio = new Audio();
    document.body.append(current.audio);
    current.url = URL.createObjectURL(file);
    current.audio.preload = "auto";
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => finish(new Error("MP3 не загрузился за 15 секунд")),
        15000,
      );
      const ready = () => finish();
      const failed = () =>
        finish(new Error("Браузер не может декодировать MP3"));
      function finish(error?: Error) {
        clearTimeout(timer);
        current.audio.removeEventListener("loadedmetadata", ready);
        current.audio.removeEventListener("error", failed);
        error ? reject(error) : resolve();
      }
      current.audio.addEventListener("loadedmetadata", ready, { once: true });
      current.audio.addEventListener("error", failed, { once: true });
      current.audio.src = current.url!;
      current.audio.load();
    });
    if (current.serial !== serial) return;
    if (!Number.isFinite(current.audio.duration) || current.audio.duration <= 0)
      throw new Error("Недопустимая длительность MP3");
    current.audio.onended = () => report(tabId, current, "ended");
    current.audio.onerror = () =>
      report(tabId, current, "error", "Ошибка воспроизведения MP3");
    return;
  }
  if (slot.token !== token || !slot.url)
    throw new Error("Аудиосессия потеряна");
  const audio = slot.audio;
  if (command.position >= audio.duration - 0.05) {
    report(tabId, slot, "ended");
    return;
  }
  audio.volume = command.volume;
  if (command.forceSeek || Math.abs(audio.currentTime - command.position) > 1.5)
    audio.currentTime = Math.max(0, command.position);
  if (command.playing && audio.paused) await audio.play();
  if (!command.playing) audio.pause();
}
chrome.runtime.onMessage.addListener(
  (message: AudioRequest, _sender, respond: (r: Response) => void) => {
    if (message?.target !== "offscreen") return;
    handle(message).then(
      () => respond({ ok: true, value: null }),
      (e) => {
        const slot = slots.get(message.tabId);
        if (slot && slot.serial === message.serial) clear(slot);
        respond({ ok: false, error: errorText(e) });
      },
    );
    return true;
  },
);
setInterval(() => {
  const liveTabs: number[] = [];
  for (const [tabId, slot] of slots) {
    if (slot.url && Date.now() - slot.lastSync > 20000)
      report(tabId, slot, "error", "Потеряно соединение с контроллером");
    if (slot.url) liveTabs.push(tabId);
  }
  // Runtime is the only extension API exposed in offscreen documents.
  void chrome.runtime
    .sendMessage({ target: "worker", type: "WATCHDOG", liveTabs })
    .catch(() => {
      for (const slot of slots.values()) clear(slot);
    });
}, 5000);
