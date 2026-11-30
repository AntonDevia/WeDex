import {
  test,
  expect,
  chromium,
  type BrowserContext,
  type Page,
  type CDPSession,
} from "@playwright/test";
import { mkdtemp, readFile, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import type { Diagnostic, Response } from "../../src/shared/types";
const dist = resolve("dist");
const mp3 = resolve("tests/fixtures/replacement.mp3");
async function launch(profile: string, record = false) {
  const context = await chromium.launchPersistentContext(profile, {
    channel: "chromium",
    headless: true,
    args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`],
    viewport: { width: 1440, height: 1000 },
    ...(record
      ? {
          recordVideo: {
            dir: "test-results/videos",
            size: { width: 1280, height: 800 },
          },
        }
      : {}),
  });
  await context.route("https://music.yandex.ru/**", async (route) => {
    if (new URL(route.request().url()).pathname === "/fixture.wav") {
      const bytes = await readFile("tests/fixtures/original.wav");
      const range = route
        .request()
        .headers()
        .range?.match(/bytes=(\d+)-(\d*)/);
      if (range) {
        const start = Number(range[1]),
          end = range[2]
            ? Math.min(Number(range[2]), bytes.length - 1)
            : bytes.length - 1;
        await route.fulfill({
          body: bytes.subarray(start, end + 1),
          status: 206,
          contentType: "audio/wav",
          headers: {
            "Accept-Ranges": "bytes",
            "Content-Range": `bytes ${start}-${end}/${bytes.length}`,
          },
        });
      } else
        await route.fulfill({
          body: bytes,
          contentType: "audio/wav",
          headers: { "Accept-Ranges": "bytes" },
        });
    } else
      await route.fulfill({
        body: await readFile("tests/fixtures/player.html"),
        contentType: "text/html",
      });
  });
  const worker =
    context.serviceWorkers()[0] ??
    (await context.waitForEvent("serviceworker"));
  const id = worker.url().split("/")[2]!;
  const options = await context.newPage();
  await options.goto(`chrome-extension://${id}/src/ui/popup/index.html`);
  return { context, worker, options, id };
}
async function diagnostics(page: Page) {
  const result = await page.evaluate(
    async () =>
      (await chrome.runtime.sendMessage({
        target: "worker",
        type: "DIAGNOSTICS",
      })) as Response<Diagnostic[]>,
  );
  if (!result.ok) throw new Error(result.error);
  return result.value;
}
async function state(page: Page, tabId?: number) {
  const list = await diagnostics(page);
  return (tabId === undefined ? list[0] : list.find((x) => x.tabId === tabId))
    ?.state;
}
async function addFile(options: Page) {
  const page = await options.context().newPage();
  await page.goto("https://music.yandex.ru/fixture");
  await page
    .getByRole("button", { name: "Контекстное меню", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Найти без цензуры" }).click();
  const frame = page.frameLocator('iframe[title="Поиск версии без цензуры"]');
  await frame.locator("#mp3").setInputFiles(mp3);
  await expect(frame.locator("#confirm")).toBeEnabled();
  await frame.locator("#confirm").click();
  await expect(frame.locator("#notice")).toContainText("Замена сохранена");
  await frame.locator("#done").click();
  await page.close();
  await expect.poll(async () => (await diagnostics(options)).length).toBe(0);
}
async function muted(
  worker: ReturnType<BrowserContext["serviceWorkers"]>[number],
  tabId: number,
) {
  return worker.evaluate(
    async (id) => (await chrome.tabs.get(id)).mutedInfo?.muted,
    tabId,
  );
}
async function range(page: Page, id: string, value: string) {
  await page.locator("#" + id).evaluate((node, value) => {
    (node as HTMLInputElement).value = value;
    node.dispatchEvent(new Event("input", { bubbles: true }));
  }, value);
}
async function offscreenAudio(context: BrowserContext) {
  const cdp = await context.browser()!.newBrowserCDPSession();
  try {
    const { targetInfos } = await cdp.send("Target.getTargets");
    const target = targetInfos.find((x: { url: string }) =>
      x.url.includes("/src/audio/offscreen.html"),
    );
    if (!target) return [];
    const { sessionId } = await cdp.send("Target.attachToTarget", {
      targetId: target.targetId,
      flatten: false,
    });
    return await nestedEvaluate(
      cdp,
      sessionId,
      'JSON.stringify(Array.from(document.querySelectorAll("audio")).map(a=>({paused:a.paused,time:a.currentTime,volume:a.volume,duration:a.duration,ready:a.readyState})))',
    );
  } finally {
    await cdp.detach();
  }
}
async function nestedEvaluate(
  cdp: CDPSession,
  sessionId: string,
  expression: string,
): Promise<
  {
    paused: boolean;
    time: number;
    volume: number;
    duration: number;
    ready: number;
  }[]
> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cdp.off("Target.receivedMessageFromTarget", receive);
      reject(new Error("Offscreen inspection timed out"));
    }, 5000);
    const receive = (event: { sessionId: string; message: string }) => {
      if (event.sessionId !== sessionId) return;
      const result = JSON.parse(event.message);
      if (result.id !== 71) return;
      clearTimeout(timer);
      cdp.off("Target.receivedMessageFromTarget", receive);
      if (result.error) reject(new Error(result.error.message));
      else resolve(JSON.parse(result.result.result.value));
    };
    cdp.on("Target.receivedMessageFromTarget", receive);
    void cdp
      .send("Target.sendMessageToTarget", {
        sessionId,
        message: JSON.stringify({
          id: 71,
          method: "Runtime.evaluate",
          params: { expression, returnByValue: true },
        }),
      })
      .catch(reject);
  });
}
test("MV3 import → offscreen playback → controls → reload → manual mute → multiple tabs → error recovery", async () => {
  const profile = await mkdtemp(join(tmpdir(), "yandex-local-e2e-"));
  const { context, worker, options } = await launch(profile, true);
  let demo: Page | undefined;
  const errors: string[] = [];
  options.on("pageerror", (e) => errors.push(e.message));
  try {
    await addFile(options);
    const page = await context.newPage();
    demo = page;
    await page.goto("https://music.yandex.ru/fixture");
    const root = page.getByRole("region", { name: "Плеер", exact: true });
    await root
      .getByRole("button", { name: "Воспроизведение", exact: true })
      .click();
    await expect.poll(() => state(options)).toBe("REPLACING");
    const tabId = (await diagnostics(options))[0]!.tabId;
    expect(await muted(worker, tabId)).toBe(true);
    await expect
      .poll(async () => {
        const audio = await offscreenAudio(context);
        return audio.some((x) => !x.paused && x.ready >= 2 && x.time > 0);
      })
      .toBe(true);
    await page.screenshot({ path: "test-results/player-replacing.png" });
    // Seek and volume propagate into the independent offscreen Audio.
    await range(page, "seek", "8");
    await range(page, "volume", "0.2");
    await expect
      .poll(async () => {
        const a = (await offscreenAudio(context))[0];
        return (
          !!a && Math.abs(a.time - 8) < 3 && Math.abs(a.volume - 0.2) < 0.01
        );
      })
      .toBe(true);
    await root.getByRole("button", { name: "Пауза", exact: true }).click();
    await expect.poll(() => state(options)).toBe("PAUSED");
    expect(await muted(worker, tabId)).toBe(false);
    await root
      .getByRole("button", { name: "Воспроизведение", exact: true })
      .click();
    await expect.poll(() => state(options)).toBe("REPLACING");
    await page.locator("#spa").click();
    await expect.poll(() => state(options)).toBe("REPLACING");
    await root
      .getByRole("button", { name: "Следующая песня", exact: true })
      .click();
    await expect.poll(() => state(options)).toBe("IDLE");
    expect(await muted(worker, tabId)).toBe(false);
    await root
      .getByRole("button", { name: "Предыдущая песня", exact: true })
      .click();
    await expect.poll(() => state(options)).toBe("REPLACING");
    await page.reload();
    await expect.poll(() => muted(worker, tabId)).toBe(false);
    await page
      .getByRole("button", { name: "Воспроизведение", exact: true })
      .click();
    await expect.poll(() => state(options)).toBe("REPLACING");
    // A user-muted ordinary track remains muted when it transitions to a mapped ID.
    await page
      .getByRole("button", { name: "Следующая песня", exact: true })
      .click();
    await expect.poll(() => state(options)).toBe("IDLE");
    await worker.evaluate(async (id) => {
      await chrome.tabs.update(id, { muted: true });
    }, tabId); // Represents a distinct external mute owner below.
    // tabs.update from this worker labels it as this extension. Ownership helper is
    // unit-tested for reason=user; this test covers initial mute=true on acquire.
    await page
      .getByRole("button", { name: "Предыдущая песня", exact: true })
      .click();
    await expect.poll(() => state(options)).toBe("IDLE");
    expect(await muted(worker, tabId)).toBe(true);
    await worker.evaluate(async (id) => {
      await chrome.tabs.update(id, { muted: false });
    }, tabId);
    await page
      .getByRole("button", { name: "Следующая песня", exact: true })
      .click();
    await page
      .getByRole("button", { name: "Предыдущая песня", exact: true })
      .click();
    await expect.poll(() => state(options)).toBe("REPLACING");
    // Two tabs own independent mute leases and Audio elements.
    const second = await context.newPage();
    await second.goto("https://music.yandex.ru/fixture");
    await second
      .getByRole("button", { name: "Воспроизведение", exact: true })
      .click();
    await expect
      .poll(
        async () =>
          (await diagnostics(options)).filter((x) => x.state === "REPLACING")
            .length,
      )
      .toBe(2);
    await second.close();
    await expect.poll(async () => (await diagnostics(options)).length).toBe(1);
    expect(await muted(worker, tabId)).toBe(true);
    // Dynamic menu action is unique and bound to the current track.
    await page
      .getByRole("button", { name: "Контекстное меню", exact: true })
      .click();
    await expect(
      page.getByRole("menuitem", { name: "Найти без цензуры" }),
    ).toHaveCount(1);
    await page.getByRole("button", { name: "Пауза", exact: true }).click();
    await expect.poll(() => state(options)).toBe("PAUSED");
    // Remove the OPFS bytes, then resume: original is restored and failure visible.
    await options.evaluate(async () => {
      const dir = await (
        await navigator.storage.getDirectory()
      ).getDirectoryHandle("mp3");
      const keys = dir as FileSystemDirectoryHandle & {
        keys(): AsyncIterableIterator<string>;
      };
      for await (const key of keys.keys()) await dir.removeEntry(key);
    });
    await page
      .getByRole("button", { name: "Воспроизведение", exact: true })
      .click();
    await expect.poll(() => state(options)).toBe("ERROR");
    expect(await muted(worker, tabId)).toBe(false);
    await options.locator("footer details summary").click();
    await options.locator("#refresh").click();
    await expect(options.locator("#diagnostic-list")).toContainText(
      "повреждён",
    );
    await options.screenshot({
      path: "test-results/options-diagnostic.png",
      fullPage: true,
    });
    expect(errors).toEqual([]);
  } finally {
    await mkdir("artifacts", { recursive: true });
    const saving = demo
      ?.video()
      ?.saveAs("artifacts/local-replacement-demo.webm");
    await demo?.close();
    await saving;
    await context.close();
  }
});
test("local MP3 and mappings survive complete browser restart; metadata export/import and shorter replacement end", async () => {
  const profile = await mkdtemp(join(tmpdir(), "yandex-local-restart-"));
  let session = await launch(profile);
  try {
    await addFile(session.options);
    await session.options.screenshot({
      path: "test-results/options-library.png",
      fullPage: true,
    });
  } finally {
    await session.context.close();
  }
  session = await launch(profile);
  try {
    await expect(session.options.locator("#count")).toHaveText("1");
    const page = await session.context.newPage();
    await page.goto("https://music.yandex.ru/fixture");
    await page
      .getByRole("button", { name: "Воспроизведение", exact: true })
      .click();
    await expect.poll(() => state(session.options)).toBe("REPLACING");
    const tabId = (await diagnostics(session.options))[0]!.tabId;
    await range(page, "seek", "17");
    await expect
      .poll(() => state(session.options), { timeout: 10000 })
      .toBe("IDLE");
    expect(await muted(session.worker, tabId)).toBe(false);
    await session.options.locator("#library-tab").click();
    await session.options
      .getByText("Хранилище и резервная копия", { exact: true })
      .click();
    const downloadPromise = session.options.waitForEvent("download");
    await session.options.locator("#export").click();
    const download = await downloadPromise;
    const path = await download.path();
    expect(path).toBeTruthy();
    const json = JSON.parse(await readFile(path!, "utf8"));
    expect(json.replacements).toHaveLength(1);
    expect(json.replacements[0].yandexTrackId).toBe("1001");
    await session.options.locator("#enabled").uncheck();
    await expect.poll(() => state(session.options)).toBe("IDLE");
    await session.options.locator("#integrity").click();
    await expect(session.options.locator("#notice")).toContainText(
      "Файлы целы",
    );
  } finally {
    await session.context.close();
  }
});
test("AUDIO_PLAYBACK offscreen expires on long pause and is recreated on resume", async () => {
  test.setTimeout(75000);
  const profile = await mkdtemp(join(tmpdir(), "yandex-local-offscreen-"));
  const { context, worker, options } = await launch(profile);
  try {
    await addFile(options);
    const page = await context.newPage();
    await page.goto("https://music.yandex.ru/fixture");
    await page
      .getByRole("button", { name: "Воспроизведение", exact: true })
      .click();
    await expect.poll(() => state(options)).toBe("REPLACING");
    await page.getByRole("button", { name: "Пауза", exact: true }).click();
    await expect.poll(() => state(options)).toBe("PAUSED");
    await expect
      .poll(() => worker.evaluate(() => chrome.offscreen.hasDocument()), {
        timeout: 45000,
        intervals: [1000, 2000, 5000],
      })
      .toBe(false);
    await page
      .getByRole("button", { name: "Воспроизведение", exact: true })
      .click();
    await expect.poll(() => state(options)).toBe("REPLACING");
    expect(await worker.evaluate(() => chrome.offscreen.hasDocument())).toBe(
      true,
    );
  } finally {
    await context.close();
  }
});

