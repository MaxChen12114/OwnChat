/**
 * The scene slice's page half: the topbar toggle, the group-chat console in the right-hand slot,
 * the peer roster in the agent panel, and the legacy strip collector.
 *
 * The panel markup lives here on purpose — it has exactly one consumer, itself, and every string in
 * it is user-visible copy that would otherwise have to travel through a service boundary unchanged.
 * Nothing here reads a page global: every handle, facade and dialog arrives through
 * {@link SceneDeps}, resolved per call so the artifact may run before the fishbowl or character
 * facade exists and slot mounting may rewrite the panel's parent at runtime.
 * @module services/scene/multi-agent/panel
 */
import { clampRounds } from "../multi-agent";
import type { Scene, SceneCard } from "../multi-agent";
import type { SceneContextInfo, SceneDeps, SceneFishbowlState } from "./deps";

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;

/** The hint shown once after the first multi-agent switch. */
const KEY_HINT = "cfw_multi_agent_hint_seen";
/** Developer mode skips the relay round cap. */
const KEY_DEV = "cfw_dev_mode_v1";

/**
 * A record value; used to read the untrusted `getActiveCard()` result without an assertion.
 */
function isRecordValue(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Card id as the panel compares it: the raw id value (string in practice) or nothing. */
function idOfCard(card: unknown): unknown {
  if (!isRecordValue(card)) return "";
  return card["id"] === undefined || card["id"] === null ? "" : card["id"];
}

/** The members the product's `start()` registers at DOMContentLoaded. */
export interface ScenePanel {
  renderAll(): void;
  start(): void;
}

/**
 * Build the scene panel over the resolved dependencies and the scene product it renders.
 * @param deps - platform and facade ports resolved by the wiring adapter.
 * @param api - the scene engine the panel reads membership from.
 * @returns The render entry points; `start` registers the boot listeners.
 */
export function createScenePanel(deps: SceneDeps, api: Scene): ScenePanel {
  /** The one HTML escaper (lib/escape.ts); resolved per call like the old wiring did. */
  function esc(value: unknown): string {
    return deps.services.escape().esc(value);
  }

  /** The app facade slice, or null while the chat engine has not mounted. */
  function appPort(): { updateSpacer?(): void; getContextInfo?(): SceneContextInfo | null; getRoleContextCount?(card: unknown): number | null; sendOne?(opts: { allowEmptyText?: boolean; asCard?: unknown }): Promise<unknown>; continueGroupChat?(reply: unknown, card: unknown): Promise<unknown> } | null {
    return deps.services.app();
  }

  /** `updateSpacer` through the app facade; absent before the message list mounts. */
  function updateSpacer(): void {
    const app = appPort();
    if (app && app.updateSpacer) app.updateSpacer();
  }

  /** Context accounting, tolerated exactly like the old try/catch pair. */
  function contextInfo(): SceneContextInfo | null {
    try {
      const app = appPort();
      return app && app.getContextInfo ? app.getContextInfo() : null;
    } catch (e) {
      return null;
    }
  }

  /** One character's own context count; `null` never renders. */
  function roleContextCount(card: SceneCard): number | null {
    try {
      const app = appPort();
      return app && app.getRoleContextCount ? app.getRoleContextCount(card) : null;
    } catch (e) {
      return null;
    }
  }

  /**
   * The state-label table. A function (not a top-level constant) keeps the unknown-state fallback
   * readable in the artifact and mirrors the old inline object literal.
   */
  function stateLabelMap(): Record<string, string> {
    return {
      idle: fbSvg('<circle cx="12" cy="12" r="7"/>') + " " + deps.t("scene.panel.state.idle"),
      running: fbSvg('<path d="M8 6l9 6-9 6z" fill="currentColor" stroke="none"/>') + " " + deps.t("scene.panel.state.running"),
      paused: fbSvg('<rect x="7" y="5" width="3.4" height="14" rx="1" fill="currentColor" stroke="none"/><rect x="13.6" y="5" width="3.4" height="14" rx="1" fill="currentColor" stroke="none"/>') + " " + deps.t("scene.panel.state.paused"),
      ended: fbSvg('<path d="M6 21V4"/><path d="M6 5h11l-2 3 2 3H6"/>') + " " + deps.t("scene.panel.state.ended"),
    };
  }

  /** The end-reason table; unknown reasons fall back through the escaper. */
  function endReasonMap(): Record<string, string> {
    return {
      max: deps.t("scene.panel.end.maxRounds"),
      "end-tag": deps.t("scene.panel.end.tag"),
      stop: deps.t("scene.panel.end.stopped"),
      error: deps.t("scene.panel.end.error"),
    };
  }

  function endReasonLabel(r: string): string {
    return endReasonMap()[r] || esc(r || "—");
  }

  // Inline SVG rather than emoji: the console must inherit currentColor like every other control.
  function fbSvg(d: string, opts?: { size?: number }): string {
    const o = opts || {};
    const s = o.size || 14;
    return '<svg viewBox="0 0 24 24" width="' + s + '" height="' + s + '" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="vertical-align:-2px;flex:none;">' + d + '</svg>';
  }

  // Group chat and relay share the left/right bubble split; roast alternates sides instead.
  function syncChatMode(mode: string): void {
    const isRoast = mode === "relay";
    const body = deps.dom.body();
    if (body) body.setAttribute("data-chat-mode", isRoast ? "roast" : "group");
  }

  /** The themed prompt when it is mounted, the native one otherwise. */
  function uiPrompt(message: string, opts: Record<string, unknown>): Promise<unknown> {
    try {
      const feedback = deps.services.feedback();
      if (feedback && feedback.prompt) return feedback.prompt(Object.assign({ message: message }, opts || {}));
    } catch (e) {
      // fall through to the native dialog
    }
    const input = isRecordValue(opts["input"]) ? opts["input"] : null;
    const current = input && typeof input["value"] === "string" ? input["value"] : "";
    const v = deps.win.prompt(message, current);
    return Promise.resolve(v);
  }

  async function handleFbModeChip(next: string): Promise<void> {
    const fb = deps.services.fishbowl();
    if (!fb) {
      deps.win.alert(deps.t("scene.panel.engineMissing"));
      return;
    }
    const cur = fb.getMode();
    if (next === cur) return;
    const st = fb.getState();
    if (st.state === "running" || st.state === "paused") fb.stop();
    if (st.state === "ended" && fb.resetEnded) fb.resetEnded();
    fb.setMode(next);
    if (next === "relay") {
      // Developer mode skips the round cap: the run ends on the model's [end] tag or a manual stop.
      if (deps.win.storageRead(KEY_DEV) === "1") {
        fb.start();
      } else {
        const curRounds = fb.getMaxRounds();
        const ans = await uiPrompt("最大轮数（1-1000，默认 8。仅防意外离开爆资金；随时可手动终止）", { title: "接龙轮数", okText: "开始", input: { value: String(curRounds), type: "number" } });
        // A cancelled dialog must not start the run — only an accepted one does.
        if (ans === null) {
          fb.setMode(cur);
          renderAll();
          return;
        }
        fb.setMaxRounds(clampRounds(ans, curRounds));
        fb.start();
      }
    }
    renderAll();
  }

  async function handleFbCmd(cmd: string): Promise<void> {
    const fb = deps.services.fishbowl();
    if (!fb) return;
    if (cmd === "start") fb.start();
    else if (cmd === "pause") fb.pause();
    else if (cmd === "resume") fb.resume();
    else if (cmd === "stop") fb.stop();
    else if (cmd === "topic") {
      const t = await uiPrompt("新议题", { title: "改议题", okText: "保存", input: { value: fb.getTopic() || "" } });
      if (t && String(t).trim()) fb.setTopic(String(t).trim());
    } else if (cmd === "restart") {
      if (fb.resetEnded) fb.resetEnded();
      fb.start();
    } else if (cmd === "close") {
      if (fb.resetEnded) fb.resetEnded();
      fb.setMode("orchestrate");
    }
    deps.win.setTimeout(renderAll, 50);
  }

  // scene-strip: removed from the UI in 4.18 in favour of model-driven turn hand-off. The renderer
  // survives only as a collector for a strip left behind by an older session.
  function renderSceneStrip(): void {
    const oldStrip = deps.dom.byId("sceneStrip");
    if (oldStrip && oldStrip.parentNode) oldStrip.parentNode.removeChild(oldStrip);
    updateSpacer();
  }

  /**
   * The one-time hint shown after the first switch. Each line is its own catalog key, so a
   * translation can change one step without retyping the whole block.
   */
  function multiHintText(): string {
    const steps = [
      deps.t("scene.panel.multiHint.howto"),
      deps.t("scene.panel.multiHint.step1"),
      deps.t("scene.panel.multiHint.step2"),
      deps.t("scene.panel.multiHint.step3"),
      deps.t("scene.panel.multiHint.step4"),
      deps.t("scene.panel.multiHint.step5"),
    ].join("\n");
    return deps.t("scene.panel.multiHint.title") + "\n\n" + steps;
  }

  function wireTopbarToggle(): void {
    const btn = deps.dom.byId("multiAgentToggle");
    if (!btn) return;
    // The mode card owns its own switch: each card's aria-pressed is independent and two modes can
    // be on at the same time. The label stays fixed ("多智能体"); swapping it to 单智能体 and
    // replacing the icon would fight the card's switch.
    function refresh(): void {
      const on = api.isMulti();
      btn.classList.toggle("active", on);
      btn.setAttribute("aria-pressed", on ? "true" : "false");
      const labelEl = deps.dom.q(btn, ".sb-row-label");
      if (labelEl) {
        const label = deps.t("scene.panel.multiOn");
        // The catalog can still be loading on the first paint; writing the raw key would leak
        // "scene.panel.multiOn" into the drawer. Keep the static HTML copy until t() resolves.
        if (label && label !== "scene.panel.multiOn" && labelEl.textContent !== label) labelEl.textContent = label;
      }
    }
    refresh();
    deps.dom.on(btn, "click", function () {
      const next = !api.isMulti();
      api.setMulti(next);
      refresh();
      if (next && !deps.win.storageRead(KEY_HINT)) {
        try {
          deps.win.storageWrite(KEY_HINT, "1");
        } catch (e) {
          // private mode: the hint simply reappears next time
        }
        deps.win.setTimeout(function () {
          deps.win.alert(multiHintText());
        }, 100);
      }
    });
    deps.dom.onWin("multi-agent:changed", refresh);
    deps.dom.onWin("character:changed", refresh);
  }

  function renderFishbowlSidePanel(): void {
    // Older sessions may still carry a V2 bottom bar; V3 keeps everything in the side panel.
    ["fishbowlModeRow", "fishbowlBar"].forEach(function (id) {
      const el = deps.dom.byId(id);
      if (el && el.parentNode) el.parentNode.removeChild(el);
    });

    let panel = deps.dom.byId("fishbowlSidePanel");
    const fb = deps.services.fishbowl();
    const showPanel = !!fb && api.isMulti() && api.getSceneIds().length >= 2;

    if (!showPanel || !fb) {
      if (panel) panel.style.display = "none";
      const body = deps.dom.body();
      if (body) body.removeAttribute("data-chat-mode");
      updateSpacer();
      return;
    }

    // The new mobile shell moves the whole right rail (and this slot) into its console, so desktop
    // and mobile use the same host. No body-mounted bottom sheet: that was the old mobile UI.
    const slot = deps.services.slotPick("fishbowlSlot");
    if (!slot) {
      if (panel) panel.style.display = "none";
      return;
    }
    // The agent console shares this slot when both run at once. The console sits above the timeline
    // so a long timeline cannot push the controls out of the viewport, and DOM order is
    // roster -> group-chat console -> agent console.
    if (!panel) {
      panel = deps.dom.make("aside");
      panel.id = "fishbowlSidePanel";
      panel.className = "fishbowl-side-panel";
    }
    const anchor = deps.dom.q(slot, "#__agentConsoleRoot");
    if (anchor && anchor.parentNode === slot) {
      if (panel.parentNode !== slot || panel.nextElementSibling !== anchor) {
        slot.insertBefore(panel, anchor);
      }
    } else if (panel.parentNode !== slot) {
      if (panel.parentNode) panel.parentNode.removeChild(panel);
      slot.appendChild(panel);
    }
    panel.classList.add("in-slot");
    panel.style.display = "";

    const s: SceneFishbowlState = fb.getState();
    const mode = s.mode || "orchestrate";
    syncChatMode(mode);

    const safe = deps.services.escape().esc;
    const stateLabel = stateLabelMap()[s.state] || safe(s.state);

    const modes = [
      { id: "orchestrate", label: fbSvg('<path d="M14 5l5 5"/><path d="M4 20l1-4L16 5l3 3L8 19z"/>') + " 编排", title: "你手选下一句由谁说(群聊视觉)" },
      { id: "relay", label: fbSvg('<path d="M4 12a8 8 0 0 1 13.7-5.7L20 8"/><path d="M20 4v4h-4"/><path d="M20 12a8 8 0 0 1-13.7 5.7L4 16"/><path d="M4 20v-4h4"/>') + " 接龙", title: "AI 轮流自动接龙，可设议题(吐槽姬视觉)" },
    ];
    const chipsHtml = modes.map(function (m) {
      return '<button class="chip-btn fishbowl-chip' + (m.id === mode ? " active" : "") + '" data-fbmode="' + m.id + '" title="' + safe(m.title) + '">' + m.label + '</button>';
    }).join("");

    let statusHtml = "";
    if (mode === "relay") {
      if (s.state === "ended" && s.endStats) {
        const e = s.endStats;
        statusHtml = '<div class="fb-side-ended"><div class="fb-ended-title">' + fbSvg('<path d="M6 21V4"/><path d="M6 5h11l-2 3 2 3H6"/>') + ' 已结束</div><div class="fb-ended-line">共 <b>' + e.totalRounds + '</b> 轮，用时 <b>' + e.durationSec + '</b> 秒</div>' + (e.topic ? '<div class="fb-ended-line">议题:' + safe(e.topic) + '</div>' : "") + '<div class="fb-ended-reason">' + endReasonLabel(e.endReason) + '</div></div>';
      } else {
        const round = deps.win.storageRead(KEY_DEV) === "1" ? (s.round || 0) + "（不限轮，开发者）" : (s.round || 0) + "/" + fb.getMaxRounds();
        const topic = fb.getTopic();
        const speaker = s.speakerName || "—";
        // Running cost replaces a hard round cap: the user decides when to stop.
        let costLine = "";
        try {
          const cost = deps.services.cost();
          if (cost && cost.getCostStats) {
            const cs = cost.getCostStats();
            if (cs && cs.total > 0) {
              costLine = '<div class="fb-info-line" style="opacity:.85;">' + fbSvg('<path d="M12 3v18"/><path d="M16 7H9.5a2.5 2.5 0 0 0 0 5h5a2.5 2.5 0 0 1 0 5H7"/>', { size: 12 }) + ' 今日 <b>¥' + cs.today.toFixed(4) + '</b>，累计 <b>¥' + cs.total.toFixed(4) + '</b></div>';
            }
          }
        } catch (e) {
          // a missing cost ledger only drops the line
        }
        statusHtml = '<div class="fb-side-status"><div class="fb-state-line">' + stateLabel + '</div><div class="fb-info-line">轮次 <b>' + round + '</b></div>' + (topic ? '<div class="fb-info-line">议题:' + safe(topic) + '</div>' : "") + '<div class="fb-info-line">当前:<b>' + safe(speaker) + '</b></div>' + costLine + '</div>';
      }
    }

    const btns: string[] = [];
    if (mode === "relay") {
      const _play = fbSvg('<path d="M8 6l9 6-9 6z" fill="currentColor" stroke="none"/>', { size: 12 });
      const _pause = fbSvg('<rect x="7" y="5" width="3.4" height="14" rx="1" fill="currentColor" stroke="none"/><rect x="13.6" y="5" width="3.4" height="14" rx="1" fill="currentColor" stroke="none"/>', { size: 12 });
      const _stop = fbSvg('<rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" stroke="none"/>', { size: 12 });
      const _edit = fbSvg('<path d="M14 5l5 5"/><path d="M4 20l1-4L16 5l3 3L8 19z"/>', { size: 12 });
      const _spark = fbSvg('<path d="M12 3l1.6 5.4L19 10l-5.4 1.6L12 17l-1.6-5.4L5 10l5.4-1.6z" fill="currentColor" stroke="none"/>', { size: 12 });
      const _close = fbSvg('<path d="M6 6l12 12M18 6L6 18"/>', { size: 12 });
      if (s.state === "idle") btns.push('<button class="chip-btn fb-cmd-btn fb-primary" data-fbcmd="start">' + _play + ' 启动</button>');
      if (s.state === "running") btns.push('<button class="chip-btn fb-cmd-btn" data-fbcmd="pause">' + _pause + ' 暂停</button>');
      if (s.state === "paused") btns.push('<button class="chip-btn fb-cmd-btn" data-fbcmd="resume">' + _play + ' 继续</button>');
      if (s.state === "running" || s.state === "paused") btns.push('<button class="chip-btn fb-cmd-btn" data-fbcmd="stop">' + _stop + ' 终止</button>');
      if (s.state !== "ended") btns.push('<button class="chip-btn fb-cmd-btn" data-fbcmd="topic">' + _edit + ' 议题</button>');
      if (s.state === "ended") {
        btns.push('<button class="chip-btn fb-cmd-btn fb-primary" data-fbcmd="restart">' + _spark + ' 新一轮</button>');
        btns.push('<button class="chip-btn fb-cmd-btn" data-fbcmd="close">' + _close + ' 关闭</button>');
      }
    }

    // Orchestrate mode is not driven by the engine, and the tap-a-character strip was removed in
    // 4.18 — without this roster nothing on screen can make a chosen character say the next line.
    let orchestrateHtml = "";
    if (mode === "orchestrate") {
      const roster = api.getSceneCards();
      const character = deps.services.characters();
      const activeCard = character && character.getActiveCard ? character.getActiveCard() : null;
      const activeId = idOfCard(activeCard);
      orchestrateHtml = '<div class="fb-side-status"><div class="fb-info-line">点角色让 TA 说下一句:</div><div class="fb-side-roster" style="display:flex;flex-wrap:wrap;gap:6px;margin-top:6px;">' +
        roster.map(function (c) {
          return '<button class="chip-btn fb-orch-speaker' + (c.id === activeId ? " active" : "") + '" data-fborch="' + safe(c.id) + '"><span>' + safe(c.icon || "\u{1F642}") + '</span> ' + safe(c.name) + '</button>';
        }).join("") +
        '</div></div>';
    }

    // Each character eats its own context, so the count shown here is that character's, not the
    // session's — without it a suddenly short context reads as a bug.
    let ctxHtml = "";
    try {
      const info = contextInfo();
      if (info) {
        const who = info.speaker ? "「" + safe(info.speaker) + "」" : "";
        ctxHtml = '<div class="fb-side-ctx" style="font-size:11px;opacity:.72;padding:2px 2px 6px;">上下文：' + safe(info.label) + who + '，计入 ' + info.included + ' 条 / 共 ' + info.total + ' 条</div>';
      }
    } catch (e) {
      // context info is decoration; a broken source drops the line
    }

    panel.innerHTML = '<div class="fb-side-header">' + fbSvg('<path d="M4 5.5h13a1.5 1.5 0 0 1 1.5 1.5v7a1.5 1.5 0 0 1-1.5 1.5H9l-4 3v-3H4A1.5 1.5 0 0 1 2.5 14V7A1.5 1.5 0 0 1 4 5.5z"/><circle cx="7.5" cy="10.5" r="1" fill="currentColor" stroke="none"/><circle cx="10.8" cy="10.5" r="1" fill="currentColor" stroke="none"/><circle cx="14.1" cy="10.5" r="1" fill="currentColor" stroke="none"/>', { size: 15 }) + ' 群聊控制台</div>' + ctxHtml + '<div class="fb-side-modes">' + chipsHtml + '</div>' + orchestrateHtml + statusHtml + (btns.length ? '<div class="fb-side-actions">' + btns.join("") + '</div>' : "");

    deps.dom.all(panel, "[data-fbmode]").forEach(function (el) {
      deps.dom.on(el, "click", function () {
        handleFbModeChip(el.dataset.fbmode || "");
      });
    });
    deps.dom.all(panel, "[data-fbcmd]").forEach(function (el) {
      deps.dom.on(el, "click", function () {
        handleFbCmd(el.dataset.fbcmd || "");
      });
    });
    // Passing the card explicitly avoids a setActiveId race; the reply then starts its own hand-off
    // chain so the group keeps talking without further clicks.
    deps.dom.all(panel, "[data-fborch]").forEach(function (el) {
      deps.dom.on(el, "click", async function () {
        const id = el.dataset.fborch || "";
        const card = api.getSceneCards().find(function (c) {
          return c.id === id;
        });
        if (!card) return;
        const character = deps.services.characters();
        if (character && character.setActiveId) character.setActiveId(id);
        const app = appPort();
        if (app && app.sendOne) {
          const reply = await app.sendOne({ allowEmptyText: true, asCard: card });
          if (app.continueGroupChat) {
            try {
              await app.continueGroupChat(reply, card);
            } catch (e) {
              // the hand-off chain is best-effort; a failure must not break the click
            }
          }
        }
      });
    });

    updateSpacer();
  }

  // Peer roster in the agent panel: who is on stage (addressable for a whisper or an invitation) and
  // how many messages each of them has in its own private thread.
  function renderAgentPeers(): void {
    const box = deps.dom.byId("__agentPeers");
    if (!box) return;
    if (!api.isMulti() || api.getSceneIds().length < 2) {
      domSvc.clear(box);
      box.style.display = "none";
      return;
    }
    box.style.display = "";
    const safe = deps.services.escape().esc;
    const cards = api.getSceneCards();
    const info = contextInfo();
    const rows = cards.map(function (c) {
      const n = roleContextCount(c);
      return '<span class="chip-btn" title="' + safe(c.name) + (n != null ? "（自己的单聊上下文 " + n + " 条）" : "") + '">'
        + safe(c.icon || "\u{1F642}") + " " + safe(c.name) + (n != null ? " · " + n : "") + "</span>";
    }).join("");
    box.innerHTML = '<div style="font-size:11px;opacity:.72;padding:0 2px 6px;">平级名单（可被私下咨询 / 可被请上台）'
      + (info ? "，当前上下文计入 " + info.included + "/" + info.total + " 条" : "")
      + '</div><div style="display:flex;flex-wrap:wrap;gap:6px;padding:0 2px 8px;">' + rows + "</div>";
  }

  function renderAll(): void {
    renderSceneStrip();
    renderFishbowlSidePanel();
    renderAgentPeers();
  }

  function start(): void {
    // Boot scripts are injected dynamically (async=false), so a late-loading artifact can run
    // after DOMContentLoaded. Registering the listener unconditionally would then never bind the
    // mode button; the readyState check makes both timings equivalent.
    const onReady = function (): void {
      wireTopbarToggle();
      // Deferred once so app.js has laid out the floating input bar the panel measures against.
      if (typeof deps.win.setTimeout === "function") deps.win.setTimeout(renderAll, 80);
      deps.dom.onWin("character:changed", renderAll);
      deps.dom.onWin("multi-agent:changed", renderAll);
      deps.dom.onWin("fishbowl:tick", renderAll);
      let resizeTimer = 0;
      deps.dom.onWin("resize", function () {
        if (resizeTimer) deps.win.clearTimeout(resizeTimer);
        resizeTimer = deps.win.setTimeout(renderAll, 200);
      });
    };
    if (deps.dom.readyState() === "loading") deps.dom.onDoc("DOMContentLoaded", onReady);
    else onReady();
  }

  return { renderAll: renderAll, start: start };
}
