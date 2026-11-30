// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { readPlayer } from "../../src/content/track-observer";
import {
  candidateScore,
  parseHitmo,
  parseSoundCloud,
  parseYouTube,
  parseTime,
} from "../../src/providers/external";
import { owned } from "../../src/background/mute-lease";
import { isSnapshot, trackIdFromUrl } from "../../src/shared/types";
describe("DOM adapter", () => {
  it("uses current player ID, not the album URL or another matching song", () => {
    vi.spyOn(Element.prototype, "getClientRects").mockReturnValue({
      length: 1,
    } as DOMRectList);
    document.body.innerHTML =
      '<a href="/album/1/track/999">Other</a><section aria-labelledby="player-region"><a href="/album/1/track/42">Song</a><a href="/artist/1">Artist</a><input aria-label="Управление таймкодом" max="200" value="12"><input aria-label="Управление громкостью" value="0.5"><button aria-label="Пауза"></button></section>';
    const state = readPlayer(document, "doc", 1);
    expect(state.track?.yandexTrackId).toBe("42");
    expect(state.position).toBe(12);
    expect(state.playing).toBe(true);
    expect(isSnapshot(state)).toBe(true);
  });
  it("fails open for the wave page when exact ID is unavailable", () => {
    vi.spyOn(Element.prototype, "getClientRects").mockReturnValue({
      length: 1,
    } as DOMRectList);
    document.body.innerHTML =
      '<section aria-label="Плеер"><div class="VibePlayerbarTrackName_trackNameText__x">Song</div><input aria-label="Управление таймкодом" max="200" value="12"><button aria-label="Пауза"></button></section>';
    expect(readPlayer(document, "doc", 1).track).toBeNull();
  });
});
describe("external parsers adapted from WeDex", () => {
  it("parses split Next Flight data and keeps download capability separate from playback", () => {
    const line =
      "a:" +
      JSON.stringify({
        tracks: [
          {
            id: 10,
            title: "Song Explicit",
            artist: "Artist",
            duration: 123,
            play: "https://plc1.hitmos.fm/song.mp3",
            download: "https://dwc1.hitmos.fm/song.mp3",
          },
          {
            id: 11,
            title: "Other",
            artist: "Artist",
            play: "https://plc1.hitmos.fm/other.mp3",
          },
        ],
      }) +
      "\n";
    const body = `<script>self.__next_f.push(${JSON.stringify([1, line.slice(0, 80)])});self.__next_f.push(${JSON.stringify([1, line.slice(80)])})</script>`;
    const results = parseHitmo(body, "https://rus.hitmos.fm/");
    expect(results).toHaveLength(2);
    expect(results[0]).toMatchObject({
      id: "10",
      duration: 123,
      downloadable: true,
    });
    expect(results[1]?.downloadable).toBe(false);
  });
  it("parses old markup and rejects off-domain/unsafe links", () => {
    const html =
      '<li class="tracks__item"><div class="track__title">Song</div><div class="track__desc">Artist</div><div class="track__fulltime">3:25</div><a class="track__download-btn" href="/get/song.mp3"></a></li>';
    expect(parseHitmo(html, "https://ru.hitmo-top.cc/")[0]).toMatchObject({
      duration: 205,
      downloadable: true,
    });
    expect(
      parseHitmo(
        html.replace("/get/song.mp3", "javascript:alert(1)"),
        "https://ru.hitmo-top.cc/",
      ),
    ).toHaveLength(0);
    expect(
      parseHitmo(
        html.replace('class="track__download-btn"', 'class="track__info-l"'),
        "https://ru.hitmo-top.cc/",
      )[0]?.downloadable,
    ).toBe(false);
  });
  it("reads public SoundCloud results without treating them as downloadable", () => {
    const results = parseSoundCloud(
      '<h2><a href="/user/song">Song</a></h2><h2><a href="https://evil.test/user/song">Bad</a></h2>',
    );
    expect(results).toHaveLength(1);
    expect(results[0]?.downloadable).toBe(false);
  });
  it("reads YouTube HTML metadata as data without executing JavaScript", () => {
    const row = {
      contents: [
        {
          videoRenderer: {
            videoId: "abcdefghijk",
            title: { runs: [{ text: "Song" }] },
            ownerText: { runs: [{ text: "Artist" }] },
            lengthText: { simpleText: "3:25" },
          },
        },
      ],
    };
    const results = parseYouTube(
      "var ytInitialData = " + JSON.stringify(row) + ";evil();",
    );
    expect(results[0]).toMatchObject({
      id: "abcdefghijk",
      duration: 205,
      downloadable: false,
    });
  });
  it("does not award a perfect score for title-only matches", () => {
    expect(
      candidateScore(
        {
          id: "1",
          source: "test",
          title: "Song",
          artist: "Other",
          duration: 0,
          format: "MP3",
          downloadable: true,
          markers: [],
        },
        { yandexTrackId: "1", title: "Song", artist: "Artist", duration: 200 },
      ),
    ).toBeLessThan(80);
  });
  it("supports Finnish duration punctuation observed on public YouTube search", () => {
    expect(parseTime("3.48")).toBe(228);
  });
});
describe("mute ownership and validation", () => {
  it("unmutes only its own lease", () => {
    expect(owned({ muted: true, reason: "user" }, "self")).toBe(false);
    expect(
      owned({ muted: true, reason: "extension", extensionId: "other" }, "self"),
    ).toBe(false);
    expect(
      owned({ muted: true, reason: "extension", extensionId: "self" }, "self"),
    ).toBe(true);
  });
  it("extracts track IDs with suffixes and rejects malformed state", () => {
    expect(trackIdFromUrl("/album/12/track/34?x=1")).toBe("34");
    expect(trackIdFromUrl("/album/12")).toBeNull();
    expect(isSnapshot({ track: null, position: NaN })).toBe(false);
  });
});
