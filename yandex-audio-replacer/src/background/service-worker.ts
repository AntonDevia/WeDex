import { library } from "../storage/track-mapping";
import { SyncController } from "../audio/sync-controller";
import { acquireMute, ownsMute, recoverMutes, releaseMute } from "./mute-lease";
import { inspectMainMedia } from "../bridge/yandex-player-bridge";
import {
  errorText,
  isSnapshot,
  isTrack,
  type AudioCommand,
  type AudioRequest,
  type Diagnostic,
  type Response,
  type WorkerRequest,
  type SearchContext,
} from "../shared/types";
import { log, setLogging } from "../shared/log";

const offscreenUrl = "src/audio/offscreen.html";
let creating: Promise<void> | null = null;
const controllers = new Map<number, SyncController>();
const serials = new Map<number, number>();
const documents = new Map<number, string>();
async function closeOffscreen() {
  if (await chrome.offscreen.hasDocument())
    await chrome.offscreen.closeDocument();
}
async function ensureOffscreen() {
  if (await chrome.offscreen.hasDocument()) return;
  if (!creating)
    creating = chrome.offscreen
      .createDocument({
        url: offscreenUrl,
        reasons: [chrome.offscreen.Reason.AUDIO_PLAYBACK],
        justification:
          "Воспроизведение выбранных пользователем локальных MP3 независимо от заглушённой вкладки.",
      })
      .finally(() => {
        creating = null;
      });
  await creating;
}
async function audio(tabId: number, token: string, command: AudioCommand) {
  if (command.type === "STOP" && !(await chrome.offscreen.hasDocument()))
    return;
  await ensureOffscreen();
  const serial = (serials.get(tabId) ?? 0) + 1;
  serials.set(tabId, serial);
  const message: AudioRequest = {
    target: "offscreen",
    tabId,
    token,
    serial,
    command,
  };
  try {
    const result: Response | undefined =
      await chrome.runtime.sendMessage(message);
    if (!result?.ok)
      throw new Error(
        result && !result.ok ? result.error : "Offscreen не ответил",
      );
  } catch (e) {
    if (command.type === "STOP") {
      // One offscreen document hosts all tabs. Closing it is the fail-safe for a
      // broken stop channel; other controllers recover on their next snapshot.
      await closeOffscreen();
      return;
    }
    throw e;
  }
}
function controller(tabId: number) {
  let current = controllers.get(tabId);
  if (!current) {
    current = new SyncController({
      settings: () => library.settings(),
      mapping: (id) => library.find(id),
      audio: (token, command) => audio(tabId, token, command),
      acquireMute: () => acquireMute(tabId),
      releaseMute: () => releaseMute(tabId),
      ownsMute: () => ownsMute(tabId),
    });
    controllers.set(tabId, current);
  }
  return current;
}
// Restart reconciliation completes before any new audio command. Memory is not a
// durable source of truth in MV3. Never resume stale offscreen playback blindly.
const ready = closeOffscreen().then(recoverMutes);
ready.catch((e) => log("recovery-error", errorText(e)));
const isExtensionPage = (sender: chrome.runtime.MessageSender) =>
  !!sender.url?.startsWith(chrome.runtime.getURL(""));
