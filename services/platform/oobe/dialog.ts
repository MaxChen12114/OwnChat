/**
 * The first-run wizard's DOM: the overlay, the header (progress / health / theme / language /
 * skip), the five pages (welcome → password → model key → sync → done) and the three step actions.
 *
 * The decisions are in services/platform/oobe.ts (`shouldShow`, `buildSteps`, `isComplete`,
 * `judgeHealth`, `judgePassword`, `planModelKey`, `syncValue`); this file builds the markup, routes
 * the buttons and shows whatever verdict the engine returned. Copy is addressed through the i18n
 * catalog (`T` / `TC`), never inline Chinese, except the two labels that were always mixed.
 *
 * The two legacy values keep their existing homes — the access token goes through authSvc
 * (localStorage `cfw_auth_token_v1`) and the sync switch writes `cfw_sync_enabled_v1` directly,
 * because that is what the live readers read. Wizard-only facts live in the native KV `host`
 * namespace resolved by deps.ts.
 * @module services/platform/oobe/dialog
 */
import { DEFAULT_MODEL_ENDPOINT, DEFAULT_MODEL_ID, buildSteps, isComplete, judgePassword, planModelKey, syncValue } from "../oobe.ts";
import type { Copy, OobeState } from "../oobe.ts";
import { OOBE_DONE_KEY, OOBE_MODEL_KEY, SYNC_ENABLED_KEY } from "../oobe.ts";
import { OOBE_STYLE_LINES } from "./styles.ts";
import { currentState, hostBase, probe } from "./state.ts";
import type { OobeWizardState } from "./state.ts";
import type { OobeDeps } from "./deps.ts";

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;

/** One labeled text field row (`{row, input, label}` is what the old `field()` returned). */
interface FieldRow {
  row: HTMLElement;
  input: HTMLInputElement;
  label: string;
}

/** The wizard's outward surface; the host wraps it into the frozen `oobeSvc`. */
export interface OobeWizard {
  /** Open (or refresh, when already open); the first paint waits for the copy catalog. */
  open(): void;
  close(): void;
  /** Reconcile every control with one state snapshot. */
  render(state: OobeState): void;
}