test("compact popup and in-page search: native menu, three sources, preview pause, confirmation and cancel", async () => {
  const profile = await mkdtemp(join(tmpdir(), "yandex-local-search-"));
  const { context, options } = await launch(profile);
  const errors: string[] = [];
  context.on("page", (page) =>
    page.on("pageerror", (e) => errors.push(e.message)),
  );
  try {
    await options.setViewportSize({ width: 380, height: 600 });
    await expect(options.locator("#hitmo-url")).toHaveValue(
      "https://rus.hitmos.fm/",
    );
    await expect(options.locator("#save-settings")).toBeInViewport();
    await expect(options.locator("#source-youtube")).toBeInViewport();
    await options.screenshot({
      path: "artifacts/popup-settings.png",
      animations: "disabled",
    });
    // Test-only permission prompt stand-in; capture exact requested origins.
    await options.evaluate(() => {
      chrome.permissions.request = async (args) => {
        (window as unknown as { requested: unknown }).requested = args.origins;
        return true;
      };
    });
    await options
      .locator("#hitmo-url")
      .fill("https://mirror.example/search?q=test");
    await options.locator("#save-settings").click();
    await expect(options.locator("#notice")).toContainText(
      "Настройки сохранены",
    );
    expect(
      await options.evaluate(
        () => (window as unknown as { requested: string[] }).requested,
      ),
    ).toEqual([
      "https://mirror.example/*",
      "https://*.hitmos.fm/*",
      "https://soundcloud.com/*",
      "https://www.youtube.com/*",
    ]);
    await context.route("https://mirror.example/**", async (route) => {
      const audio = route.request().url().endsWith(".mp3");
      await route.fulfill({
        contentType: audio ? "audio/mpeg" : "text/html",
        headers: { "Access-Control-Allow-Origin": "*" },
        body: audio
          ? await readFile(mp3)
          : '<li class="tracks__item" data-musid="h1"><a class="track__info-l" href="/song/h1"><span class="track__title">Fixture One Original</span><span class="track__desc">Fixture Artist</span></a><span class="track__fulltime">0:18</span><a class="track__download-btn" href="/audio.mp3">Download</a></li>',
      });
    });
    await context.route("https://soundcloud.com/search/**", (route) =>
      route.fulfill({
        headers: { "Access-Control-Allow-Origin": "*" },
        contentType: "text/html",
        body: '<h2><a href="/fixture-artist/fixture-one">Fixture One SoundCloud</a></h2>',
      }),
    );
    await context.route("https://www.youtube.com/results?**", (route) =>
      route.fulfill({
        headers: { "Access-Control-Allow-Origin": "*" },
        contentType: "text/html",
        body: '<script>var ytInitialData = {"contents":[{"videoRenderer":{"videoId":"abcdefghijk","title":{"runs":[{"text":"Fixture One YouTube"}]},"ownerText":{"runs":[{"text":"Fixture Artist"}]},"lengthText":{"simpleText":"0:18"}}}]};</script>',
      }),
    );
    await context.route("https://w.soundcloud.com/**", (route) =>
      route.fulfill({
        body: "<p>SoundCloud widget fixture</p>",
        contentType: "text/html",
      }),
    );
    await context.route("https://www.youtube.com/embed/**", (route) =>
      route.fulfill({
        body: "<p>YouTube widget fixture</p>",
        contentType: "text/html",
      }),
    );
    const page = await context.newPage();
    await page.goto("https://music.yandex.ru/fixture");
    await expect(page.locator('[data-local-versions="controls"]')).toHaveCount(
      0,
    );
    await page
      .getByRole("button", { name: "Воспроизведение", exact: true })
      .click();
    await page
      .getByRole("button", { name: "Контекстное меню", exact: true })
      .click();
    const action = page.getByRole("menuitem", { name: "Найти без цензуры" });
    await expect(action).toHaveClass("fixture-menu-item");
    await expect(
      page.locator('[data-local-versions="menu-group"] [role="separator"]'),
    ).toHaveCount(1);
    const count = context.pages().length;
    await action.click();
    const locator = page.frameLocator(
      'iframe[title="Поиск версии без цензуры"]',
    );
    await expect(locator.locator("#original")).toHaveText(
      "Fixture Artist — Fixture One",
    );
    expect(context.pages()).toHaveLength(count);
    const frame = page
      .frames()
      .find((x) => x.url().includes("/src/ui/search/index.html"))!;
    await frame.evaluate(() => {
      chrome.permissions.contains = async () => true;
      chrome.permissions.request = async () => true;
    });
    await locator.getByRole("button", { name: "Начать поиск" }).click();
    await expect(locator.locator(".result")).toHaveCount(3);
    await page.screenshot({ path: "artifacts/search-dialog.png" });
    await locator
      .getByRole("button", {
        name: "Слушать Fixture One SoundCloud · SoundCloud",
      })
      .click();
    await expect(
      page.getByRole("button", { name: "Воспроизведение", exact: true }),
    ).toBeVisible();
    await expect(locator.locator("#embed iframe")).toHaveAttribute(
      "src",
      /w\.soundcloud\.com\/player/,
    );
    await expect(locator.locator("#confirm")).toBeDisabled();
    await locator
      .getByRole("button", {
        name: "Слушать Fixture One YouTube · YouTube Music",
      })
      .click();
    await expect(locator.locator("#embed iframe")).toHaveAttribute(
      "src",
      /youtube\.com\/embed\/abcdefghijk/,
    );
    await locator
      .getByRole("button", { name: "Слушать Fixture One Original · Hitmo" })
      .click();
    await expect(locator.locator("#confirm")).toBeEnabled();
    await expect
      .poll(() =>
        frame
          .locator("#preview-audio")
          .evaluate((a: HTMLAudioElement) => !a.paused && a.currentTime > 0),
      )
      .toBe(true);
    await page.screenshot({ path: "artifacts/search-preview.png" });
    await locator.locator("#confirm").click();
    await expect(locator.locator("#notice")).toContainText("Замена сохранена");
    await locator.locator("#done").click();
    await expect(
      page.locator('iframe[title="Поиск версии без цензуры"]'),
    ).toHaveCount(0);
    await expect.poll(() => state(options)).toBe("REPLACING");
    // Closing while previewing releases it and resumes the source/replacement.
    await page
      .getByRole("button", { name: "Контекстное меню", exact: true })
      .click();
    await action.click();
    await locator.locator("#mp3").setInputFiles(mp3);
    await expect(locator.locator("#confirm")).toBeEnabled();
    await locator.locator("#close").click();
    await expect.poll(() => state(options)).toBe("REPLACING");
    await page.setViewportSize({ width: 360, height: 600 });
    await page
      .getByRole("button", { name: "Контекстное меню", exact: true })
      .click();
    await action.click();
    await expect(locator.locator("#confirm")).toBeInViewport();
    await expect(locator.locator("#close")).toBeInViewport();
    await locator.locator("#close").click();
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});

test("wave menu resolves the exact native share ID and invalidates it on Next", async () => {
  const profile = await mkdtemp(join(tmpdir(), "yandex-local-wave-"));
  const { context, options } = await launch(profile);
  try {
    const page = await context.newPage();
    await page.goto("https://music.yandex.ru/fixture?wave");
    await page
      .getByRole("button", { name: "Контекстное меню", exact: true })
      .click();
    await page.getByRole("menuitem", { name: "Найти без цензуры" }).click();
    const frame = page.frameLocator('iframe[title="Поиск версии без цензуры"]');
    await expect(frame.locator("#original")).toHaveText(
      "Fixture Artist — Fixture One",
    );
    await expect
      .poll(async () => (await diagnostics(options))[0]?.snapshot.source)
      .toBe("wave-link");
    await frame.locator("#mp3").setInputFiles(mp3);
    await frame.locator("#confirm").click();
    await expect(frame.locator("#notice")).toContainText("Замена сохранена");
    await frame.locator("#done").click();
    await page
      .getByRole("button", { name: "Воспроизведение", exact: true })
      .click();
    await expect.poll(() => state(options)).toBe("REPLACING");
    await page
      .getByRole("button", { name: "Следующая песня", exact: true })
      .click();
    await expect.poll(() => state(options)).toBe("IDLE");
    expect((await diagnostics(options))[0]?.snapshot.track).toBeNull();
    await page
      .getByRole("button", { name: "Контекстное меню", exact: true })
      .click();
    await page.getByRole("menuitem", { name: "Найти без цензуры" }).click();
    await expect(frame.locator("#original")).toHaveText(
      "Fixture Artist — Fixture Two",
    );
  } finally {
    await context.close();
  }
});

test("complete ZIP migrates MP3, mappings and settings to a different browser profile without network or reimporting audio", async () => {
  const sourceProfile = await mkdtemp(join(tmpdir(), "yandex-backup-source-"));
  const targetProfile = await mkdtemp(join(tmpdir(), "yandex-backup-target-"));
  const source = await launch(sourceProfile);
  try {
    await addFile(source.options);
    await source.options.locator("#enabled").uncheck();
    await source.options
      .locator("#hitmo-url")
      .fill("https://changed-hitmo.example/");
    for (const id of ["source-hitmo", "source-soundcloud", "source-youtube"])
      await source.options.locator("#" + id).uncheck();
    await source.options.locator("#save-settings").click();
    await expect(source.options.locator("#notice")).toContainText(
      "Настройки сохранены",
    );
    await source.options.locator("#library-tab").click();
    // Stand in for the native Save dialog with a real OPFS writable stream.
    await source.options.evaluate(() => {
      (
        window as unknown as {
          showSaveFilePicker: () => Promise<FileSystemFileHandle>;
        }
      ).showSaveFilePicker = async () =>
        (await navigator.storage.getDirectory()).getFileHandle(
          "test-export.zip",
          { create: true },
        );
    });
    await source.options.locator("#export-backup").click();
    await expect(source.options.locator("#notice")).toContainText(
      "Полный архив готов",
    );
    const bytes = await source.options.evaluate(async () => {
      const root = await navigator.storage.getDirectory();
      const handle = await root.getFileHandle("test-export.zip");
      const file = await handle.getFile();
      const buffer = await file.arrayBuffer();
      return Array.from(new Uint8Array(buffer as ArrayBuffer));
    });
    await mkdir("artifacts", { recursive: true });
    await writeFile(
      "artifacts/full-backup-synthetic.zip",
      Uint8Array.from(bytes),
    );
    await source.options.evaluate(() => {
      (
        window as unknown as { showSaveFilePicker: () => Promise<never> }
      ).showSaveFilePicker = async () => {
        throw new DOMException("cancelled", "AbortError");
      };
    });
    await source.options.locator("#export-backup").click();
    await expect(source.options.locator("#notice")).toContainText(
      "Экспорт отменён",
    );
    // A failed streaming export must abort the temporary write, keeping the old ZIP intact.
    await source.options.evaluate(async () => {
      const root = await navigator.storage.getDirectory();
      (
        window as unknown as {
          showSaveFilePicker: () => Promise<FileSystemFileHandle>;
        }
      ).showSaveFilePicker = async () => root.getFileHandle("test-export.zip");
      const dir = (await root.getDirectoryHandle(
        "mp3",
      )) as FileSystemDirectoryHandle & {
        keys(): AsyncIterableIterator<string>;
      };
      for await (const name of dir.keys()) await dir.removeEntry(name);
    });
    await source.options.locator("#export-backup").click();
    await expect(source.options.locator("#notice")).toContainText(
      "MP3 отсутствует",
    );
    const intact = await source.options.evaluate(async () => {
      const handle = await (
        await navigator.storage.getDirectory()
      ).getFileHandle("test-export.zip");
      return Array.from(
        new Uint8Array(await (await handle.getFile()).arrayBuffer()),
      );
    });
    expect(intact).toEqual(bytes);
  } finally {
    await source.context.close();
  }
  // Source profile is closed: only the exported bytes cross the device boundary.
  let target = await launch(targetProfile);
  try {
    await target.context.route(/^https:\/\/(?!music\.yandex\.ru\/)/, (route) =>
      route.abort(),
    );
    await target.options.locator("#library-tab").click();
    await expect(target.options.locator("#count")).toHaveText("0");
    await target.options
      .locator("#import-backup")
      .setInputFiles("artifacts/full-backup-synthetic.zip");
    await expect(target.options.locator("#notice")).toContainText(
      "Восстановлено замен: 1, MP3: 1",
    );
    await expect(target.options.locator("#count")).toHaveText("1");
    await expect(target.options.locator("#enabled")).not.toBeChecked();
    await target.options.locator("#sources-tab").click();
    await expect(target.options.locator("#hitmo-url")).toHaveValue(
      "https://changed-hitmo.example/",
    );
    await expect(target.options.locator("#source-hitmo")).not.toBeChecked();
    await target.options.locator("#enabled").check();
    const page = await target.context.newPage();
    await page.goto("https://music.yandex.ru/fixture");
    await page
      .getByRole("button", { name: "Воспроизведение", exact: true })
      .click();
    await expect.poll(() => state(target.options)).toBe("REPLACING");
    await expect
      .poll(async () =>
        (await offscreenAudio(target.context)).some(
          (x) => !x.paused && x.time > 0,
        ),
      )
      .toBe(true);
    await target.options.locator("#library-tab").click();
    await target.options.setViewportSize({ width: 380, height: 600 });
    await target.options.screenshot({
      path: "artifacts/popup-full-backup.png",
      animations: "disabled",
    });
  } finally {
    await target.context.close();
  }
  target = await launch(targetProfile);
  try {
    const page = await target.context.newPage();
    await page.goto("https://music.yandex.ru/fixture");
    await page
      .getByRole("button", { name: "Воспроизведение", exact: true })
      .click();
    await expect.poll(() => state(target.options)).toBe("REPLACING");
    await target.options.locator("#library-tab").click();
    await target.options.locator("#restore-settings").uncheck();
    await target.options
      .locator("#import-backup")
      .setInputFiles("artifacts/full-backup-synthetic.zip");
    await expect(target.options.locator("#notice")).toContainText(
      "Существующих сохранено: 1",
    );
    await expect(target.options.locator("#count")).toHaveText("1");
  } finally {
    await target.context.close();
  }
});
