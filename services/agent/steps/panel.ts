/**
 * The panel shell and the history renderer: the collapsible frame, the anchor placement and the
 * collapsed summary line.
 *
 * One reply gets exactly ONE panel; rounds merge into it. The anchor normalization is the subtle
 * part: the panel must land inside a row's `.content` (AI row preferred). Taking `anchor.parentNode`
 * directly degenerated to a chat-level bare block whenever the anchor was not inside a row (synthetic
 * rows, detached nodes) — "tool calls on top of the user's message". A detached anchor falls back to
 * the last AI row's content; with no AI row at all the panel is skipped, because a bare block is
 * worse than no panel.
 * @module services/agent/steps/panel
 */
import type { RoundRecord } from "../steps";
import { panelDone, panelMs, panelDocTitle, reasoningSummary } from "../steps";
import { ensureStepsCss } from "./css";
import { fillStep, makeRoundEl, makeStepEl, preambleEl, thinkBlock } from "./cards";
import type { El, StepsDeps } from "./deps";
import { STEP_GLYPHS, stepIcon } from "./icons";

/** One reply as the history renderer receives it: `rounds` or a bare round object. */
export interface TurnRecord extends RoundRecord {
  rounds?: RoundRecord[];
}

/** The panel frame: header (icon, title, document summary, names, ms, caret) plus the body. */
export function makePanel(deps: StepsDeps): El {
  const dom = deps.dom;
  const p = dom.make("div");
  p.className = "ags-panel open";
  p.dataset.state = "run";
  const doc = deps.chatMode() === "doc";
  p.innerHTML =
    '<div class="ags-hd">' +
      '<span class="ags-hico">' + (doc ? STEP_GLYPHS.think : STEP_GLYPHS.spin) + "</span>" +
      '<span class="ags-htx">运行中…</span>' +
      '<span class="ags-doc-sum">正在处理…</span>' +
      '<span class="ags-hnames"></span>' +
      '<span class="ags-hms"></span>' +
      '<span class="ags-hchev">' + STEP_GLYPHS.chev + "</span>" +
    "</div>" +
    '<div class="ags-bd"></div>';
  dom.on(dom.q(p, ".ags-hd"), "click", function () {
    p.classList.toggle("open");
  });
  return p;
}

/** Find (or create) the panel wrapper inside the anchor's row content. */
export function ensureWrap(deps: StepsDeps, anchor: El | null): El | null {
  if (!anchor) return null;
  const dom = deps.dom;
  let host: El | null = null;
  try {
    if (dom.contains(anchor)) {
      const row = anchor.closest ? anchor.closest(".row") : null;
      if (row) {
        host = dom.of(row.querySelector(".content"));
        anchor = (host && dom.of(host.querySelector(".bubble"))) || anchor;
      }
    }
  } catch (e) { swallow("agent.steps.panel", e); }
  if (!host) {
    // Detached anchor: fall back to the last AI row's content. No AI row at all -> give up; a
    // bare block is worse than no panel.
    const rows = dom.all(dom.doc, "#chat .row.ai");
    const last = rows.length ? rows[rows.length - 1] : null;
    host = last ? dom.of(last.querySelector(".content")) : null;
    anchor = host ? dom.of(host.querySelector(".bubble")) || null : null;
  }
  if (!host) return null;
  let wrap = dom.q(host, ":scope > .ags-wrap");
  if (!wrap) {
    wrap = dom.make("div");
    wrap.className = "ags-wrap";
    if (anchor && anchor.parentNode === host) host.insertBefore(wrap, anchor); // above the bubble
    else host.appendChild(wrap);
  }
  return wrap;
}

