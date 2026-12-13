/**
 * The row renderer, the ⋯ menu, the inline rename and the delete confirmation.
 *
 * The two redraw gates and the row copy live in the host file; this module owns only the DOM. The
 * gates are checked in the old order — raw-snapshot gate first (it skips even the store's JSON.parse),
 * then the content signature (unchanged content means no repaint, so hover state and an in-flight
 * rename are never disturbed). `lastSig = ""` is the "force the next paint" signal every user action
 * and every event listener writes.
 *
 * Menu placement is engine math (`clMenuPos`): anchored under the ⋯ button, flipped above when it
 * would overflow, clamped to the viewport with an 8px margin.
 * @module services/ui/conv-list/rows
 */
import type { ConvListDeps, ConvListEl } from "./deps";
import { convListElOf, hasFn } from "./deps";
import type { ConvListState } from "./state";
import { CL_ICON_CHAT, CL_ICON_NEW } from "./styles";
import { CL_LS_META_KEY, CL_LS_SESSION_KEY, CL_NAME_MAX, clFmtAgo, clMenuPos, clPreviewOf, clRawSkip, clRenameCommit, clRowTitle, clSigSkip, clSigOf } from "../conv-list";

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;


/** The render port: one paint, the ⋯ menu and the rename/delete actions. */
export interface ConvListRows {
  render(force?: boolean): void;
  closeMenu(): void;
  openMenu(row: ConvListEl, item: Record<string, unknown>): void;
  startRename(row: ConvListEl, item: Record<string, unknown>): void;
  doDelete(item: Record<string, unknown>): void;
}

/** A record read for one list entry (the app's projection, unknown at this seam). */
function recOf(value: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const [k, v] of Object.entries(value)) out[k] = v;
  }
  return out;
}

/**
 * Build the rows renderer.
 * @param deps - the slice's platform surface.
 * @param state - the two gate mirrors, the rename flag and the open menu.
 * @param mount - the idempotent sidebar mount (the render may run before the nav exists).
 * @returns The render/actions port.
 */
