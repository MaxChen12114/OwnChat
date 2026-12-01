/**
 * The auto-scan path: strip the protocol block out of a rendered bubble, scan the latest finished
 * AI row, and the observer loop that drives both.
 *
 * Three fixes are carried over verbatim because each one was a user-visible regression:
 *  - **The strip walks text nodes.** Slicing the innerHTML string broke two ways: markdown rendering
 *    can split or escape the markers (`[` → `&#91;`) so `indexOf` misses them, and a hit could cut
 *    an HTML tag mid-open and destroy the whole paragraph on reassignment (the "bubble mangled /
 *    paragraphs missing" mobile report).
 *  - **An empty parse does not stamp the row.** The old version set `ocDone` before checking the
 *    parse result, so a bubble parsed as empty was permanently skipped — and the instant a stream
 *    finishes is exactly when a half-delivered block gets seen.
 *  - **A new streaming row clears the bar once.** Clearing on every mutation made agent-mode chips
 *    (rendered while the row still carries `data-streaming="1"`) flash and vanish; only clearing on
 *    user send left an expired bar above the composer for autopilot / agent / retry sends.
 * @module services/ui/choices/scan
 */
import type { ChoicesDeps, ChoicesEl, TextNodeLike } from "./deps";
import { choicesElOf } from "./deps";
import type { ChoicesPanel } from "./panel";
import { chFindBlock, chScanSkip } from "../choices";

/** The mutable bits of the public facade the scanner reads and writes (`autoScan`, `lastOptions`). */
export interface ChoicesFacadeState {
  autoScan: boolean;
  lastOptions: { label: string; value?: unknown }[];
}

/** The scanner's surface: the strip, the row scan and the wiring. */
export interface ChoicesScanner {
  stripBlockText(el: ChoicesEl): void;
  scanLatestAiRow(chat: ChoicesEl): void;
  wire(): void;
}

/**
 * Build the scanner over the panel and the facade state.
 * @param deps - the slice's platform surface.
 * @param panel - the panel port (parse/render/clear share one bar).
 * @param state - the live facade fields; the scan reads `autoScan` and writes `lastOptions`.
 */
export function createScanner(deps: ChoicesDeps, panel: ChoicesPanel, state: ChoicesFacadeState): ChoicesScanner {
  /** Erase the raw [选项] tags from the rendered bubble — protocol blocks must not reach the user. */
  function stripBlockText(el: ChoicesEl): void {
    try {
      const nodes: TextNodeLike[] = deps.textNodes(el);
      if (!nodes.length) return;
      const offsets: number[] = [];
      let total = 0;
      for (let i = 0; i < nodes.length; i++) {
        offsets.push(total);
        total += nodes[i].nodeValue.length;
      }
      const full = nodes.map((x) => x.nodeValue).join("");
      const blk = chFindBlock(full);
      if (!blk) return;
      const from = blk.start;
      const to = blk.end + blk.close.length;
      for (let i = nodes.length - 1; i >= 0; i--) {
        const s = offsets[i];
        const e = s + nodes[i].nodeValue.length;
        if (e <= from || s >= to) continue;
        const a = Math.max(from, s) - s;
        const b = Math.min(to, e) - s;
        nodes[i].nodeValue = nodes[i].nodeValue.slice(0, a) + nodes[i].nodeValue.slice(b);
      }
    } catch (e) { swallow("ui.choices.scan", e); }
  }

  /** ① autoScan fallback: watch #chat and scan the latest finished AI bubble (agents off). */
  function scanLatestAiRow(chat: ChoicesEl): void {
    if (!state.autoScan) return;
    const rows = deps.qAllIn(chat, ".row.ai");
    if (!rows.length) return;
    const row = rows[rows.length - 1];
    const bubble = choicesElOf(row.querySelector(".bubble.ai"));
    if (!bubble) return;
    const raw = bubble.textContent || "";
    if (chScanSkip(true, row.getAttribute("data-streaming") === "1", row.dataset.ocDone === "1", raw)) return;
    const r = panel.parseChoices(raw);
    if (!r.options.length) return;
    row.dataset.ocDone = "1";
    row.dataset.ocRaw = raw; // keep the original text for rebuild/debug
    state.lastOptions = r.options;
    stripBlockText(bubble);
    panel.renderChoices(r.options, {});
  }

  function wire(): void {
    const chat = deps.byId("chat");
    if (!chat) {
      deps.setTimeout(wire, 600);
      return;
    }
    let timer = 0;
    let streamClearedFor: ChoicesEl | null = null; // 2026-09-12: the row already cleared once
    deps.observeSubtree(chat, () => {
      deps.clearTimeout(timer);
      timer = deps.setTimeout(() => {
        try {
          const streamingRow = choicesElOf(chat.querySelector('.row.ai[data-streaming="1"]'));
          if (streamingRow) {
            if (streamClearedFor !== streamingRow) {
              streamClearedFor = streamingRow;
              panel.clearChoices();
            }
            return;
          }
          streamClearedFor = null;
        } catch (e) { swallow("ui.choices.scan", e); }
        scanLatestAiRow(chat);
      }, 120);
    });
    const sendBtn = deps.byId("sendBtn");
    if (sendBtn) {
      sendBtn.addEventListener("click", () => {
        panel.clearChoices();
      });
    }
    const msg = deps.byId("msg");
    if (msg) {
      msg.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && !e.shiftKey) panel.clearChoices();
      });
    }
  }

  return { stripBlockText: stripBlockText, scanLatestAiRow: scanLatestAiRow, wire: wire };
}
