import { trackIdFromUrl, type Track } from "../shared/types";
export function trackFromEmbed(code: string, duration: number): Track | null {
  const doc = new DOMParser().parseFromString(code, "text/html");
  // HTML treats iframe fallback markup as raw text, so parse that field once more.
  const iframe = doc.querySelector("iframe");
  const content = iframe
    ? new DOMParser().parseFromString(iframe.textContent ?? "", "text/html")
    : doc;
  const link = content.querySelector<HTMLAnchorElement>('a[href*="/track/"]');
  if (!link) return null;
  const url = new URL(
    link.getAttribute("href") ?? "",
    "https://music.yandex.ru",
  );
  const id = trackIdFromUrl(url.pathname),
    title = link.textContent?.trim();
  if (url.origin !== "https://music.yandex.ru" || !id || !title) return null;
  return {
    yandexTrackId: id,
    title,
    artist: [...content.querySelectorAll('a[href*="/artist/"]')]
      .map((x) => x.textContent?.trim())
      .filter(Boolean)
      .join(", "),
    duration,
  };
}
export async function resolveWaveTrack(
  menu: Element,
  duration: number,
): Promise<Track> {
  const find = (root: ParentNode, label: string) =>
    [...root.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
      (x) => x.textContent?.trim() === label,
    );
  const share = find(menu, "Поделиться");
  if (!share) throw new Error("Яндекс не предоставил ссылку на этот трек.");
  share.click();
  await until(() => find(document, "HTML-код"));
  find(document, "HTML-код")!.click();
  const code = await until(() =>
    [
      ...document.querySelectorAll<HTMLInputElement>(
        'input[class*="ShareIframeEditor_iframeCodeInput__"]',
      ),
    ].find((x) => x.value.includes("/track/")),
  );
  try {
    const track = trackFromEmbed(code.value, duration);
    if (!track) throw new Error("Не удалось определить ID трека.");
    return track;
  } finally {
    code
      .closest('[role="dialog"]')
      ?.querySelector<HTMLButtonElement>('button[aria-label="Закрыть"]')
      ?.click();
  }
}
async function until<T>(read: () => T | undefined | null): Promise<T> {
  const start = Date.now();
  while (Date.now() - start < 4000) {
    const value = read();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(
    "Не удалось прочитать ссылку Яндекса. Попробуйте открыть меню ещё раз.",
  );
}
