import "./search.css";
import { library } from "../../storage/track-mapping";
import { LocalFileProvider } from "../../providers/local-file-provider";
import {
  HitmoProvider,
  SoundCloudProvider,
  YouTubeSearchProvider,
  candidateScore,
} from "../../providers/external";
import type {
  Candidate,
  TrackProvider,
} from "../../providers/provider-interface";
import { request } from "../../shared/messaging";
import {
  errorText,
  sourcesFor,
  type SearchContext,
  type SourceSettings,
} from "../../shared/types";
import { requestedOrigins } from "../../shared/source-settings";
import { byId, element, duration } from "../dom";
const $ = byId;
const session = location.hash.slice(1);
let context: SearchContext,
  providers: TrackProvider[] = [];
let sources: SourceSettings;
let results: { candidate: Candidate; provider: TrackProvider }[] = [];
let selected: { candidate: Candidate; provider: TrackProvider } | undefined;
let local: LocalFileProvider | undefined;
let filter = "all",
  generation = 0,
  selectionVersion = 0,
  disposed = false,
  ready = false;
const audio = $<HTMLAudioElement>("preview-audio");
const post = (type: string) =>
  parent.postMessage(
    { channel: "local-versions", session, type },
    "https://music.yandex.ru",
  );
function notice(message: string, error = false) {
  $("notice").hidden = false;
  $("notice").textContent = message;
  $("notice").classList.toggle("error", error);
}
const attempt = (fn: () => Promise<void>) =>
  void fn().catch((e) => notice(errorText(e), true));
