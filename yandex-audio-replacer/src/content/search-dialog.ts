import { request } from "../shared/messaging";
import type { Track } from "../shared/types";
import {
  playerRoot,
  selectors,
  rememberWaveTrack,
  readPlayer,
} from "./track-observer";
import { resolveWaveTrack } from "./wave-track";
let closeCurrent: (() => void) | undefined;
export function openSearchDialog(track: Track | null, menu: Element) {
  closeCurrent?.();
  const focus = document.activeElement as HTMLElement | null;
  const host = document.createElement("div");
  host.dataset.localVersions = "dialog";
  const shadow = host.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent =
    "dialog{padding:0;border:1px solid #48484d;background:#202023;color:#eee;border-radius:18px;width:min(490px,calc(100vw - 28px));height:min(650px,calc(100dvh - 40px));max-height:calc(100dvh - 40px);box-shadow:0 28px 100px #0009;overflow:hidden}dialog::backdrop{background:#0007;backdrop-filter:blur(3px)}iframe{display:block;width:100%;height:100%;border:0}.loading{font:14px system-ui;padding:30px;line-height:1.6}.close{position:absolute;right:14px;top:12px;color:#aaa;background:none;border:0;font:24px system-ui;cursor:pointer}";
  const dialog = document.createElement("dialog");
  dialog.setAttribute("aria-label", "Найти без цензуры");
  const loading = document.createElement("div");
  loading.className = "loading";
  loading.textContent = "Определяем трек…";
  const closeButton = document.createElement("button");
  closeButton.className = "close";
  closeButton.textContent = "×";
  closeButton.setAttribute("aria-label", "Закрыть поиск");
  dialog.append(loading, closeButton);
  shadow.append(style, dialog);
  document.body.append(host);
  dialog.showModal();
  let iframe: HTMLIFrameElement | undefined,
    session = "",
    resume = false,
    closed = false,
    resolvedTrack: Track | null = track;
  const extensionOrigin = chrome.runtime.getURL("").replace(/\/$/, "");
  const send = (type: string) =>
    iframe?.contentWindow?.postMessage(
      { channel: "local-versions", session, type },
      extensionOrigin,
    );
  const finish = () => {
    if (closed) return;
    closed = true;
    window.removeEventListener("message", message);
    dialog.close();
    host.remove();
    if (session)
      void request({
        target: "worker",
        type: "PREVIEW_END",
        id: session,
      }).catch(() => {});
    const current = readPlayer(document, "dialog", 0);
    if (resume && current.track?.yandexTrackId === resolvedTrack?.yandexTrackId)
      playerRoot()
        ?.querySelector<HTMLButtonElement>(
          'button[aria-label="Воспроизведение"]',
        )
        ?.click();
    focus?.focus();
    if (closeCurrent === finish) closeCurrent = undefined;
  };
  const message = (event: MessageEvent) => {
    if (
      !iframe ||
      event.source !== iframe.contentWindow ||
      event.origin !== extensionOrigin ||
      event.data?.channel !== "local-versions" ||
      event.data.session !== session
    )
      return;
    if (event.data.type === "CLOSE") {
      finish();
      return;
    }
    if (event.data.type === "PREVIEW") {
      const pause = playerRoot()?.querySelector<HTMLButtonElement>(
        'button[aria-label="Пауза"]',
      );
      if (pause) {
        resume = true;
        pause.click();
      }
      setTimeout(() => send("PREVIEW_READY"), 180);
    }
  };
  window.addEventListener("message", message);
  closeButton.onclick = finish;
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    finish();
  });
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) {
      const r = dialog.getBoundingClientRect();
      if (
        event.clientX < r.left ||
        event.clientX > r.right ||
        event.clientY < r.top ||
        event.clientY > r.bottom
      )
        finish();
    }
  });
  closeCurrent = finish;
  void (async () => {
    try {
      if (!resolvedTrack) {
        const root = playerRoot();
        const before = root?.querySelector(selectors.waveTitle)?.textContent;
        resolvedTrack = await resolveWaveTrack(
          menu,
          Number(
            root?.querySelector<HTMLInputElement>(selectors.seek)?.max ?? 0,
          ),
        );
        if (root?.querySelector(selectors.waveTitle)?.textContent !== before)
          throw new Error("Трек изменился. Откройте поиск заново.");
        rememberWaveTrack(resolvedTrack);
      }
      if (closed) return;
      session = await request<string>({
        target: "worker",
        type: "CREATE_SEARCH",
        track: resolvedTrack,
      });
      if (closed) return;
      iframe = document.createElement("iframe");
      iframe.title = "Поиск версии без цензуры";
      iframe.allow = "autoplay";
      iframe.src =
        chrome.runtime.getURL("src/ui/search/index.html") + "#" + session;
      dialog.replaceChildren(iframe);
    } catch (error) {
      loading.textContent =
        error instanceof Error ? error.message : String(error);
    }
  })();
  return finish;
}
