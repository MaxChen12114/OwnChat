/**
 * The status panel's DOM half: the skeleton, the mount, the per-section signature cache and the
 * refresh loop.
 *
 * Two behaviours are load-bearing and carried over verbatim:
 *  - **Sections are skipped when their HTML is unchanged.** Rewriting every section on every tick
 *    made the panel flicker in a narrow rail: DOM rebuilds re-ran i18n and scrollbar math, and the
 *    content height visibly oscillated. `__spLast` caches the last HTML per section.
 *  - **Visibility is `getClientRects()`.** `offsetParent` is always null for `position:fixed`
 *    elements, so the mobile panel (a fixed drawer) read as invisible forever and the tick never
 *    rendered.
 *
 * The four section bodies come from the host file's pure builders; this module only feeds them the
 * escape port, the effective window and the host-local 7/30-day range.
 * @module services/ui/status-panel/render
 */
import type { PanelEl, StatusPanelDeps } from "./deps";
import { closestOf, panelElOf } from "./deps";
import type { ContextPort } from "./context";
import { SP_CSS_TEXT, SP_HOST_ID, SP_REFRESH_MS, SP_STYLE_ID } from "./styles";
import { DEFAULT_CTX, catRowsHtml, fmtPct, fmtTok, lastReqHtml, parseCtxInput, sysHtml, usageHtml } from "../status-panel";
import type { CtxSnapshot, UsageStatsLike } from "../status-panel";

/** The card skeleton, in rail order: capacity, usage, system. Copy is resolved per mount. */
function spSkeleton(t: (key: string, params?: Record<string, unknown>) => string): string {
  return `
    <div class="sp-card">
      <div class="sp-row sp-head"><span class="sp-title">${t("statusPanel.capacity.title")}</span><span class="sp-pct" data-sp="bigSub"></span></div>
      <div class="sp-big" data-sp="big">—</div>
      <div class="sp-bar"><div class="sp-bar-fill" data-sp="bar"></div></div>
      <div data-sp="cats"></div>
      <div class="sp-ctxline">
        <span class="sp-ctx-lb">${t("statusPanel.capacity.limit")}</span>
        <input class="sp-ctx-input" type="text" inputmode="numeric" autocomplete="off" spellcheck="false" placeholder="131k" title="${t("statusPanel.capacity.limitTitle")}">
        <button class="sp-ctx-auto" type="button" title="${t("statusPanel.capacity.autoTitle")}">${t("statusPanel.capacity.auto")}</button>
      </div>
      <div class="sp-note" data-sp="ctxsrc"></div>
      <div class="sp-note">${t("statusPanel.capacity.note")}</div>
    </div>
    <div class="sp-card">
      <div data-sp="usage"></div>
    </div>
    <div class="sp-card">
      <details class="sp-sys">
        <summary>${t("statusPanel.system.title")}</summary>
        <div data-sp="lastreq"><div class="sp-empty">${t("statusPanel.lastReq.empty")}</div></div>
        <div data-sp="sys"></div>
        <div data-sp="runtime"></div>
      </details>
    </div>`;
}

/** The panel runtime: the mounted hosts and the one refresh loop. */
export interface PanelRuntime {
  /** Mount once, then start the 2s tick and the instant-refresh listeners. */
  start(): void;
}

/** A record read for the container snapshot, which is `unknown` by design. */
function recOf(value: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const [k, v] of Object.entries(value)) out[k] = v;
  }
  return out;
}

/** `obj[name]` when present, else undefined — the dynamic read the loose usage table needs. */
function member(obj: object, name: string): unknown {
  if (!(name in obj)) return undefined;
  return obj[name];
}

/**
 * The usage table reaches the snapshot as `unknown` (it belongs to `services/usage/stats.ts`, not to
 * this slice). The card's own guard is `!u || !u.summary`, so this builds the declared shape field by
 * field: a table with a summary but no callable series is treated as "not loaded" instead of
 * throwing three lines into the card — the only reachable difference, and it is a corrupt-service
 * case that cannot happen with the real module.
 */
function usageOf(value: unknown): UsageStatsLike | null {
  if (!value || typeof value !== "object") return null;
  const summary = member(value, "summary");
  if (!summary || typeof summary !== "object" || Array.isArray(summary)) return null;
  const series = member(value, "series");
  const modelSeries = member(value, "modelSeries");
  const heatmap = member(value, "heatmap");
  if (typeof series !== "function" || typeof modelSeries !== "function" || typeof heatmap !== "function") return null;
  const summaryRecord: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(summary)) summaryRecord[k] = v;
  return {
    summary: summaryRecord,
    series: (range: number) => series.call(value, range),
    modelSeries: (range: number, top: number) => modelSeries.call(value, range, top),
    heatmap: (weeks: number) => heatmap.call(value, weeks),
  };
}

/**
 * Build the panel runtime over the resolved dependencies.
 * @param deps - the slice's platform surface.
 * @param context - the window/snapshot port the tick reads.
 * @returns The runtime whose `start()` mounts and subscribes.
 */