async function pauseOriginal() {
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      window.removeEventListener("message", receive);
      reject(
        new Error("Нет связи с плеером Яндекса. Откройте поиск повторно."),
      );
    }, 3000);
    const receive = (event: MessageEvent) => {
      if (
        event.source === parent &&
        event.origin === "https://music.yandex.ru" &&
        event.data?.channel === "local-versions" &&
        event.data.session === session &&
        event.data.type === "PREVIEW_READY"
      ) {
        clearTimeout(timer);
        window.removeEventListener("message", receive);
        resolve();
      }
    };
    window.addEventListener("message", receive);
    post("PREVIEW");
  });
  await request({ target: "worker", type: "PREVIEW_PAUSE", id: session });
}
function stopPreview() {
  audio.pause();
  audio.removeAttribute("src");
  audio.load();
  $("embed").replaceChildren();
  audio.hidden = true;
  $("preview-panel").hidden = true;
}
function updateSelection() {
  const c = selected?.candidate;
  $("selection").textContent = !c
    ? "Прослушайте вариант и выберите подходящую запись."
    : c.downloadable
      ? `${c.source} · ${c.title} · ${duration(c.duration)}. Подтвердите, если запись подходит.`
      : "Можно прослушать в сервисе. Для замены выберите MP3 этой версии ниже.";
  $<HTMLButtonElement>("confirm").disabled = !c?.downloadable || !ready;
}
function render() {
  const list = $("results");
  list.replaceChildren();
  const entries = [...results]
    .filter((x) => filter === "all" || x.provider.id === filter)
    .sort(
      (a, b) =>
        candidateScore(b.candidate, context.track) -
        candidateScore(a.candidate, context.track),
    );
  for (const entry of entries) {
    const c = entry.candidate;
    const row = element("div", undefined, "result");
    row.classList.toggle(
      "selected",
      selected?.candidate.id === c.id &&
        selected.provider.id === entry.provider.id,
    );
    const icon = element(
      "span",
      entry.provider.id === "hitmo"
        ? "H"
        : entry.provider.id === "soundcloud"
          ? "SC"
          : "▶",
      "source-icon " + entry.provider.id,
    );
    const text = element("div");
    text.append(
      element("strong", c.title),
      element("div", c.artist || "Исполнитель не указан", "artist"),
    );
    const meta = element("div", undefined, "meta");
    meta.append(
      element("span", c.source),
      element("span", duration(c.duration)),
    );
    if (c.markers.length)
      meta.append(element("span", c.markers.join(" · "), "marker"));
    text.append(meta);
    const play = element("button", "▶", "play-button");
    play.type = "button";
    play.setAttribute("aria-label", `Слушать ${c.title} · ${c.source}`);
    play.onclick = () => attempt(() => preview(entry));
    row.append(icon, text, play);
    list.append(row);
  }
  if (!entries.length)
    list.append(
      element(
        "p",
        generation
          ? "Здесь появятся найденные версии. Можно изменить запрос или выбрать свой MP3."
          : "Поиск подходящих версий…",
        "empty",
      ),
    );
}
async function preview(entry: {
  candidate: Candidate;
  provider: TrackProvider;
}) {
  const version = ++selectionVersion;
  stopPreview();
  selected = entry;
  ready = false;
  render();
  updateSelection();
  await pauseOriginal();
  if (version !== selectionVersion || disposed) return;
  const c = entry.candidate;
  $("preview-title").textContent = c.title;
  $("preview-source").textContent = c.source + " · " + c.artist;
  $("preview-panel").hidden = false;
  const link = $<HTMLAnchorElement>("open-source");
  link.hidden = !c.pageUrl;
  if (c.pageUrl) link.href = c.pageUrl;
  if (entry.provider.id === "hitmo" || entry.provider.id === "local") {
    const src = await entry.provider.getPreview(c.id);
    if (version !== selectionVersion || disposed) return;
    audio.src = src;
    audio.hidden = false;
    await audio.play();
    if (version !== selectionVersion || disposed) return;
    ready = true;
  } else {
    const iframe = element("iframe");
    iframe.allow = "autoplay; encrypted-media; picture-in-picture";
    iframe.title = `Плеер ${c.source}`;
    iframe.referrerPolicy = "strict-origin-when-cross-origin";
    iframe.src =
      entry.provider.id === "soundcloud"
        ? "https://w.soundcloud.com/player/?url=" +
          encodeURIComponent(c.pageUrl!) +
          "&auto_play=true&hide_related=true&show_comments=false&color=%23f0dc39"
        : "https://www.youtube.com/embed/" +
          encodeURIComponent(c.id) +
          "?autoplay=1&rel=0";
    $("embed").append(iframe);
    ready = true;
  }
  $("preview-panel").scrollIntoView({ block: "nearest" });
  updateSelection();
}
async function choose(file: File) {
  const version = ++selectionVersion;
  stopPreview();
  ready = false;
  updateSelection();
  const next = new LocalFileProvider();
  const candidate = await next.choose(file, context.track);
  if (version !== selectionVersion || disposed) {
    next.dispose();
    return;
  }
  local?.dispose();
  local = next;
  selected = { candidate, provider: next };
  await pauseOriginal();
  if (version !== selectionVersion || disposed) return;
  $("preview-title").textContent = file.name;
  $("preview-source").textContent = "Ваш MP3 · " + duration(candidate.duration);
  $("preview-panel").hidden = false;
  $("open-source").hidden = true;
  audio.src = await next.getPreview(candidate.id);
  audio.hidden = false;
  ready = true;
  updateSelection();
  $("preview-panel").scrollIntoView({ block: "nearest" });
}
async function search(askPermission = false) {
  const version = ++generation;
  const origins = requestedOrigins(sources);
  if (
    askPermission &&
    origins.length &&
    !(await chrome.permissions.request({ origins }))
  )
    throw new Error("Разрешите доступ к источникам в настройках расширения.");
  const available: TrackProvider[] = [];
  for (const provider of providers) {
    const origins =
      provider.id === "hitmo"
        ? [new URL(sources.hitmo.baseUrl).origin + "/*"]
        : provider.id === "soundcloud"
          ? ["https://soundcloud.com/*"]
          : ["https://www.youtube.com/*"];
    if (await chrome.permissions.contains({ origins }))
      available.push(provider);
  }
  if (!available.length) {
    $("search-status").textContent =
      "Включите источники в поп-апе расширения или нажмите поиск, чтобы разрешить доступ.";
    render();
    return;
  }
  results = [];
  $("search-status").textContent =
    "Ищем в " +
    available
      .map((x) =>
        x.id === "youtube"
          ? "YouTube"
          : x.id === "soundcloud"
            ? "SoundCloud"
            : "Hitmo",
      )
      .join(", ") +
    "…";
  render();
  const reports: string[] = [];
  const query = $<HTMLInputElement>("query").value.trim();
  $<HTMLButtonElement>("search").disabled = true;
  try {
    await Promise.all(
      available.map(async (provider) => {
        try {
          const candidates = await provider.searchTrack(
            "",
            query,
            context.track,
          );
          if (version !== generation || disposed) return;
          results.push(
            ...candidates.map((candidate) => ({ candidate, provider })),
          );
          reports.push(
            `${provider.id === "youtube" ? "YouTube" : provider.id === "soundcloud" ? "SoundCloud" : "Hitmo"}: ${candidates.length}`,
          );
          render();
        } catch (error) {
          reports.push(`${provider.id}: ${errorText(error)}`);
        }
        if (version === generation && !disposed)
          $("search-status").textContent = reports.join(" · ");
      }),
    );
  } finally {
    if (version === generation && !disposed)
      $<HTMLButtonElement>("search").disabled = false;
  }
}
$("search-form").addEventListener("submit", (event) => {
  event.preventDefault();
  attempt(() => search(true));
});
$("sources").addEventListener("click", (event) => {
  const target =
    event.target instanceof Element
      ? event.target.closest<HTMLButtonElement>("button[data-source]")
      : null;
  if (!target) return;
  filter = target.dataset.source!;
  document
    .querySelectorAll("[data-source]")
    .forEach((x) => x.classList.toggle("active", x === target));
  render();
});
$<HTMLInputElement>("mp3").onchange = () =>
  attempt(async () => {
    const file = $<HTMLInputElement>("mp3").files?.[0];
    if (file) await choose(file);
  });
