import {
  trackIdFromUrl,
  type PlayerSnapshot,
  type Track,
} from "../shared/types";
export const selectors = {
  mini: 'section[aria-labelledby="player-region"]',
  wave: 'section[aria-label="Плеер"]',
  seek: 'input[aria-label="Управление таймкодом"]',
  volume: 'input[aria-label="Управление громкостью"]',
  track: 'a[href*="/track/"]',
  artist: 'a[href^="/artist/"]',
  row: '[class*="CommonTrack_root__"]',
  queue: '[class*="PlayQueueNowPlayingBlock_root__"]',
  waveTitle: '[class*="VibePlayerbarTrackName_trackNameText__"]',
};
export const visible = (x: Element) =>
  x.getClientRects().length > 0 && getComputedStyle(x).visibility !== "hidden";
let waveProof: { track: Track; signature: string; position: number } | null =
  null;
const waveSignature = (root: Element) =>
  [
    root.querySelector(selectors.waveTitle)?.textContent?.trim(),
    root.querySelector('a[href^="/album/"]')?.getAttribute("href"),
    root.querySelector<HTMLInputElement>(selectors.seek)?.max,
  ].join("|");
export function rememberWaveTrack(track: Track) {
  const root = playerRoot();
  if (root?.matches(selectors.wave))
    waveProof = {
      track,
      signature: waveSignature(root),
      position: Number(
        root.querySelector<HTMLInputElement>(selectors.seek)?.value ?? 0,
      ),
    };
}
export function playerRoot(doc: Document = document): HTMLElement | null {
  return (
    [
      ...doc.querySelectorAll<HTMLElement>(
        `${selectors.mini},${selectors.wave}`,
      ),
    ].find(visible) ?? null
  );
}
export function trackFromContainer(
  container: Element,
  duration = 0,
): Track | null {
  const link = container.querySelector<HTMLAnchorElement>(selectors.track);
  const id = trackIdFromUrl(link?.getAttribute("href") ?? "");
  const title = link?.textContent?.trim();
  if (!id || !title) return null;
  return {
    yandexTrackId: id,
    title,
    artist: [...container.querySelectorAll(selectors.artist)]
      .map((x) => x.textContent?.trim())
      .filter(Boolean)
      .join(", "),
    duration,
  };
}
export function readPlayer(
  doc: Document,
  documentId: string,
  sequence: number,
): PlayerSnapshot {
  const root = playerRoot(doc);
  const seek = root?.querySelector<HTMLInputElement>(selectors.seek);
  const unavailable = (warning: string): PlayerSnapshot => ({
    document: documentId,
    sequence,
    track: null,
    playing: false,
    position: 0,
    volume: 1,
    source: "unavailable",
    observedAt: Date.now(),
    warning,
  });
  if (!root || !seek || seek.disabled)
    return unavailable("Плеер ещё не готов или DOM изменился.");
  const duration = Number(seek.max);
  const position = Number(seek.value);
  if (!Number.isFinite(position) || !Number.isFinite(duration) || duration <= 0)
    return unavailable("Нет достоверного таймкода.");
  let track = trackFromContainer(root, duration);
  let source: PlayerSnapshot["source"] = "mini";
  if (!track) {
    const queue = [...doc.querySelectorAll(selectors.queue)].find(visible);
    const queued = queue ? trackFromContainer(queue, duration) : null;
    const title = root.querySelector(selectors.waveTitle)?.textContent?.trim();
    // The source is specifically the NowPlaying block, never an arbitrary matching row.
    if (queued && queued.title === title) {
      track = queued;
      source = "wave-queue";
    }
    if (!track && waveProof) {
      if (
        waveProof.signature !== waveSignature(root) ||
        position + 2 < waveProof.position
      )
        waveProof = null;
      else {
        track = { ...waveProof.track, duration };
        source = "wave-link";
        waveProof.position = position;
      }
    }
  }
  if (!track)
    return unavailable(
      "На главном экране волны откройте очередь или перейдите в «Для вас и Тренды», сохранив воспроизведение.",
    );
  const pause = root.querySelector<HTMLButtonElement>(
    'button[aria-label="Пауза"]',
  );
  const play = root.querySelector<HTMLButtonElement>(
    'button[aria-label="Воспроизведение"]',
  );
  if (!pause && !play) return unavailable("Неизвестное состояние Play/Pause.");
  const volume = Number(
    root.querySelector<HTMLInputElement>(selectors.volume)?.value ?? 1,
  );
  const muted = !!root.querySelector('button[aria-label="Включить звук"]');
  return {
    document: documentId,
    sequence,
    track,
    source,
    playing: !!pause && !pause.disabled,
    position,
    volume: muted ? 0 : Math.max(0, Math.min(1, volume)),
    observedAt: Date.now(),
  };
}
export function observePlayer(callback: (snapshot: PlayerSnapshot) => void) {
  const id = crypto.randomUUID();
  let sequence = 0;
  let observed: HTMLElement | null = null;
  let scheduled = 0;
  const observer = new MutationObserver(() => schedule());
  const tick = () => {
    const root = playerRoot();
    if (root !== observed) {
      observer.disconnect();
      observed = root;
      if (root)
        observer.observe(root, {
          subtree: true,
          childList: true,
          attributes: true,
          attributeFilter: ["aria-label", "value", "max", "disabled", "href"],
        });
    }
    callback(readPlayer(document, id, ++sequence));
  };
  const schedule = () => {
    if (!scheduled)
      scheduled = window.setTimeout(() => {
        scheduled = 0;
        tick();
      }, 150);
  };
  const timer = window.setInterval(tick, 1000);
  const transition = (event: Event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (
      target?.closest(
        'button[aria-label="Следующая песня"],button[aria-label="Предыдущая песня"]',
      )
    )
      waveProof = null;
    if (event.type === "input" && target?.matches(selectors.seek) && waveProof)
      waveProof.position = Number((target as HTMLInputElement).value);
  };
  document.addEventListener("input", schedule, true);
  document.addEventListener("input", transition, true);
  document.addEventListener("click", transition, true);
  document.addEventListener("visibilitychange", schedule);
  window.addEventListener("pageshow", schedule);
  window.addEventListener("popstate", schedule);
  tick();
  return () => {
    clearInterval(timer);
    clearTimeout(scheduled);
    observer.disconnect();
    document.removeEventListener("input", schedule, true);
    document.removeEventListener("input", transition, true);
    document.removeEventListener("click", transition, true);
    document.removeEventListener("visibilitychange", schedule);
    window.removeEventListener("pageshow", schedule);
    window.removeEventListener("popstate", schedule);
  };
}