/** Build the dialog over the shared state. */
export function createOobeWizard(deps: OobeDeps, wiz: OobeWizardState): OobeWizard {
  // Catalog access (see tooling/l0/wiring/i18n.js). The engine answers synchronously once the
  // catalog has landed; `whenReady` defers the first paint in the rare case it has not. Copy keys
  // and their text live in public/locales/<lang>.json — never inline Chinese here.
  function T(key: string, params?: Record<string, unknown>): string {
    const i18n = deps.i18n;
    try {
      return i18n && typeof i18n.t === "function" ? String(i18n.t(key, params)) : key;
    } catch (e) {
      return key;
    }
  }
  function TC(copy: Copy | null | undefined): string {
    const i18n = deps.i18n;
    const fallback = copy && copy.key ? copy.key : "";
    try {
      return i18n && typeof i18n.tCopy === "function" ? String(i18n.tCopy(copy)) : fallback;
    } catch (e) {
      return fallback;
    }
  }
  function whenCopyReady(fn: () => void): void {
    try {
      const i18n = deps.i18n;
      if (i18n && typeof i18n.whenReady === "function") {
        i18n.whenReady(fn);
        return;
      }
    } catch (e) {
      /* fall through: paint with whatever the engine has */
    }
    fn();
  }

  function css(): void {
    if (document.getElementById("oo-style")) return;
    const style = document.createElement("style");
    style.id = "oo-style";
    style.textContent = OOBE_STYLE_LINES.join("");
    document.head.appendChild(style);
  }

  function el(tag: string, cls: string, text?: string): HTMLElement {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  /** The wizard's buttons are `<button type=button>`; one helper keeps the casts out. */
  function button(cls: string, text?: string): HTMLButtonElement {
    const node = document.createElement("button");
    node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function field(labelText: string, type: string, value: string, placeholder: string): FieldRow {
    const wrap = el("label", "ob-field");
    wrap.appendChild(el("span", "ob-field__label", labelText));
    const input = document.createElement("input");
    input.className = "dg-input";
    input.type = type;
    input.value = value || "";
    if (placeholder) input.placeholder = placeholder;
    wrap.appendChild(input);
    return { row: wrap, input: input, label: labelText };
  }

  function render(state: OobeState): void {
    wiz.cached = state;
    const dialog = wiz.dialog;
    if (!dialog) return;
    const healthEl = dialog.querySelector<HTMLElement>("#oo-health");
    if (healthEl) {
      const text =
        state.health === "ok"
          ? T("oobe.health.ok", { base: hostBase(deps) })
          : state.health === "down"
            ? T("oobe.health.down", { base: hostBase(deps) })
            : T("oobe.health.checking");
      healthEl.className = "ob__health" + (state.health === "ok" ? " ok" : state.health === "down" ? " down" : "");
      healthEl.textContent = text;
      healthEl.title = text;
    }
    const verify = dialog.querySelector<HTMLElement>("#oo-verify");
    if (verify) verify.textContent = state.hasToken ? T("oobe.next") : T("oobe.password.verify");
    const saveKey = dialog.querySelector<HTMLElement>("#oo-save-key");
    if (saveKey) saveKey.textContent = state.modelKeySaved ? T("oobe.next") : T("oobe.modelKey.save");
    const sync = dialog.querySelector<HTMLInputElement>("#oo-sync");
    if (sync) sync.checked = state.syncOn;
    const done = dialog.querySelector<HTMLButtonElement>("#oo-done");
    if (done) done.disabled = !isComplete(state);
    renderNav(state);
  }

  function say(step: string, text: string, cls: string): void {
    const dialog = wiz.dialog;
    if (!dialog) return;
    const box = dialog.querySelector<HTMLElement>('[data-msg="' + step + '"]');
    if (!box) return;
    box.className = "oo-msg" + (cls ? " " + cls : "");
    box.textContent = text || "";
  }

  function verifyPassword(input: HTMLInputElement, button: HTMLButtonElement): void {
    const host = deps.host;
    const value = String(input.value || "").trim();
    if (!value) {
      say("password", T("oobe.password.empty"), "err");
      return;
    }
    wiz.busy = true;
    button.disabled = true;
    say("password", T("oobe.password.checking"), "");
    if (!host) return;
    const base = hostBase(deps).replace(/\/+$/, "");
    host
      .rawFetch(base + "/api/unlock", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: value }),
      })
      .then(
        function (res) {
          const verdict = judgePassword(res.status);
          if (!verdict.ok) {
            say("password", TC(verdict.message), "err");
            return;
          }
          try {
            if (deps.auth && deps.auth.setToken) deps.auth.setToken(value);
          } catch (e) {
            /* the stored token is the fallback */
          }
          say("password", T("oobe.password.signedIn"), "ok");
          return host.refresh().then(function () {
            return probe(deps);
          }).then(function (health) {
            render(currentState(deps, health));
            if (wiz.dialog && wiz.currentPage === "password") go("modelKey");
          });
        },
        function (e: Error) {
          say("password", T("oobe.password.connectFailed", { error: (e && e.message) || e }), "err");
        },
      )
      .then(function () {
        wiz.busy = false;
        button.disabled = false;
      });
  }

  function useLocalPassword(input: HTMLInputElement, button: HTMLButtonElement): void {
    const tauri = deps.tauri;
    if (!tauri || typeof tauri.invoke !== "function") {
      say("password", T("oobe.password.localUnsupported"), "err");
      return;
    }
    wiz.busy = true;
    button.disabled = true;
    tauri.invoke("host_admin_password").then(
      function (value) {
        wiz.busy = false;
        button.disabled = false;
        if (typeof value === "string" && value) {
          input.value = value;
          say("password", T("oobe.password.localFilled"), "");
        } else {
          say("password", T("oobe.password.localMissing"), "err");
        }
      },
      function (e: Error) {
        wiz.busy = false;
        button.disabled = false;
        say("password", T("oobe.password.localFailed", { error: (e && e.message) || e }), "err");
      },
    );
  }

  function saveModelKey(fields: { endpoint: FieldRow; model: FieldRow; key: FieldRow }, button: HTMLButtonElement, state: OobeState | null): void {
    const plan = planModelKey({
      endpoint: fields.endpoint.input.value,
      model: fields.model.input.value,
      apiKey: fields.key.input.value,
    });
    if (!plan.ok) {
      say("modelKey", TC(plan.error), "err");
      return;
    }
    const providers = deps.providers;
    if (!providers || typeof providers.newCustom !== "function") {
      say("modelKey", T("oobe.modelKey.registryMissing"), "err");
      return;
    }
    wiz.busy = true;
    button.disabled = true;
    try {
      const id = providers.newCustom({
        name: plan.name || T("oobe.modelKey.defaultName"),
        endpoint: plan.endpoint,
        model: plan.model,
        apiKey: plan.apiKey,
      });
      if (!id) throw new Error(T("oobe.modelKey.channelFailed"));
      // Unconditional, like the old call: a registry without `setActive` lands in the catch and
      // reports saveFailed instead of pretending the key was saved.
      providers.setActive("custom:" + id);
      try {
        if (typeof providers.setSelectedModel === "function") providers.setSelectedModel("custom:" + id, plan.model);
      } catch (e) {
        /* the registry predates setSelectedModel */
      }
      const kv = deps.hostKv;
      if (kv) {
        kv.set(OOBE_MODEL_KEY, "1");
        if (kv.flush) void kv.flush();
      }
      say("modelKey", T("oobe.modelKey.saved"), "ok");
      render(currentState(deps, state ? state.health : wiz.cached ? wiz.cached.health : "unknown"));
      if (wiz.dialog && wiz.currentPage === "modelKey") go("sync");
    } catch (e) {
      say("modelKey", T("oobe.modelKey.saveFailed", { error: (e && e.message) || e }), "err");
    } finally {
      wiz.busy = false;
      button.disabled = false;
    }
  }

  // The first paint must not show catalog keys, and the catalog load is async (see i18n.js).
  // `whenCopyReady` runs the builder synchronously once the catalog is in, so this is a no-op in
  // practice: the wizard usually opens ~900 ms in, long after the two JSON files landed.
  function open(): void {
    whenCopyReady(openNow);
  }

  function openNow(): void {
    if (wiz.dialog) {
      probe(deps).then(function (health) {
        render(currentState(deps, health));
      });
      return;
    }
    css();
    wiz.pageEls = {};
    wiz.currentPage = "welcome";
    const mask = el("div", "");
    mask.id = "oo-mask";
    mask.setAttribute("role", "dialog");
    mask.setAttribute("aria-modal", "true");
    mask.setAttribute("aria-label", T("oobe.title"));
    mask.appendChild(el("div", "ob__glow ob__glow--a"));
    mask.appendChild(el("div", "ob__glow ob__glow--b"));

    const bar = el("header", "ob__bar");
    const progress = el("div", "ob__progress");
    for (let si = 0; si < 3; si++) progress.appendChild(el("span", "ob__segment"));
    const count = el("span", "ob__count", "");
    progress.appendChild(count);
    bar.appendChild(progress);
    bar.appendChild(el("span", "ob__spacer"));
    const health = el("span", "ob__health", T("oobe.health.checking"));
    health.id = "oo-health";
    health.setAttribute("aria-live", "polite");
    bar.appendChild(health);
    let themeNow = "minimal";
    const theme = deps.theme;
    try {
      const got = theme && theme.get ? theme.get() : null;
      themeNow = String((got && got.style) || "minimal");
    } catch (e) {
      themeNow = "minimal";
    }
    const themeSel = document.createElement("select");
    themeSel.className = "ob__theme";
    themeSel.setAttribute("aria-label", T("oobe.theme"));
    const themeIds = ["minimal", "glass", "lumen"];
    // A true first run cannot be candle: that theme is private and only becomes selectable after
    // unlock. If the wizard is opened manually from the tray on an already-configured install, do
    // not show a selector whose value is outside the public three.
    if (themeIds.indexOf(themeNow) >= 0) {
      for (let ti = 0; ti < themeIds.length; ti++) {
        const opt = document.createElement("option");
        opt.value = themeIds[ti];
        opt.textContent = T("oobe.themes." + themeIds[ti]);
        if (themeIds[ti] === themeNow) opt.selected = true;
        themeSel.appendChild(opt);
      }
      themeSel.addEventListener("change", function () {
        try {
          if (deps.theme && deps.theme.set) deps.theme.set({ style: themeSel.value });
        } catch (e) {
          /* an unavailable theme only loses the click */
        }
      });
      bar.appendChild(themeSel);
    }
    let langNow = "zh";
    try {
      langNow = String((deps.i18n && deps.i18n.lang) || "zh");
    } catch (e) {
      langNow = "zh";
    }
    const langBtn = el("button", "ob__skip ob__lang", langNow.indexOf("en") === 0 ? "中文" : "EN");
    langBtn.setAttribute("type", "button");
    langBtn.title = "切换语言 / Switch language";
    langBtn.setAttribute("aria-label", "切换语言 / Switch language");
    langBtn.addEventListener("click", function () {
      try {
        if (deps.i18n && deps.i18n.setLang) deps.i18n.setLang(langNow.indexOf("en") === 0 ? "zh" : "en");
      } catch (e) {
        /* the catalog engine may not be up yet */
      }
    });
    bar.appendChild(langBtn);
    const skip = el("button", "ob__skip", T("oobe.skip"));
    skip.setAttribute("type", "button");
    bar.appendChild(skip);
    mask.appendChild(bar);

    const stage = el("main", "ob__stage");
    mask.appendChild(stage);

    function pageEl(id: string, cls: string): HTMLElement {
      const node = el("section", "ob-page " + cls);
      node.setAttribute("data-page", id);
      node.hidden = true;
      wiz.pageEls[id] = node;
      stage.appendChild(node);
      return node;
    }

    function arrowIcon(): HTMLElement {
      const span = el("span", "");
      domSvc.setHtml(span, domSvc.htmlRaw('<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/><path d="m13 6 6 6-6 6"/></svg>'));
      return span;
    }
    function checkIcon(size: number): HTMLElement {
      const span = el("span", "");
      domSvc.setHtml(span, domSvc.html`<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 5 5L20 7"/></svg>`);
      return span;
    }

    // ── welcome ──
    const welcome = pageEl("welcome", "ob-hero");
    const icon = document.createElement("img");
    icon.className = "ob-hero__icon";
    icon.src = "/assets/icon-192.png";
    icon.alt = "";
    icon.width = 96;
    icon.height = 96;
    welcome.appendChild(icon);
    welcome.appendChild(el("h1", "ob-hero__title", T("oobe.title")));
    welcome.appendChild(el("p", "ob-hero__body", T("oobe.subtitle")));
    const startBtn = el("button", "dg-button dg-button--lg dg-button--primary ob-hero__cta", T("oobe.start"));
    startBtn.setAttribute("type", "button");
    startBtn.appendChild(arrowIcon());
    welcome.appendChild(startBtn);

    function makeStep(id: string, title: string, body: string): { sec: HTMLElement; content: HTMLElement; actions: HTMLElement; back: HTMLButtonElement } {
      const sec = pageEl(id, "ob-step");
      sec.appendChild(el("h1", "ob-step__title", title));
      if (body) sec.appendChild(el("p", "ob-step__body", body));
      const content = el("div", "ob-step__content");
      sec.appendChild(content);
      const actions = el("footer", "ob-step__actions");
      const back = button("dg-button dg-button--lg", T("oobe.back"));
      back.setAttribute("type", "button");
      actions.appendChild(back);
      actions.appendChild(el("span", "ob-step__spacer"));
      sec.appendChild(actions);
      return { sec: sec, content: content, actions: actions, back: back };
    }

    // ── password ──
    const passStep = makeStep("password", T("oobe.steps.password.title"), T("oobe.password.hint"));
    const passCard = el("div", "ob-card");
    const passField = el("label", "ob-field");
    passField.appendChild(el("span", "ob-field__label", T("oobe.steps.password.title")));
    const passInput = document.createElement("input");
    passInput.className = "dg-input";
    passInput.type = "password";
    passInput.placeholder = T("oobe.password.placeholder");
    passInput.setAttribute("aria-label", T("oobe.steps.password.title"));
    passField.appendChild(passInput);
    passCard.appendChild(passField);
    const passInline = el("div", "ob-inline");
    const localBtn = button("dg-button", T("oobe.password.useLocal"));
    localBtn.setAttribute("type", "button");
    passInline.appendChild(localBtn);
    passCard.appendChild(passInline);
    passStep.content.appendChild(passCard);
    const msg1 = el("p", "ob-msg", "");
    msg1.setAttribute("data-msg", "password");
    msg1.setAttribute("role", "status");
    passStep.content.appendChild(msg1);
    const verifyBtn = button("dg-button dg-button--lg dg-button--primary", T("oobe.password.verify"));
    verifyBtn.setAttribute("type", "button");
    verifyBtn.id = "oo-verify";
    passStep.actions.appendChild(verifyBtn);
    passStep.back.addEventListener("click", function () {
      go("welcome", true);
    });

    // ── model key ──
    const modelStep = makeStep("modelKey", T("oobe.steps.modelKey.title"), T("oobe.modelKey.hint"));
    const modelCard = el("div", "ob-card");
    const endpoint = field(T("oobe.modelKey.endpointLabel"), "text", DEFAULT_MODEL_ENDPOINT, T("oobe.modelKey.endpointPlaceholder"));
    const model = field(T("oobe.modelKey.modelLabel"), "text", DEFAULT_MODEL_ID, T("oobe.modelKey.modelPlaceholder"));
    const key = field(T("oobe.modelKey.keyLabel"), "password", "", T("oobe.modelKey.keyPlaceholder"));
    modelCard.appendChild(endpoint.row);
    modelCard.appendChild(model.row);
    modelCard.appendChild(key.row);
    modelStep.content.appendChild(modelCard);
    const msg2 = el("p", "ob-msg", "");
    msg2.setAttribute("data-msg", "modelKey");
    msg2.setAttribute("role", "status");
    modelStep.content.appendChild(msg2);
    const saveKeyBtn = button("dg-button dg-button--lg dg-button--primary", T("oobe.modelKey.save"));
    saveKeyBtn.setAttribute("type", "button");
    saveKeyBtn.id = "oo-save-key";
    modelStep.actions.appendChild(saveKeyBtn);
    modelStep.back.addEventListener("click", function () {
      go("password", true);
    });

    // ── sync ──
    const syncStep = makeStep("sync", T("oobe.steps.sync.title"), T("oobe.sync.hint"));
    const prefs = el("div", "ob-prefs");
    const pref = el("div", "ob-pref");
    const prefText = el("span", "ob-pref__text");
    prefText.appendChild(el("strong", "", T("oobe.sync.label")));
    pref.appendChild(prefText);
    const switchLabel = el("label", "switch");
    const syncBox = document.createElement("input");
    syncBox.type = "checkbox";
    syncBox.id = "oo-sync";
    syncBox.setAttribute("role", "switch");
    syncBox.setAttribute("aria-label", T("oobe.sync.label"));
    switchLabel.appendChild(syncBox);
    switchLabel.appendChild(el("span", "switch__track"));
    pref.appendChild(switchLabel);
    prefs.appendChild(pref);
    syncStep.content.appendChild(prefs);
    const doneBtn = button("dg-button dg-button--lg dg-button--primary", T("oobe.done"));
    doneBtn.setAttribute("type", "button");
    doneBtn.id = "oo-done";
    syncStep.actions.appendChild(doneBtn);
    syncStep.back.addEventListener("click", function () {
      go("modelKey", true);
    });

    // ── done ──
    const done = pageEl("done", "ob-hero");
    const check = el("span", "ob-hero__check");
    check.appendChild(checkIcon(30));
    done.appendChild(check);
    done.appendChild(el("h1", "ob-hero__title", T("oobe.doneTitle")));
    done.appendChild(el("p", "ob-hero__body", T("oobe.doneBody")));
    const doneButtons = el("div", "ob-hero__buttons");
    const enterBtn = button("dg-button dg-button--lg dg-button--primary", T("oobe.enter"));
    enterBtn.setAttribute("type", "button");
    doneButtons.appendChild(enterBtn);
    done.appendChild(doneButtons);

    document.body.appendChild(mask);
    wiz.dialog = mask;
    wiz.lastFocus = document.activeElement;
    try {
      wiz.prevOverflow = document.documentElement.style.overflow;
      document.documentElement.style.overflow = "hidden";
    } catch (e) {
      /* a detached document keeps scrolling */
    }
    document.addEventListener("keydown", onKey);

    function finish(): void {
      const kv = deps.hostKv;
      if (kv) {
        kv.set(OOBE_DONE_KEY, "1");
        if (kv.flush) void kv.flush();
      }
      close();
    }

    startBtn.addEventListener("click", function () {
      go("password");
    });
    skip.addEventListener("click", finish);
    enterBtn.addEventListener("click", finish);
    localBtn.addEventListener("click", function () {
      useLocalPassword(passInput, localBtn);
    });
    verifyBtn.addEventListener("click", function () {
      const st = currentState(deps, wiz.cached ? wiz.cached.health : "unknown");
      if (st.hasToken) go("modelKey");
      else verifyPassword(passInput, verifyBtn);
    });
    saveKeyBtn.addEventListener("click", function () {
      const st = currentState(deps, wiz.cached ? wiz.cached.health : "unknown");
      if (st.modelKeySaved) go("sync");
      else saveModelKey({ endpoint: endpoint, model: model, key: key }, saveKeyBtn, wiz.cached);
    });
    syncBox.addEventListener("change", function () {
      deps.localStorage.setItem(SYNC_ENABLED_KEY, syncValue(!!syncBox.checked));
      render(currentState(deps, wiz.cached ? wiz.cached.health : "unknown"));
    });
    doneBtn.addEventListener("click", function () {
      go("done");
    });

    wiz.pageEls["welcome"].hidden = false;
    wiz.currentPage = "welcome";
    render(currentState(deps, "unknown"));
    probe(deps).then(function (health) {
      render(currentState(deps, health));
      if (health !== "ok") {
        setTimeout(function () {
          if (!wiz.dialog) return;
          probe(deps).then(function (again) {
            if (wiz.dialog) render(currentState(deps, again));
          });
        }, 1500);
      }
    });
  }

  function go(page: string, back?: boolean): void {
    const dialog = wiz.dialog;
    if (!dialog || !wiz.pageEls[page]) return;
    const from = wiz.currentPage;
    if (from === page) return;
    if (wiz.pageEls[from]) wiz.pageEls[from].hidden = true;
    const target = wiz.pageEls[page];
    target.hidden = false;
    target.classList.remove("is-back");
    if (back) target.classList.add("is-back");
    target.style.animation = "none";
    void target.offsetWidth;
    target.style.animation = "";
    wiz.currentPage = page;
    render(currentState(deps, wiz.cached ? wiz.cached.health : "unknown"));
    try {
      const input = target.querySelector<HTMLInputElement>("input.dg-input");
      if (input) input.focus({ preventScroll: true });
    } catch (e) {
      /* focus is a nicety */
    }
  }

  function renderNav(state: OobeState): void {
    const dialog = wiz.dialog;
    if (!dialog) return;
    const progress = dialog.querySelector<HTMLElement>(".ob__progress");
    const count = dialog.querySelector<HTMLElement>(".ob__count");
    const skip = dialog.querySelector<HTMLElement>(".ob__skip:not(.ob__lang)");
    const langBtn = dialog.querySelector<HTMLElement>(".ob__lang");
    if (langBtn) langBtn.hidden = wiz.currentPage !== "welcome";
    const themeSelEl = dialog.querySelector<HTMLElement>(".ob__theme");
    if (themeSelEl) themeSelEl.hidden = wiz.currentPage !== "welcome";
    const idx = wiz.pageOrder.indexOf(wiz.currentPage);
    const show = idx >= 1 && idx <= 3;
    if (progress) progress.hidden = !show;
    if (skip) skip.hidden = wiz.currentPage === "done";
    if (!show || !progress) return;
    const steps = buildSteps(state);
    const segs = progress.querySelectorAll<HTMLElement>(".ob__segment");
    for (let i = 0; i < segs.length; i++) {
      segs[i].classList.toggle("is-done", i < idx - 1 || (i === idx - 1 && steps[i].done));
      segs[i].classList.toggle("is-current", i === idx - 1);
    }
    if (count) count.textContent = T("oobe.stepOf", { current: idx, total: 3 });
  }

  function onKey(e: KeyboardEvent): void {
    if (e.key === "Escape") close();
  }

  function close(): void {
    const dialog = wiz.dialog;
    if (dialog && dialog.parentNode) dialog.parentNode.removeChild(dialog);
    wiz.dialog = null;
    try {
      document.documentElement.style.overflow = wiz.prevOverflow || "";
    } catch (e) {
      /* a detached document keeps its style */
    }
    try {
      document.removeEventListener("keydown", onKey);
    } catch (e) {
      /* the listener is already gone */
    }
    try {
      const last = wiz.lastFocus;
      if (last && "focus" in last && typeof last.focus === "function") last.focus({ preventScroll: true });
    } catch (e) {
      /* focus is a nicety */
    }
    wiz.lastFocus = null;
  }

  return { open: open, close: close, render: render };
}