export function createConvListRows(deps: ConvListDeps, state: ConvListState, mount: () => ConvListEl | null): ConvListRows {
  function closeMenu(): void {
    if (state.menuEl && state.menuEl.parentNode) state.menuEl.parentNode.removeChild(state.menuEl);
    state.menuEl = null;
  }

  function avatarNode(item: Record<string, unknown>): HTMLElement {
    const box = domSvc.el("span", { class: "conv-avatar" });
    if (item.charAvatar) box.appendChild(domSvc.el("img", { attrs: { src: String(item.charAvatar), alt: "" } }));
    else if (item.charIcon) box.appendChild(domSvc.text(String(item.charIcon)));
    else box.appendChild(domSvc.htmlTrusted(CL_ICON_CHAT, "icon:repository-table"));
    return box;
  }

  function render(force?: boolean): void {
    const el = mount();
    if (!el) return;
    // While hidden, do no work (zero cost in the background) — but the skeleton must exist first:
    // everything in the group (including the "new conversation" button) is built by render, and a
    // background reload returning to the foreground used to show a title-only group. 2026-10-09:
    // skip only when the skeleton already exists; the first frame always renders it.
    if (deps.hidden() && !force && el.querySelector(".conv-new")) return;
    if (!deps.appReady()) return;
    // E-D cheap gate: unchanged raw strings for both stores → skip even the JSON.parse.
    const raw = deps.storageGet(CL_LS_SESSION_KEY);
    const metaRaw = deps.storageGet(CL_LS_META_KEY);
    if (clRawSkip(Boolean(force), state.lastSig, el.childElementCount, raw, state.lastRaw, metaRaw, state.lastMetaRaw)) return;
    state.lastRaw = raw;
    state.lastMetaRaw = metaRaw;
    let list: unknown[];
    try {
      list = deps.appList() || [];
    } catch (e) {
      return;
    }
    const sig = clSigOf(list);
    if (clSigSkip(sig, state.lastSig, el.childElementCount)) return; // unchanged content → no repaint (keeps hover/rename)
    state.lastSig = sig;
    if (state.renaming || state.menuEl) return; // no repaint while renaming or with the menu open

    el.textContent = "";
    const nb = deps.make("button");
    nb.type = "button";
    nb.className = "sb-row conv-new";
    domSvc.setHtml(
      nb,
      domSvc.frag(domSvc.htmlTrusted(CL_ICON_NEW, "icon:repository-table"), domSvc.el("span", {}, deps.t("convList.new"))),
    );
    nb.addEventListener("click", () => {
      deps.appCreate("");
      state.lastSig = "";
      render();
    });
    el.appendChild(nb);

    if (!list.length) {
      const em = deps.make("div");
      em.className = "conv-empty";
      em.textContent = deps.t("convList.empty");
      el.appendChild(em);
      return;
    }

    list.forEach((rawItem) => {
      const c = recOf(rawItem);
      const row = deps.make("div");
      row.className = "conv-item" + (c.active ? " active" : "");
      row.dataset.conv = String(c.convId);
      row.title = clRowTitle(c);
      row.appendChild(avatarNode(c));
      const main = domSvc.el("span", { class: "conv-main" });
      const top = domSvc.el("span", { class: "conv-top" });
      top.appendChild(domSvc.el("span", { class: "conv-name" }, String(c.name == null ? "" : c.name)));
      if (c.running) top.appendChild(domSvc.el("span", { class: "conv-run", attrs: { title: deps.t("convList.running") } }));
      top.appendChild(domSvc.el("span", { class: "conv-time" }, String(clFmtAgo(c.updatedAt || c.createdAt, deps.now()))));
      main.appendChild(top);
      main.appendChild(domSvc.el("span", { class: "conv-prev" }, clPreviewOf(c.count, c.preview)));
      row.appendChild(main);
      row.appendChild(domSvc.el("button", { attrs: { type: "button", class: "conv-more", title: deps.t("convList.more") } }, "⋯"));
      row.addEventListener("click", (e) => {
        const target = e.target;
        const closest =
          target && typeof target === "object" && "closest" in target && typeof target.closest === "function"
            ? target.closest(".conv-more")
            : null;
        if (closest) return;
        if (row.querySelector(".conv-rename")) return;
        if (c.active) return;
        deps.appSwitch(c.convId);
        state.lastSig = "";
        render();
      });

      const more = row.querySelector(".conv-more");
      const moreEl = convListElOf(more);
      if (moreEl) {
        moreEl.addEventListener("click", (e) => {
          e.stopPropagation();
          openMenu(row, c);
        });
      }

      el.appendChild(row);
    });
  }

  function openMenu(row: ConvListEl, c: Record<string, unknown>): void {
    closeMenu();
    const menu = deps.make("div");
    menu.className = "conv-menu";
    const rn = deps.make("button");
    rn.type = "button";
    rn.textContent = deps.t("convList.rename");
    rn.addEventListener("click", () => {
      closeMenu();
      startRename(row, c);
    });
    const del = deps.make("button");
    del.type = "button";
    del.className = "danger";
    del.textContent = deps.t("convList.delete");
    del.addEventListener("click", () => {
      closeMenu();
      doDelete(c);
    });
    menu.appendChild(rn);
    menu.appendChild(del);
    const body = deps.body();
    if (body) body.appendChild(menu);
    state.menuEl = menu;
    // Anchor next to the ⋯ button; flip above when it would overflow the viewport (engine math).
    const moreEl = convListElOf(row.querySelector(".conv-more"));
    if (!moreEl) return;
    const r = moreEl.getBoundingClientRect();
    const mw = menu.offsetWidth;
    const mh = menu.offsetHeight;
    const pos = clMenuPos({ right: r.right, bottom: r.bottom, top: r.top }, mw, mh, deps.viewW(), deps.viewH());
    menu.style.left = pos.left + "px";
    menu.style.top = pos.top + "px";
    deps.setTimeout(() => {
      deps.onDocOnce("click", closeMenu);
      deps.onDoc("keydown", function escOnce(ev) {
        if (ev.key === "Escape") {
          closeMenu();
          deps.removeDocListener("keydown", escOnce);
        }
      });
    }, 0);
  }

  function startRename(row: ConvListEl, c: Record<string, unknown>): void {
    state.renaming = true;
    const nameEl = convListElOf(row.querySelector(".conv-name"));
    const input = deps.make("input");
    input.className = "conv-rename";
    input.value = c.name ? String(c.name) : "";
    input.maxLength = CL_NAME_MAX;
    if (!nameEl) return;
    nameEl.replaceWith(input);
    input.focus();
    if (input.select) input.select();
    let done = false;
    function commit(save: boolean): void {
      if (done) return;
      done = true;
      state.renaming = false;
      if (save) {
        // The engine decides: non-empty AND actually different, or null → repaint only.
        const v = clRenameCommit(c.name, input.value);
        if (v !== null) deps.appRename(c.convId, v);
      }
      state.lastSig = "";
      render();
    }
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        commit(true);
      } else if (e.key === "Escape") {
        e.preventDefault();
        commit(false);
      }
    });
    input.addEventListener("blur", () => {
      commit(true);
    });
    input.addEventListener("click", (e) => {
      e.stopPropagation();
    });
  }

  function doDelete(c: Record<string, unknown>): void {
    const fb = deps.feedback();
    const go = (): void => {
      deps.appDelete(c.convId);
      state.lastSig = "";
      render();
    };
    if (fb && hasFn(fb, "confirm")) {
      fb.confirm({
        title: deps.t("convList.deleteTitle"),
        message: c.count
          ? deps.t("convList.deleteMessageWithCount", { name: c.name, count: c.count })
          : deps.t("convList.deleteMessage", { name: c.name }),
        okText: deps.t("convList.delete"),
        cancelText: deps.t("common.cancel"),
        danger: true,
      }).then((ok) => {
        if (ok) go();
      });
    } else if (deps.confirmDialog(deps.t("convList.deleteShort", { name: c.name }))) {
      go();
    }
  }

  return { render: render, closeMenu: closeMenu, openMenu: openMenu, startRename: startRename, doDelete: doDelete };
}