export function createPanelRuntime(deps: StatusPanelDeps, context: ContextPort): PanelRuntime {
  /** Mounted hosts; the mobile shell moves the same element, so this stays a one-entry list. */
  let hosts: PanelEl[] = [];

  function ensureCss(): void {
    if (deps.byId(SP_STYLE_ID)) return;
    const style = deps.doc.createElement("style");
    style.id = SP_STYLE_ID;
    style.textContent = SP_CSS_TEXT;
    (deps.doc.head || deps.doc.documentElement).appendChild(style);
  }

  /** Section HTML is produced by the host file; the runtime only feeds esc and the range. */
  function catRows(s: CtxSnapshot): string {
    return catRowsHtml(s, context.ctxWindow(), "var(--accent, #7fa4c9)", deps.esc);
  }

  function lastReq(lr: unknown): string {
    return lastReqHtml(lr, deps.esc, deps.now());
  }

  // T4-A: the runtime container's own read-out. `ctx.explain` is reachable per plugin through the
  // host's status snapshot: names, activation state, which services are missing for a PENDING
  // plugin, and why the last one was unmounted. Anything unavailable prints as "未接线" — an empty
  // section would hide a broken container, which is exactly the failure this panel must surface.
  function runtimeHtml(): string {
    const probe = deps.runtimeProbe();
    if (probe.kind === "missing") {
      return '<div class="sp-kv"><span class="k">' + deps.esc(deps.t("statusPanel.runtime.container")) + '</span><span class="v sp-warn">' + deps.esc(deps.t("statusPanel.runtime.missing")) + '</span></div>';
    }
    if (probe.kind === "error") {
      return '<div class="sp-kv"><span class="k">' + deps.esc(deps.t("statusPanel.runtime.container")) + '</span><span class="v sp-warn">' + deps.esc(deps.t("statusPanel.runtime.error")) + '</span></div>';
    }
    const s = probe.status;
    if (!s) return "";
    const snap = recOf(s);
    const plugins = Array.isArray(snap.plugins) ? snap.plugins : [];
    const pending = Array.isArray(snap.pending) ? snap.pending : [];
    const rows: string[] = [];
    rows.push('<div class="sp-kv"><span class="k">' + deps.esc(deps.t("statusPanel.runtime.plugins")) + '</span><span class="v">' +
      deps.t("statusPanel.runtime.pluginSummary", { count: plugins.length }) + ' · ' + (pending.length ? deps.t("statusPanel.runtime.pending", { count: pending.length }) : deps.esc(deps.t("statusPanel.runtime.ready"))) + '</span></div>');
    const services = Array.isArray(snap.services) ? snap.services : [];
    rows.push('<div class="sp-kv"><span class="k">' + deps.esc(deps.t("statusPanel.runtime.services")) + '</span><span class="v">' +
      (services.length ? deps.esc(services.join(", ")) : '<span class="sp-warn">' + deps.esc(deps.t("statusPanel.runtime.none")) + '</span>') + '</span></div>');
    const missingServices = Array.isArray(snap.missingServices) ? snap.missingServices : [];
    if (missingServices.length) {
      rows.push('<div class="sp-kv"><span class="k">' + deps.esc(deps.t("statusPanel.runtime.missingServices")) + '</span><span class="v sp-warn">' + deps.esc(missingServices.join(", ")) + '</span></div>');
    }
    for (let i = 0; i < pending.length; i++) {
      const p = recOf(pending[i]);
      const need = Array.isArray(p.missing) && p.missing.length ? p.missing.join(", ") : deps.t("statusPanel.runtime.unknown");
      rows.push('<div class="sp-kv"><span class="k">' + deps.esc(deps.t("statusPanel.runtime.pendingLabel")) + '</span><span class="v">' + deps.esc(p.name || "?") + ' ← ' + deps.esc(need) + '</span></div>');
    }
    const last = recOf(snap.lastDispose);
    const hasLast = snap.lastDispose ? true : false;
    rows.push('<div class="sp-kv"><span class="k">' + deps.esc(deps.t("statusPanel.runtime.lastDispose")) + '</span><span class="v">' +
      (hasLast ? deps.esc(String(last.name || "?")) + " · " + deps.esc(String(last.reason || "")) : deps.esc(deps.t("statusPanel.runtime.none"))) + '</span></div>');
    return rows.join("");
  }

  function setSection(host: PanelEl, key: string, html: string): void {
    const el = panelElOf(host.querySelector('[data-sp="' + key + '"]'));
    if (!el) return;
    if (el.__spLast === html) return;
    el.__spLast = html;
    el.innerHTML = html;
  }

  function renderInto(host: PanelEl | null, s: CtxSnapshot): void {
    if (!host || !host.__spDone) return;
    const ctx = context.ctxWindow();
    const pct = ctx ? Math.min(1, s.total / ctx) : 0;
    const big = panelElOf(host.querySelector('[data-sp="big"]'));
    if (big) big.textContent = fmtTok(s.total) + " / " + fmtTok(ctx);
    const bigSub = panelElOf(host.querySelector('[data-sp="bigSub"]'));
    if (bigSub) bigSub.textContent = "(" + fmtPct(s.total / (ctx || 1)) + ")";
    const bar = panelElOf(host.querySelector('[data-sp="bar"]'));
    if (bar) {
      bar.style.width = Math.min(100, pct * 100) + "%";
      bar.style.background = pct > 0.9 ? "var(--danger, #e8607d)" : "var(--accent, #7fa4c9)";
    }
    setSection(host, "cats", catRows(s));
    setSection(host, "usage", usageHtml(usageOf(s.usage), Number(host.__spRange), deps.esc));
    setSection(host, "lastreq", lastReq(s.lastReq));
    setSection(host, "sys", sysHtml(s, deps.esc));
    // The container read-out changes only on mount/unmount, but the 2s tick is cheap and the
    // signature guard already skips the DOM write when nothing moved.
    setSection(host, "runtime", runtimeHtml());
    // Where the limit came from: which model was matched, or that a manual value can be cleared.
    const srcEl = panelElOf(host.querySelector('[data-sp="ctxsrc"]'));
    if (srcEl) {
      const mid = context.currentModelId();
      if (context.ctxManual()) {
        // Pure text: the text sink is the right one here (textContent does not parse markup).
        srcEl.textContent = deps.t("statusPanel.ctx.manual");
      } else {
        const hit = context.detectCurrent();
        srcEl.innerHTML = hit
          ? deps.t("statusPanel.ctx.auto", { model: deps.esc(mid), tokens: deps.esc(fmtTok(hit)) })
          : deps.t("statusPanel.ctx.unknown", { model: deps.esc(mid || "—"), tokens: deps.esc(fmtTok(DEFAULT_CTX)) });
      }
      // The input follows the effective value — unless the user is editing it right now.
      const inp = panelElOf(host.querySelector(".sp-ctx-input"));
      if (inp && deps.doc.activeElement !== inp) inp.value = ctx;
    }
  }

  function mountAll(): void {
    ensureCss();
    const host = deps.byId(SP_HOST_ID);
    hosts = host ? [host] : [];
    hosts.forEach((h) => {
      if (h.__spDone) return;
      h.__spDone = true;
      h.classList.add("sp-host");
      h.innerHTML = spSkeleton(deps.t);
      const input = panelElOf(h.querySelector(".sp-ctx-input"));
      if (!input) return;
      input.value = context.ctxWindow();
      const commit = (): void => {
        const v = parseCtxInput(input.value);
        if (isFinite(v) && v >= 1024) {
          input.value = v;
          deps.setCtxWindowRaw(String(v));
        } else {
          // Parse failure restores the effective value: silently swapping in the default is how
          // user-entered numbers used to vanish.
          input.value = context.ctxWindow();
        }
        tick();
      };
      input.addEventListener("change", commit);
      // Enter commits (a text field has no number input's native commit).
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          input.blur();
        }
      });
      // "Auto" clears the manual value and falls back to per-model detection.
      const autoBtn = panelElOf(h.querySelector(".sp-ctx-auto"));
      if (autoBtn) {
        autoBtn.addEventListener("click", () => {
          deps.clearCtxWindowRaw();
          input.value = context.ctxWindow();
          tick();
        });
      }
      // Each host remembers its own 7/30-day range; not written to localStorage.
      h.addEventListener("click", (e) => {
        const btn = closestOf(e.target, "[data-sp-range]");
        if (!btn) return;
        const n = Number(btn.getAttribute("data-sp-range"));
        if (n !== 7 && n !== 30) return;
        h.__spRange = n;
        renderInto(h, context.collect());
      });
    });
  }

  // offsetParent is always null for position:fixed elements, so the mobile panel (a fixed drawer)
  // would read as invisible forever and tick would never render. getClientRects is the honest check.
  function hostVisible(h: PanelEl | null): boolean {
    return !!(h && h.getClientRects && h.getClientRects().length > 0);
  }

  function anyVisible(): boolean {
    return hosts.some((h) => hostVisible(h));
  }

  function tick(): void {
    if (deps.doc.hidden) return; // zero work while the page is hidden
    if (!anyVisible()) return;
    const s = context.collect();
    hosts.forEach((h) => {
      if (hostVisible(h)) renderInto(h, s);
    });
  }

  function start(): void {
    mountAll();
    tick();
    deps.every(tick, SP_REFRESH_MS);
    deps.onWin("storage", tick);
    deps.onWin("focus", tick);
    deps.onDoc("visibilitychange", tick);
    // Tab switches and panel visibility refresh immediately (desktop hidden attr, mobile .active
    // class) instead of waiting for the next tick.
    const seen = new Set<unknown>();
    hosts.forEach((h) => {
      const targets: Array<PanelEl | null> = [h, panelElOf(h.parentElement)];
      targets.forEach((t) => {
        if (!t || seen.has(t)) return;
        seen.add(t);
        deps.observeAttributes(t, tick);
      });
    });
  }

  return { start: start };
}