$("confirm").onclick = () =>
  attempt(async () => {
    if (!selected || !ready) return;
    const version = selectionVersion;
    const choice = selected;
    $<HTMLButtonElement>("confirm").disabled = true;
    notice("Сохраняем выбранную версию…");
    try {
      const file = await choice.provider.getDownloadableAudio(
        choice.candidate.id,
      );
      if (version !== selectionVersion || disposed) return;
      if (choice.provider.id !== "local") {
        const validation = new LocalFileProvider();
        try {
          const c = await validation.choose(file, context.track);
          await library.add(context.track, file, c.duration);
        } finally {
          validation.dispose();
        }
      } else await library.add(context.track, file, choice.candidate.duration);
      stopPreview();
      await request({ target: "worker", type: "CHANGED" });
      notice(
        "Замена сохранена. Она включится при воспроизведении этого трека.",
      );
      $("selection").textContent = "Версия сохранена на вашем устройстве.";
      $("confirm").hidden = true;
      $("done").hidden = false;
    } catch (error) {
      $<HTMLButtonElement>("confirm").disabled = false;
      throw error;
    }
  });
const close = () => {
  stopPreview();
  post("CLOSE");
};
$("close").onclick = close;
$("done").onclick = close;
$("stop-preview").onclick = () => {
  stopPreview();
  ready = false;
  updateSelection();
};
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    event.preventDefault();
    close();
  }
});
audio.onerror = () => {
  ready = false;
  updateSelection();
  notice(
    "Эта версия не воспроизводится. Попробуйте другой вариант или откройте его в сервисе.",
    true,
  );
};
window.addEventListener("pagehide", () => {
  disposed = true;
  generation++;
  selectionVersion++;
  stopPreview();
  local?.dispose();
  providers.forEach((x) => x.dispose());
});
attempt(async () => {
  context = await request<SearchContext>({
    target: "worker",
    type: "SEARCH_CONTEXT",
    id: session,
  });
  $("original").textContent =
    context.track.artist + " — " + context.track.title;
  $<HTMLInputElement>("query").value =
    context.track.artist + " " + context.track.title;
  sources = sourcesFor(await library.settings());
  providers = [
    ...(sources.hitmo.enabled
      ? [new HitmoProvider(sources.hitmo.baseUrl)]
      : []),
    ...(sources.soundcloud.enabled ? [new SoundCloudProvider()] : []),
    ...(sources.youtube.enabled ? [new YouTubeSearchProvider()] : []),
  ];
  if (await library.find(context.track.yandexTrackId))
    notice("Для этого трека уже есть замена. Можно выбрать другую версию.");
  await search();
});