/** Collapse a finished panel to its summary line: state, titles, names, duration. */
export function setPanelDone(deps: StepsDeps, p: El | null, ms: number | null, reason?: string): void {
  if (!p) return;
  const dom = deps.dom;
  const steps: { name: string; state: unknown }[] = [];
  dom.all(p, ".ags-step").forEach(function (el) {
    steps.push({ name: dom.q(el, ".ags-name").textContent, state: el.dataset.state });
  });
  const done = panelDone(steps, null, reason, deps.english());
  p.dataset.state = done.state;
  const doc = deps.chatMode() === "doc";
  dom.q(p, ".ags-hico").innerHTML = doc
    ? steps.length
      ? stepIcon(steps[0].name)
      : STEP_GLYPHS.think
    : done.state === "aborted"
      ? STEP_GLYPHS.stop
      : done.state === "err"
        ? STEP_GLYPHS.err
        : STEP_GLYPHS.done;
  dom.q(p, ".ags-htx").textContent = done.title;
  dom.q(p, ".ags-doc-sum").textContent = done.docTitle;
  dom.q(p, ".ags-hnames").textContent = done.names;
  const msText = panelMs(ms);
  if (msText != null) dom.q(p, ".ags-hms").textContent = msText;
  // Collapse the thinking blocks too: a long open thought buries the tool rows.
  dom.all(p, ".ags-think").forEach(function (t) {
    const tx = dom.q(t, ".ags-think-tx");
    const sum = dom.q(t, ".ags-think-sum");
    if (tx && sum) {
      delete sum.dataset.streaming;
      sum.textContent = reasoningSummary(tx.textContent, false);
    }
    t.classList.remove("open");
  });
  p.classList.remove("open"); // auto-collapse on finish; only the summary line remains
}

/** History render: one collapsed panel per reply, built from the recorded rounds. */
export function renderTurn(deps: StepsDeps, anchor: El | null, turn: TurnRecord | null): void {
  if (!anchor || !turn) return;
  const dom = deps.dom;
  const rounds: RoundRecord[] = Array.isArray(turn.rounds) ? turn.rounds : [turn];
  const hasAny = rounds.some(function (r) {
    return r && ((r.calls || []).length || r.thinking || r.preamble);
  });
  if (!hasAny) return;
  ensureStepsCss(deps);
  const wrap = ensureWrap(deps, anchor);
  if (!wrap) return;
  const p = makePanel(deps);
  const bd = dom.q(p, ".ags-bd");
  let totalMs = 0;
  let hasErr = false;
  const doc = deps.chatMode() === "doc";
  const docPreambles: string[] = [];
  rounds.forEach(function (r, i) {
    if (!r) return;
    const rw = makeRoundEl(deps, i + 1);
    if (r.thinking) rw.appendChild(thinkBlock(deps, r.thinking));
    if (r.preamble) {
      // A document transcript interleaves prose and process rows: keep the model's preamble
      // above the DSH disclosure instead of burying it in a collapsed panel.
      if (doc) docPreambles.push(r.preamble);
      else rw.appendChild(preambleEl(deps, r.preamble, false));
    }
    (r.calls || []).forEach(function (c) {
      const el = makeStepEl(deps, c.name);
      fillStep(deps, el, c);
      rw.appendChild(el);
      if (c.ms) totalMs += c.ms;
      if (c.denied || c.ok === false) hasErr = true;
    });
    bd.appendChild(rw);
  });
  setPanelDone(deps, p, totalMs || null);
  if (hasErr) p.classList.add("open"); // keep failures visible at a glance
  wrap.appendChild(p);
  docPreambles.forEach(function (text) {
    wrap.insertBefore(preambleEl(deps, text, true), p);
  });
}

/** The document transcript's collapsed process summary, refreshed as calls land. */
export function refreshDocSummary(deps: StepsDeps, panel: El | null): void {
  if (!panel) return;
  const dom = deps.dom;
  const steps: { name: string; state: unknown }[] = [];
  dom.all(panel, ".ags-step").forEach(function (el) {
    steps.push({ name: dom.q(el, ".ags-name").textContent, state: el.dataset.state });
  });
  const sum = dom.q(panel, ".ags-doc-sum");
  if (sum) sum.textContent = panelDocTitle(steps, deps.english());
}
