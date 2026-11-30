import type { PlayerSnapshot } from "../shared/types";
import { selectors, trackFromContainer } from "./track-observer";
import { openSearchDialog } from "./search-dialog";
export function createMenuIntegration() {
  let snapshot: PlayerSnapshot | null = null;
  let closeSearch: (() => void) | undefined;
  document
    .querySelectorAll('[data-local-versions="controls"]')
    .forEach((x) => x.remove());
  function inject(menu: Element) {
    if (menu.querySelector('[data-local-versions="menu"]')) return;
    const owner = document.getElementById(
      menu.getAttribute("aria-labelledby") ?? "",
    );
    if (!owner?.matches('button[aria-label="Контекстное меню"]')) return;
    const row = owner.closest(selectors.row),
      current = owner.closest(
        `${selectors.mini},${selectors.wave},[class*="FullscreenPlayerDesktop_root__"]`,
      );
    if (!row && !current) return;
    const track = row ? trackFromContainer(row) : (snapshot?.track ?? null);
    if (row && !track) return;
    const template = [
      ...menu.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]'),
    ].find((x) => !x.hasAttribute("aria-haspopup"));
    if (!template) return;
    const group = document.createElement("div");
    group.dataset.localVersions = "menu-group";
    const divider = document.createElement("div");
    divider.setAttribute("role", "separator");
    divider.style.cssText =
      "height:1px;background:currentColor;opacity:.14;margin:7px 12px 5px";
    const button = template.cloneNode(false) as HTMLButtonElement;
    for (const name of [
      "id",
      "aria-label",
      "aria-haspopup",
      "aria-expanded",
      "aria-checked",
      "aria-describedby",
      "data-nested",
    ])
      button.removeAttribute(name);
    button.type = "button";
    button.dataset.localVersions = "menu";
    button.setAttribute("role", "menuitem");
    button.tabIndex = 0;
    button.style.color = "#f0db3a";
    const span = document.createElement("span");
    span.className = template.firstElementChild?.getAttribute("class") ?? "";
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("width", "20");
    svg.setAttribute("height", "20");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.7");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    svg.setAttribute(
      "class",
      template.querySelector("svg")?.getAttribute("class") ?? "",
    );
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", "M3 9v6m4-10v14m5-17v20m5-16v12m4-9v6");
    path.setAttribute("stroke-linecap", "round");
    svg.append(path);
    span.append(svg, document.createTextNode("Найти без цензуры"));
    button.append(span);
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const latest = row
        ? track
        : current
          ? (trackFromContainer(
              current,
              Number(
                current.querySelector<HTMLInputElement>(selectors.seek)?.max ??
                  0,
              ),
            ) ??
            snapshot?.track ??
            null)
          : null;
      closeSearch = openSearchDialog(latest, menu);
    });
    group.append(divider, button);
    template.parentElement!.append(group);
  }
  const click = (event: Event) => {
    if (
      event.target instanceof Element &&
      event.target.closest('button[aria-label="Контекстное меню"]')
    )
      setTimeout(
        () => document.querySelectorAll('[role="menu"]').forEach(inject),
        100,
      );
  };
  document.addEventListener("click", click, true);
  const observer = new MutationObserver((records) => {
    for (const record of records)
      for (const node of record.addedNodes)
        if (node instanceof Element) {
          if (node.matches('[role="menu"]')) inject(node);
          else node.querySelectorAll('[role="menu"]').forEach(inject);
        }
  });
  observer.observe(document.body, { subtree: true, childList: true });
  return {
    update(value: PlayerSnapshot, _mapped: boolean) {
      snapshot = value;
    },
    dispose() {
      observer.disconnect();
      document.removeEventListener("click", click, true);
      closeSearch?.();
      document
        .querySelectorAll('[data-local-versions="menu-group"]')
        .forEach((x) => x.remove());
    },
  };
}
