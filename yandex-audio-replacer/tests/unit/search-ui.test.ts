// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { trackFromEmbed } from "../../src/content/wave-track";
import {
  readPlayer,
  rememberWaveTrack,
} from "../../src/content/track-observer";
import { sourcesFor } from "../../src/shared/types";
import {
  normalizeHitmoBase,
  requestedOrigins,
} from "../../src/shared/source-settings";
describe("source configuration", () => {
  it("preserves compatibility with settings saved before source controls existed", () => {
    expect(sourcesFor({ enabled: false, logging: false }).hitmo.baseUrl).toBe(
      "https://rus.hitmos.fm/",
    );
  });
  it("normalizes a pasted Hitmo page link into a base origin", () => {
    expect(normalizeHitmoBase("https://mirror.example/search?q=song")).toBe(
      "https://mirror.example/",
    );
  });
  it("rejects unsafe protocols and embedded credentials", () => {
    expect(() => normalizeHitmoBase("http://mirror.example")).toThrow();
    expect(() =>
      normalizeHitmoBase("https://user:secret@mirror.example"),
    ).toThrow();
  });
  it("requests exact enabled source origins instead of blanket optional access", () => {
    const sources = sourcesFor({ enabled: true, logging: false });
    sources.hitmo.baseUrl = "https://mirror.example/";
    sources.soundcloud.enabled = false;
    sources.youtube.enabled = false;
    expect(requestedOrigins(sources)).toEqual([
      "https://mirror.example/*",
      "https://*.hitmos.fm/*",
    ]);
  });
});
describe("verified wave share link", () => {
  const code =
    '<iframe src="https://music.yandex.ru/iframe/album/8111460/track/55471241">Слушайте <a href="https://music.yandex.ru/album/8111460/track/55471241">Trust Nobody</a> — <a href="https://music.yandex.ru/artist/1420654">Hippie Sabotage</a></iframe>';
  it("reads exact ID and artist from the native embed field without a clipboard", () => {
    expect(trackFromEmbed(code, 225)).toMatchObject({
      yandexTrackId: "55471241",
      title: "Trust Nobody",
      artist: "Hippie Sabotage",
      duration: 225,
    });
  });
  it("does not accept an off-origin track URL", () => {
    expect(
      trackFromEmbed(
        code.replaceAll("https://music.yandex.ru", "https://evil.example"),
        225,
      ),
    ).toBeNull();
  });
  it("retains a verified wave identity only while the current metadata remains continuous", () => {
    vi.spyOn(Element.prototype, "getClientRects").mockReturnValue({
      length: 1,
    } as DOMRectList);
    document.body.innerHTML =
      '<section aria-label="Плеер"><a href="/album/8111460">Album</a><span class="VibePlayerbarTrackName_trackNameText__x">Trust Nobody</span><input aria-label="Управление таймкодом" max="225" value="10"><button aria-label="Пауза"></button></section>';
    rememberWaveTrack(trackFromEmbed(code, 225)!);
    expect(readPlayer(document, "doc", 1)).toMatchObject({
      source: "wave-link",
      track: { yandexTrackId: "55471241" },
    });
    document.querySelector("span")!.textContent = "Another Song";
    expect(readPlayer(document, "doc", 2).track).toBeNull();
  });
});
