/**
 * The panel's build units: one tool card, one round wrapper, the thinking block and the preamble.
 *
 * Everything here builds a node and fills it in place (the live controller calls `fillStep` again
 * when a call finishes), so the same card serves history, live and replay. The two markup details
 * that matter: a failure starts expanded (`fillStep` adds `open`) because a user must not have to
 * guess which call broke, and the result body is highlighter output when the vendor script is
 * present, escaped text otherwise.
 * @module services/agent/steps/cards
 */
import { briefArgs, reasoningSummary, stepState } from "../steps";
import type { El, StepsDeps } from "./deps";
import { STEP_GLYPHS, stepIcon } from "./icons";

/** One tool call as the card fills it; the live controller and a replayed record share this shape. */
export interface StepInfo {
  name?: string;
  args?: unknown;
  summary?: unknown;
  result?: unknown;
  ms?: number | null;
  error?: string;
  ok?: boolean;
  denied?: boolean;
}

/** Format a tool result: pretty JSON with highlighting when possible, escaped text otherwise. */
export function fmtResult(deps: StepsDeps, text: unknown): string {
  const t = String(text == null ? "" : text);
  try {
    const j = JSON.parse(t);
    const pretty = JSON.stringify(j, null, 2);
    if (pretty.length < 40000) {
      const highlighted = deps.highlight(pretty);
      if (highlighted != null) return highlighted;
    }
    return deps.escape(pretty);
  } catch (e) { swallow("agent.steps.cards", e); }
  return deps.escape(t);
}

/** One flat tool row: head (icon, name, brief, ms, caret) plus the expandable body. */
export function makeStepEl(deps: StepsDeps, name: string | undefined): El {
  const dom = deps.dom;
  const el = dom.make("div");
  el.className = "ags-step";
  el.dataset.state = "run";
  el.dataset.tool = name || "";
  el.innerHTML =
    '<div class="ags-head">' +
      '<span class="ags-ico">' + STEP_GLYPHS.spin + "</span>" +
      '<span class="ags-name">' + deps.escape(name || "tool") + "</span>" +
      '<span class="ags-brief"></span>' +
      '<span class="ags-meta"></span>' +
      '<span class="ags-caret">' + STEP_GLYPHS.chev + "</span>" +
    "</div>" +
    '<div class="ags-body"></div>';
  dom.on(dom.q(el, ".ags-head"), "click", function () {
    el.classList.toggle("open");
  });
  return el;
}

/** Fill (or refill) one card from a call record: brief line, state, icon and expanded body. */
export function fillStep(deps: StepsDeps, el: El | null, info: StepInfo): void {
  if (!el) return;
  const dom = deps.dom;
  const brief = dom.q(el, ".ags-brief");
  const meta = dom.q(el, ".ags-meta");
  const body = dom.q(el, ".ags-body");
  const ico = dom.q(el, ".ags-ico");
  let b = briefArgs(info.name, info.args);
  if (!b && info.summary != null) b = String(info.summary).replace(/\s+/g, " ").trim().slice(0, 90);
  if (!b && info.result != null) b = String(info.result).replace(/\s+/g, " ").trim().slice(0, 90);
  if (b) brief.textContent = b;
  if (info.ms != null) meta.textContent = info.ms + "ms";
  const st = stepState(info);
  el.dataset.state = st;
  ico.innerHTML = stepIcon(info.name);
  if (st === "err") el.classList.add("open"); // failures start open; never make the user guess
  let html = "";
  if (info.args) html += '<div class="ags-label">参数</div><pre><code>' + deps.escape(JSON.stringify(info.args, null, 2)) + "</code></pre>";
  if (info.error) html += '<div class="ags-label">错误</div><pre><code class="ags-errtx">' + deps.escape(info.error) + "</code></pre>";
  else if (info.result != null && info.result !== "") html += '<div class="ags-label">结果</div><pre><code>' + fmtResult(deps, info.result) + "</code></pre>";
  body.innerHTML = html;
}

/** A round wrapper: the label plus that round's thinking, preamble and tool rows. */
export function makeRoundEl(deps: StepsDeps, n: number): El {
  const dom = deps.dom;
  const rw = dom.make("div");
  rw.className = "ags-rw";
  rw.dataset.round = String(n);
  const lb = dom.make("div");
  lb.className = "ags-round";
  lb.textContent = "第 " + n + " 轮";
  rw.appendChild(lb);
  return rw;
}

/**
 * The thinking block; open while running, collapsed when the panel finishes. Document mode shows a
 * one-line preview beside the title, mirroring DSH's ReasoningRow.
 */
export function thinkBlock(deps: StepsDeps, text: unknown): El {
  const dom = deps.dom;
  const t = dom.make("div");
  t.className = "ags-think open";
  const hd = dom.make("div");
  hd.className = "ags-think-hd";
  const lb = dom.make("span");
  lb.className = "ags-think-lb";
  lb.textContent = "思考";
  const sum = dom.make("span");
  sum.className = "ags-think-sum";
  sum.dataset.streaming = "1";
  sum.textContent = reasoningSummary(text, true);
  const chev = dom.make("span");
  chev.className = "ags-caret";
  chev.innerHTML = STEP_GLYPHS.chev;
  hd.appendChild(lb);
  hd.appendChild(sum);
  hd.appendChild(chev);
  const tx = dom.make("div");
  tx.className = "ags-think-tx";
  tx.textContent = String(text == null ? "" : text);
  dom.on(hd, "click", function () {
    t.classList.toggle("open");
  });
  t.appendChild(hd);
  t.appendChild(tx);
  return t;
}

/** A preamble paragraph; document mode marks it so the transcript can style it differently. */
export function preambleEl(deps: StepsDeps, text: unknown, doc: boolean): El {
  const p = deps.dom.make("div");
  p.className = doc ? "ags-preamble ags-doc-preamble" : "ags-preamble";
  p.textContent = String(text == null ? "" : text);
  return p;
}

/** Write a chunk into a round's thinking block (called repeatedly while streaming). */
export function setRoundThinking(deps: StepsDeps, rw: El, text: unknown): void {
  const dom = deps.dom;
  const val = String(text == null ? "" : text).trim();
  let cur = dom.q(rw, ".ags-think");
  if (!val) {
    if (cur) cur.remove();
    return;
  }
  if (!cur) {
    cur = thinkBlock(deps, val);
    rw.insertBefore(cur, dom.q(rw, ".ags-step"));
  } else {
    dom.q(cur, ".ags-think-tx").textContent = val;
    const sum = dom.q(cur, ".ags-think-sum");
    if (sum) {
      sum.dataset.streaming = "1";
      sum.textContent = reasoningSummary(val, true);
    }
  }
}