async function handle(
  message: WorkerRequest,
  sender: chrome.runtime.MessageSender,
) {
  await ready;
  if (message.type === "SNAPSHOT") {
    const tabId = sender.tab?.id;
    if (
      tabId === undefined ||
      sender.frameId !== 0 ||
      !sender.url?.startsWith("https://music.yandex.ru/") ||
      !isSnapshot(message.snapshot)
    )
      throw new Error("Некорректный источник состояния");
    // Browser documentId prevents a late message from a document replaced by reload.
    const doc = sender.documentId ?? message.snapshot.document;
    const expected = documents.get(tabId);
    if (expected !== doc && sender.documentId) {
      // Reload can race the last message from an old document. Pin the ID reported
      // by Chrome for the current main frame, rather than trusting arrival order.
      const current = await chrome.scripting.executeScript({
        target: { tabId },
        func: () => true,
      });
      if (current[0]?.documentId !== doc) return { mapped: false };
    }
    documents.set(tabId, doc);
    await controller(tabId).accept({
      ...message.snapshot,
      document: doc,
      observedAt: Date.now(),
    });
    return {
      mapped:
        !!message.snapshot.track &&
        !!(await library.find(message.snapshot.track.yandexTrackId))?.enabled,
    };
  }
  if (message.type === "CREATE_SEARCH") {
    if (
      !sender.tab?.url?.startsWith("https://music.yandex.ru/") ||
      sender.frameId !== 0 ||
      !isTrack(message.track) ||
      sender.tab.id === undefined
    )
      throw new Error("Некорректный трек");
    const context: SearchContext = {
      id: crypto.randomUUID(),
      tabId: sender.tab.id,
      track: message.track,
      createdAt: Date.now(),
    };
    await navigator.locks.request("search-contexts", async () => {
      const stored = await chrome.storage.session.get("searchContexts");
      const contexts = (stored.searchContexts ?? {}) as Record<
        string,
        SearchContext
      >;
      for (const [id, item] of Object.entries(contexts))
        if (Date.now() - item.createdAt > 3600000) delete contexts[id];
      contexts[context.id] = context;
      await chrome.storage.session.set({ searchContexts: contexts });
    });
    return context.id;
  }
  if (message.type === "WATCHDOG" || message.type === "AUDIO_EVENT") {
    if (sender.url !== chrome.runtime.getURL(offscreenUrl))
      throw new Error("Некорректный отправитель аудио");
    if (message.type === "AUDIO_EVENT")
      await controllers
        .get(message.tabId)
        ?.audioEvent(message.token, message.event, message.error);
    else
      await Promise.all(
        [...controllers.values()].map((c) => c.checkConnection()),
      );
    return null;
  }
  if (
    message.type === "PREVIEW_END" &&
    sender.frameId === 0 &&
    sender.tab?.url?.startsWith("https://music.yandex.ru/")
  ) {
    const stored = await chrome.storage.session.get("searchContexts");
    const context = (
      stored.searchContexts as Record<string, SearchContext> | undefined
    )?.[message.id];
    if (context && context.tabId === sender.tab.id)
      await controllers.get(context.tabId)?.refresh();
    return null;
  }
  if (!isExtensionPage(sender))
    throw new Error("Действие доступно только в интерфейсе расширения");
  if (
    message.type === "SEARCH_CONTEXT" ||
    message.type === "PREVIEW_PAUSE" ||
    message.type === "PREVIEW_END"
  ) {
    const stored = await chrome.storage.session.get("searchContexts");
    const context = (
      stored.searchContexts as Record<string, SearchContext> | undefined
    )?.[message.id];
    if (
      !context ||
      Date.now() - context.createdAt > 3600000 ||
      (sender.tab?.id !== undefined && sender.tab.id !== context.tabId)
    )
      throw new Error("Откройте поиск заново из меню трека.");
    if (message.type === "PREVIEW_PAUSE") {
      await controllers.get(context.tabId)?.stop();
      return null;
    }
    if (message.type === "PREVIEW_END") {
      await controllers.get(context.tabId)?.refresh();
      return null;
    }
    return context;
  }
  if (message.type === "DIAGNOSTICS") {
    const result: Diagnostic[] = [];
    for (const [tabId, c] of controllers)
      if (c.snapshot)
        result.push({
          tabId,
          snapshot: c.snapshot,
          state: c.state,
          error: c.error,
        });
    return result;
  }
  if (message.type === "CHANGED") {
    setLogging((await library.settings()).logging);
    await Promise.all([...controllers.values()].map((c) => c.refresh()));
    void chrome.runtime
      .sendMessage({ target: "ui", type: "LIBRARY_CHANGED" })
      .catch(() => {});
    return null;
  }
  if (message.type === "STOP_ALL") {
    await Promise.all([...controllers.values()].map((c) => c.stop()));
    return null;
  }
  if (message.type === "MAIN_PROBE") {
    const tab = await chrome.tabs.get(message.tabId);
    if (!tab.url?.startsWith("https://music.yandex.ru/"))
      throw new Error("Выберите вкладку Яндекс Музыки");
    return chrome.scripting.executeScript({
      target: { tabId: message.tabId },
      world: "MAIN",
      func: inspectMainMedia,
    });
  }
  throw new Error("Неизвестное сообщение");
}
chrome.runtime.onMessage.addListener(
  (message: WorkerRequest, sender, respond: (result: Response) => void) => {
    if (message?.target !== "worker") return;
    handle(message, sender).then(
      (value) => respond({ ok: true, value }),
      (e) => respond({ ok: false, error: errorText(e) }),
    );
    return true;
  },
);
chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.status === "loading") {
    documents.delete(tabId);
    void ready
      .then(() => controllers.get(tabId)?.stop(undefined, false))
      .catch((e) => log("navigation-cleanup", errorText(e)));
  }
  if (
    change.mutedInfo &&
    !(
      change.mutedInfo.reason === "extension" &&
      change.mutedInfo.extensionId === chrome.runtime.id
    )
  ) {
    void ready
      .then(() => controllers.get(tabId)?.stop())
      .catch((e) => log("manual-mute", errorText(e)));
  }
});
chrome.tabs.onRemoved.addListener((tabId) => {
  void ready
    .then(async () => {
      await controllers.get(tabId)?.stop();
      controllers.delete(tabId);
      documents.delete(tabId);
      serials.delete(tabId);
    })
    .catch((e) => log("tab-cleanup", errorText(e)));
});
chrome.alarms.create("recover-audio", { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "recover-audio")
    void ready
      .then(async () => {
        for (const c of controllers.values()) await c.checkConnection();
        if (!(await chrome.offscreen.hasDocument())) await recoverMutes();
      })
      .catch((e) => log("watchdog", errorText(e)));
});
void library.settings().then((x) => setLogging(x.logging));
