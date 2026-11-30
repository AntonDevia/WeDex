import "./popup.css";
import { library } from "../../storage/track-mapping";
import { request } from "../../shared/messaging";
import {
  errorText,
  sourcesFor,
  type Diagnostic,
  type SourceSettings,
} from "../../shared/types";
import {
  normalizeHitmoBase,
  requestedOrigins,
} from "../../shared/source-settings";
import { byId, element } from "../dom";
const $ = byId;
const input = (id: string) => $<HTMLInputElement>(id);
function notice(text: string, error = false) {
  $("notice").hidden = false;
  $("notice").textContent = text;
  $("notice").classList.toggle("error", error);
}
const attempt = (fn: () => Promise<void>) =>
  void fn().catch((e) => notice(errorText(e), true));
function tab(libraryView: boolean) {
  $("sources-view").hidden = libraryView;
  $("library-view").hidden = !libraryView;
  $("library-tab").classList.toggle("active", libraryView);
  $("sources-tab").classList.toggle("active", !libraryView);
}
$("sources-tab").onclick = () => tab(false);
$("library-tab").onclick = () => tab(true);
async function changed() {
  await request({ target: "worker", type: "CHANGED" });
  await renderLibrary();
  await status();
}
input("enabled").onchange = () =>
  attempt(async () => {
    await library.setSettings({
      ...(await library.settings()),
      enabled: input("enabled").checked,
    });
    await changed();
  });
input("logging").onchange = () =>
  attempt(async () => {
    await library.setSettings({
      ...(await library.settings()),
      logging: input("logging").checked,
    });
    await changed();
  });
$("save-settings").onclick = () =>
  attempt(async () => {
    const sources: SourceSettings = {
      hitmo: {
        enabled: input("source-hitmo").checked,
        baseUrl: normalizeHitmoBase(input("hitmo-url").value),
      },
      soundcloud: { enabled: input("source-soundcloud").checked },
      youtube: { enabled: input("source-youtube").checked },
    };
    // Ask only for these exact user-selected origins, never for all optional sites.
    const origins = requestedOrigins(sources);
    if (origins.length && !(await chrome.permissions.request({ origins })))
      throw new Error("Доступ к выбранным источникам не предоставлен.");
    await library.setSettings({ ...(await library.settings()), sources });
    input("hitmo-url").value = sources.hitmo.baseUrl;
    notice("Настройки сохранены. Поиск откроется в меню трека.");
    await changed();
  });
$("soundcloud-login").onclick = () => {
  void chrome.tabs.create({ url: "https://soundcloud.com/" });
};
async function renderLibrary() {
  const [records, files] = await Promise.all([
    library.list(),
    library.fileList(),
  ]);
  $("count").textContent = String(records.length);
  const list = $("replacements");
  list.replaceChildren();
  const query = input("filter").value.toLowerCase();
  for (const record of records
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .filter((x) => `${x.title} ${x.artist}`.toLowerCase().includes(query))) {
    const row = element("div", undefined, "mapping"),
      head = element("div", undefined, "mapping-head"),
      toggle = element("input");
    toggle.type = "checkbox";
    toggle.checked = record.enabled;
    toggle.setAttribute("aria-label", `Подмена: ${record.title}`);
    toggle.onchange = () =>
      attempt(async () => {
        await library.toggle(record.id, toggle.checked);
        await changed();
      });
    const text = element("div"),
      file = files.find((x) => x.id === record.replacementFileId);
    text.append(
      element("strong", record.title),
      element("small", record.artist + " · " + (file?.name ?? "Добавьте MP3")),
    );
    head.append(toggle, text);
    row.append(head);
    const actions = element("div", undefined, "actions"),
      edit = element("button", "Изменить", "text-button"),
      remove = element("button", "Удалить", "text-button");
    edit.onclick = () => {
      if (row.querySelector(".edit")) return;
      const form = element("form", undefined, "edit");
      const id = element("input");
      id.value = record.yandexTrackId;
      id.setAttribute("aria-label", "ID трека");
      id.required = true;
      id.pattern = "[0-9]{1,20}";
      const title = element("input");
      title.value = record.title;
      title.required = true;
      title.setAttribute("aria-label", "Название");
      const artist = element("input");
      artist.value = record.artist;
      artist.setAttribute("aria-label", "Исполнитель");
      const save = element("button", "Сохранить", "secondary");
      save.type = "submit";
      form.append(id, title, artist, save);
      form.onsubmit = (event) => {
        event.preventDefault();
        attempt(async () => {
          await library.edit(record.id, {
            ...record,
            yandexTrackId: id.value.trim(),
            title: title.value.trim(),
            artist: artist.value.trim(),
          });
          await changed();
        });
      };
      row.append(form);
    };
    remove.onclick = () =>
      attempt(async () => {
        if (!confirm(`Удалить замену «${record.title}»?`)) return;
        await library.remove(record.id);
        await changed();
      });
    actions.append(edit, remove);
    row.append(actions);
    list.append(row);
  }
  if (!list.childElementCount)
    list.append(
      element(
        "p",
        records.length
          ? "Ничего не найдено."
          : "Здесь появятся ваши замены. Найдите версию через троеточие трека.",
        "empty",
      ),
    );
  $("usage").textContent =
    `${files.length} MP3 · ${(files.reduce((sum, x) => sum + x.size, 0) / 1048576).toFixed(2)} МБ на устройстве`;
}
input("filter").oninput = () => attempt(renderLibrary);
let backupBusy = false;
async function transfer(work: () => Promise<void>) {
  if (backupBusy) throw new Error("Дождитесь завершения переноса.");
  backupBusy = true;
  $<HTMLButtonElement>("export-backup").disabled = true;
  input("import-backup").disabled = true;
  try {
    await work();
  } finally {
    backupBusy = false;
    $<HTMLButtonElement>("export-backup").disabled = false;
    input("import-backup").disabled = false;
    input("import-backup").value = "";
  }
}
const backupProgress = (text: string) =>
  notice(text + "\nНе закрывайте поп-ап до завершения.");
$("export-backup").onclick = () =>
  attempt(() =>
    transfer(async () => {
      const picker = (
        window as Window & {
          showSaveFilePicker?: (options: {
            suggestedName: string;
            types: { description: string; accept: Record<string, string[]> }[];
          }) => Promise<FileSystemFileHandle>;
        }
      ).showSaveFilePicker;
      if (!picker)
        throw new Error(
          "Для прямой записи архива нужен Chrome с поддержкой выбора файла для сохранения.",
        );
      let handle: FileSystemFileHandle;
      try {
        handle = await picker.call(window, {
          suggestedName: `yandex-local-versions-${new Date().toISOString().slice(0, 10)}.zip`,
          types: [
            {
              description: "Полный архив ZIP",
              accept: { "application/zip": [".zip"] },
            },
          ],
        });
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") {
          notice("Экспорт отменён.");
          return;
        }
        throw error;
      }
      await library.exportBackupTo(
        await handle.createWritable(),
        backupProgress,
      );
      notice(
        "Полный архив готов. Перенесите ZIP на другое устройство и выберите «Импорт архива».",
      );
    }),
  );
input("import-backup").onchange = () =>
  attempt(() =>
    transfer(async () => {
      const file = input("import-backup").files?.[0];
      if (!file) return;
      const result = await library.importBackup(
        file,
        input("restore-settings").checked,
        backupProgress,
      );
      await loadSettings();
      await changed();
      notice(
        `Восстановлено замен: ${result.imported}, MP3: ${result.files}. Существующих сохранено: ${result.skipped}.` +
          (result.settingsRestored
            ? " Настройки восстановлены. Для поиска разрешите доступ к источникам кнопкой «Сохранить настройки»."
            : ""),
      );
    }),
  );
$("export").onclick = () =>
  attempt(async () => {
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(await library.exportMappings(), null, 2)], {
        type: "application/json",
      }),
    );
    const a = element("a");
    a.href = url;
    a.download = "yandex-local-versions.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
input("import-json").onchange = () =>
  attempt(async () => {
    const file = input("import-json").files?.[0];
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) throw new Error("JSON превышает 10 МБ.");
    const count = await library.importMappings(JSON.parse(await file.text()));
    notice(`Импортировано: ${count}. Добавьте MP3 через меню нужного трека.`);
    input("import-json").value = "";
    await changed();
  });
$("integrity").onclick = () =>
  attempt(async () => {
    const result = await library.integrity();
    const broken = result.filter((x) => !x.healthy);
    await library.collect();
    notice(
      broken.length
        ? "Нужно повторно добавить: " + broken.map((x) => x.name).join(", ")
        : `Проверено ${result.length} MP3. Файлы целы.`,
      !!broken.length,
    );
    await renderLibrary();
  });
async function status() {
  const list = await request<Diagnostic[]>({
    target: "worker",
    type: "DIAGNOSTICS",
  });
  const active = (
    await chrome.tabs.query({ active: true, currentWindow: true })
  )[0]?.id;
  const current =
    list.find((x) => x.tabId === active) ??
    [...list].sort((a, b) => b.snapshot.observedAt - a.snapshot.observedAt)[0];
  const labels = {
    IDLE: "Оригинальная версия",
    PREPARING: "Готовим локальную версию",
    REPLACING: "Играет локальная версия",
    PAUSED: "На паузе",
    RESTORING: "Возвращаем оригинал",
    ERROR: "Не удалось включить замену",
  };
  $("status").textContent = current?.snapshot.track
    ? `${current.snapshot.track.artist} — ${current.snapshot.track.title}\n${labels[current.state]}${current.error ? " · " + current.error : ""}`
    : "Яндекс Музыка · ожидание плеера";
  $("diagnostic-list").textContent =
    list
      .map(
        (x) =>
          `${x.snapshot.track?.artist ?? ""} — ${x.snapshot.track?.title ?? "ID недоступен"}\n${x.state} · ${x.snapshot.source} · ID ${x.snapshot.track?.yandexTrackId ?? "—"} · ${Math.floor(x.snapshot.position)} сек.\n${x.error ?? x.snapshot.warning ?? ""}`,
      )
      .join("\n\n") || "Нет подключённого плеера.";
}
$("refresh").onclick = () => attempt(status);
$("stop").onclick = () =>
  attempt(async () => {
    await request({ target: "worker", type: "STOP_ALL" });
    await status();
    notice("Подмена остановлена.");
  });
chrome.runtime.onMessage.addListener(
  (message: { target?: string; type?: string }) => {
    if (message.target === "ui" && message.type === "LIBRARY_CHANGED")
      attempt(async () => {
        await renderLibrary();
        await status();
      });
  },
);
async function loadSettings() {
  const settings = await library.settings(),
    sources = sourcesFor(settings);
  input("enabled").checked = settings.enabled;
  input("logging").checked = settings.logging;
  input("source-hitmo").checked = sources.hitmo.enabled;
  input("hitmo-url").value = sources.hitmo.baseUrl;
  input("source-soundcloud").checked = sources.soundcloud.enabled;
  input("source-youtube").checked = sources.youtube.enabled;
}
attempt(async () => {
  await loadSettings();
  await renderLibrary();
  await status();
});
