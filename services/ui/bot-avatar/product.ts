/**
 * The bot avatar renderer: paint one original blob per `.avatar.bot`, then run ONE rAF ticker for
 * every avatar on the page.
 *
 * Why a service instead of drawing inside the row factory: three different writers create bot
 * avatars (the row factory, the typing row, the image bubble). A shared painter is the only way
 * they can all show the same character without three copies of a spring engine.
 *
 * Performance contract:
 *  - one document-level rAF loop, never one per avatar;
 *  - only the newest AI row and the typing row are "live"; history renders a static frame;
 *  - IntersectionObserver stops the loop when every live avatar is offscreen;
 *  - `visibilitychange` stops it when the tab is hidden;
 *  - `prefers-reduced-motion` renders the static frame and reacts to the preference changing;
 *  - `has-avatar-img` (a custom character picture) wins over the blob and never animates.
 * @module services/ui/bot-avatar/product
 */
import type { BotAvatarDeps, BotAvatarIo, BotAvatarIoEntry, BotAvatarMutationObserver } from "./deps";
import { botAvatarSvg, BA_EYE_LEFT, BA_EYE_RIGHT, BA_EYE_RX, BA_EYE_RY } from "./markup";
import {
  baBreathOffset,
  baGazeTarget,
  baNextBlinkDelay,
  baShouldAnimate,
  baSpringStep,
  baSquashEnvelope,
} from "./rules";

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;

/** One painted avatar plus its spring state. */
export interface BotAvatarInstance {
  avatar: Element;
  holder: Element;
  root: Element | null;
  eyes: Element[];
  brows: Element[];
  live: boolean;
  visible: boolean;
  wasAnimated: boolean;
  pulseAt: number;
  phase: number;
  blinkAt: number;
  expr: string;
  exprUntil: number;
  exprAt: number;
  gazeAt: number;
  y: number;
  vy: number;
  sx: number;
  vsx: number;
  sy: number;
  vsy: number;
  eyeL: number;
  vEyeL: number;
  eyeR: number;
  vEyeR: number;
  wide: number;
  vWide: number;
  lift: number;
  vLift: number;
  brow: number;
  vBrow: number;
  tilt: number;
  vTilt: number;
  gazeX: number;
  vgx: number;
  gazeY: number;
  vgy: number;
  gazeTX: number;
  gazeTY: number;
}

/** Expression names the face morphs through. Idle picks wink/squint/surprised; new messages and
 *  the typing row force "happy"; blink runs on its own 3–7s clock. */
export type BotAvatarExpression = "open" | "blink" | "wink" | "squint" | "happy" | "surprised";

/** The public surface the wiring publishes as `botAvatar`. */
export interface BotAvatarApi {
  /** Paint one avatar (idempotent) and start observing it. */
  paint(avatar: Element | null): void;
  /** Rescan the chat root: paint new avatars, pick the live pair, pulse on a new AI message. */
  refresh(root?: Element | null): void;
  /** Trigger one expression (used internally on a new AI message; exposed for the contract test). */
  react(kind?: string): void;
  /** Stop the ticker (visibility / teardown); a later refresh restarts it. */
  stop(): void;
  /** Test/diagnostic snapshot; not a page contract. */
  _debug(): {
    instances: number;
    live: number;
    ticking: boolean;
    reduced: boolean;
    visible: number;
    rafId: number;
    sample: {
      y: number; sx: number; sy: number; tilt: number;
      expr: string; eyeL: number; eyeR: number; wide: number; lift: number; brow: number;
      gazeX: number; gazeY: number;
    } | null;
  };
}

/** Round a transform value; the SVG string stays readable and the diffs are deterministic. */
function f(n: number): string {
  return String(Math.round(n * 1000) / 1000);
}

/** `classList.contains` on a possibly-null element. */
function hasClass(el: Element | null, name: string): boolean {
  return !!el && !!el.classList && el.classList.contains(name);
}

/**
 * Build the renderer over the platform surface.
 * @param deps - resolved platform handles.
 */
export function createBotAvatar(deps: BotAvatarDeps): BotAvatarApi {
  const instances: BotAvatarInstance[] = [];
  const byAvatar = new WeakMap<Element, BotAvatarInstance>();
  let seq = 0;
  let rafId = 0;
  let lastTime = 0;
  let reduced = deps.reduceMotion();
  let docVisible = !deps.visibilityHidden();
  let rootEl: Element | null = null;
  let io: BotAvatarIo | null = null;
  let mo: BotAvatarMutationObserver | null = null;
  let lastPrimary: Element | null = null;
  let lastTyping: Element | null = null;
  let painting = false;
  let booted = false;

  function isImageAvatar(inst: BotAvatarInstance): boolean {
    return hasClass(inst.avatar, "has-avatar-img");
  }

  /** Eye open value (0 closed, 1 open) for one side of the current expression. */
  function eyeTarget(expr: string, left: boolean): number {
    if (expr === "blink") return 0.06;
    if (expr === "wink") return left ? 0.06 : 1;
    if (expr === "squint") return 0.42;
    if (expr === "happy") return 0.34;
    if (expr === "surprised") return 1;
    return 1;
  }

  function applyFrame(inst: BotAvatarInstance): void {
    if (inst.root) {
      inst.root.setAttribute(
        "transform",
        "translate(16 16) rotate(" + f(inst.tilt) + ") scale(" + f(inst.sx) + " " + f(inst.sy)
        + ") translate(-16 -16) translate(0 " + f(inst.y) + ")",
      );
    }
    const wide = Math.max(0, Math.min(1, inst.wide));
    const lift = Math.max(0, Math.min(1, inst.lift));
    for (let i = 0; i < inst.eyes.length; i++) {
      const eye = inst.eyes[i];
      const base = i === 0 ? BA_EYE_LEFT : BA_EYE_RIGHT;
      const open = Math.max(0, Math.min(1, i === 0 ? inst.eyeL : inst.eyeR));
      eye.setAttribute("cx", f(base.x + inst.gazeX));
      eye.setAttribute("cy", f(base.y + inst.gazeY - 0.55 * lift));
      eye.setAttribute("ry", f(BA_EYE_RY * (0.06 + 0.94 * open) * (1 + 0.22 * wide)));
      eye.setAttribute("rx", f(BA_EYE_RX * (1 + 0.16 * (1 - open) + 0.10 * wide)));
    }
    const brow = Math.max(0, Math.min(1, inst.brow));
    for (let i = 0; i < inst.brows.length; i++) {
      inst.brows[i].setAttribute("opacity", f(brow));
      inst.brows[i].setAttribute("transform", "translate(0 " + f(-0.45 * brow) + ")");
    }
  }

  function staticFrame(inst: BotAvatarInstance): void {
    inst.y = 0;
    inst.vy = 0;
    inst.sx = 1;
    inst.vsx = 0;
    inst.sy = 1;
    inst.vsy = 0;
    inst.eyeL = 1;
    inst.vEyeL = 0;
    inst.eyeR = 1;
    inst.vEyeR = 0;
    inst.wide = 0;
    inst.vWide = 0;
    inst.lift = 0;
    inst.vLift = 0;
    inst.brow = 0;
    inst.vBrow = 0;
    inst.tilt = 0;
    inst.vTilt = 0;
    inst.expr = "open";
    inst.exprUntil = 0;
    inst.gazeX = 0;
    inst.vgx = 0;
    inst.gazeY = 0;
    inst.vgy = 0;
    applyFrame(inst);
  }

  function paint(avatar: Element | null): void {
    if (!avatar) return;
    if (byAvatar.has(avatar)) {
      const known = byAvatar.get(avatar);
      if (known) observeInstance(known);
      return;
    }
    const doc = deps.doc;
    if (!doc) return;
    const holder = doc.createElement("span");
    holder.className = "ba";
    const maskId = "ba-mask-" + seq;
    seq++;
    domSvc.setHtml(holder, domSvc.htmlTrusted(botAvatarSvg(maskId), "icon:repository-table"));
    try {
      avatar.appendChild(holder);
      avatar.classList.add("ba-on");
    } catch (e) {
      return;
    }
    const eyeNodes = holder.querySelectorAll(".ba-eye");
    const eyes: Element[] = [];
    for (let i = 0; i < eyeNodes.length && eyes.length < 2; i++) eyes.push(eyeNodes[i]);
    const browNodes = holder.querySelectorAll(".ba-brow");
    const brows: Element[] = [];
    for (let i = 0; i < browNodes.length && brows.length < 2; i++) brows.push(browNodes[i]);
    const inst: BotAvatarInstance = {
      avatar: avatar,
      holder: holder,
      root: holder.querySelector(".ba-g"),
      eyes: eyes,
      brows: brows,
      live: false,
      visible: true,
      wasAnimated: false,
      pulseAt: 0,
      phase: 0,
      blinkAt: deps.now() + baNextBlinkDelay(deps.random()),
      expr: "open",
      exprUntil: 0,
      exprAt: deps.now() + 2500 + deps.random() * 2500,
      gazeAt: deps.now() + 1200,
      y: 0,
      vy: 0,
      sx: 1,
      vsx: 0,
      sy: 1,
      vsy: 0,
      eyeL: 1,
      vEyeL: 0,
      eyeR: 1,
      vEyeR: 0,
      wide: 0,
      vWide: 0,
      lift: 0,
      vLift: 0,
      brow: 0,
      vBrow: 0,
      tilt: 0,
      vTilt: 0,
      gazeX: 0,
      vgx: 0,
      gazeY: 0,
      vgy: 0,
      gazeTX: 0,
      gazeTY: 0,
    };
    byAvatar.set(avatar, inst);
    instances.push(inst);
    staticFrame(inst);
    observeInstance(inst);
  }

  function observeInstance(inst: BotAvatarInstance): void {
    if (!io) return;
    try {
      // The observer entry's `target` is the avatar (the look-up key); the holder is its child.
      io.observe(inst.avatar);
    } catch (e) {
      inst.visible = true;
    }
  }

  function liveSet(): Element[] {
    const chat = rootEl;
    const out: Element[] = [];
    if (!chat) return out;
    const typing = chat.querySelector(".row.ai.pacing-typing");
    if (typing) {
      const t = typing.querySelector(".avatar.bot");
      if (t) out.push(t);
    }
    const rows = chat.querySelectorAll(".row.ai:not(.pacing-typing)");
    if (rows.length) {
      const last = rows[rows.length - 1];
      const el = last ? last.querySelector(".avatar.bot") : null;
      if (el) out.push(el);
    }
    return out;
  }

  function refresh(root?: Element | null): void {
    const chat = root || deps.chatRoot();
    if (!chat) return;
    if (chat !== rootEl) {
      rootEl = chat;
      observeRoot();
    }
    painting = true;
    const avatars = chat.querySelectorAll(".avatar.bot");
    for (let i = 0; i < avatars.length; i++) paint(avatars[i]);
    painting = false;

    const live = liveSet();
    for (let i = 0; i < instances.length; i++) {
      instances[i].live = live.indexOf(instances[i].avatar) >= 0;
    }
    const now = deps.now();
    const typingRow = chat.querySelector(".row.ai.pacing-typing");
    const typingAvatar = typingRow ? typingRow.querySelector(".avatar.bot") : null;
    const rows = chat.querySelectorAll(".row.ai:not(.pacing-typing)");
    const primary = rows.length && rows[rows.length - 1] ? rows[rows.length - 1].querySelector(".avatar.bot") : null;
    if (primary && primary !== lastPrimary) {
      const inst = byAvatar.get(primary);
      if (inst) {
        inst.pulseAt = now;
        if (!reduced) {
          inst.expr = "happy";
          inst.exprUntil = now + 650;
        }
      }
    }
    if (typingAvatar && typingAvatar !== lastTyping) {
      const inst = byAvatar.get(typingAvatar);
      if (inst) {
        inst.pulseAt = now;
        if (!reduced) {
          inst.expr = "happy";
          inst.exprUntil = now + 650;
        }
      }
    }
    lastPrimary = primary;
    lastTyping = typingAvatar;
    kick();
  }

  function observeRoot(): void {
    if (mo) {
      try {
        mo.disconnect();
      } catch (e) {
        // A disconnected observer is already in the state we want.
      }
      mo = null;
    }
    if (!rootEl) return;
    const next = deps.makeMutationObserver(function () {
      if (painting) return;
      refresh();
    });
    if (!next) return;
    try {
      next.observe(rootEl, { childList: true, subtree: true });
      mo = next;
    } catch (e) {
      mo = null;
    }
  }

  function shouldAnimate(inst: BotAvatarInstance): boolean {
    return baShouldAnimate(inst.live, inst.visible, isImageAvatar(inst), reduced);
  }

  function advance(inst: BotAvatarInstance, dt: number, time: number): void {
    inst.phase += dt;
    const yTarget = baBreathOffset(inst.phase);
    let sxTarget = 1;
    let syTarget = 1;
    if (inst.pulseAt) {
      const env = baSquashEnvelope(time - inst.pulseAt);
      if (env > 0) {
        sxTarget = 1 + 0.10 * env;
        syTarget = 1 - 0.10 * env;
      } else {
        inst.pulseAt = 0;
      }
    }
    // Two independent idle clocks: blink every 3–7s, and one of wink / squint / surprised every
    // 2.5–5s. A new AI message or the typing row swaps in "happy" for ~650ms (refresh()).
    if (time >= inst.blinkAt) {
      inst.expr = "blink";
      inst.exprUntil = time + 260;
      inst.blinkAt = time + baNextBlinkDelay(deps.random());
    }
    if (time >= inst.exprAt) {
      const pool = ["wink", "squint", "surprised"];
      const pick = pool[Math.min(pool.length - 1, Math.floor(deps.random() * pool.length))];
      inst.expr = pick;
      inst.exprUntil = time + (pick === "wink" ? 360 : pick === "squint" ? 760 : 520);
      inst.exprAt = time + 2500 + deps.random() * 2500;
    }
    if (inst.exprUntil && time >= inst.exprUntil) {
      inst.expr = "open";
      inst.exprUntil = 0;
    }
    if (time >= inst.gazeAt) {
      inst.gazeTX = baGazeTarget(deps.random(), 1.1);
      inst.gazeTY = baGazeTarget(deps.random(), 0.9);
      inst.gazeAt = time + 2000 + deps.random() * 3000;
    }

    const expr = inst.expr;
    const eyeLTarget = eyeTarget(expr, true);
    const eyeRTarget = eyeTarget(expr, false);
    const wideTarget = expr === "surprised" ? 1 : expr === "squint" || expr === "happy" ? 0.8 : expr === "wink" ? 0.5 : 0;
    const liftTarget = expr === "surprised" ? 0.9 : expr === "happy" ? 0.45 : expr === "squint" ? 0.35 : 0;
    const browTarget = expr === "surprised" || expr === "squint" || expr === "happy" ? 1 : expr === "wink" ? 0.35 : 0;
    const tiltTarget = Math.max(-2.2, Math.min(2.2, inst.gazeX * 1.8));

    const y = baSpringStep(inst.y, inst.vy, yTarget, dt, 140, 20);
    const sx = baSpringStep(inst.sx, inst.vsx, sxTarget, dt, 260, 26);
    const sy = baSpringStep(inst.sy, inst.vsy, syTarget, dt, 260, 26);
    const el = baSpringStep(inst.eyeL, inst.vEyeL, eyeLTarget, dt, 420, 34);
    const er = baSpringStep(inst.eyeR, inst.vEyeR, eyeRTarget, dt, 420, 34);
    const wd = baSpringStep(inst.wide, inst.vWide, wideTarget, dt, 300, 26);
    const lf = baSpringStep(inst.lift, inst.vLift, liftTarget, dt, 300, 26);
    const bw = baSpringStep(inst.brow, inst.vBrow, browTarget, dt, 320, 28);
    const tl = baSpringStep(inst.tilt, inst.vTilt, tiltTarget, dt, 90, 18);
    const gx = baSpringStep(inst.gazeX, inst.vgx, inst.gazeTX, dt, 90, 16);
    const gy = baSpringStep(inst.gazeY, inst.vgy, inst.gazeTY, dt, 90, 16);
    inst.y = y.value;
    inst.vy = y.velocity;
    inst.sx = Math.max(0.9, Math.min(1.12, sx.value));
    inst.vsx = sx.velocity;
    inst.sy = Math.max(0.9, Math.min(1.12, sy.value));
    inst.vsy = sy.velocity;
    inst.eyeL = Math.max(0, Math.min(1, el.value));
    inst.vEyeL = el.velocity;
    inst.eyeR = Math.max(0, Math.min(1, er.value));
    inst.vEyeR = er.velocity;
    inst.wide = Math.max(0, Math.min(1, wd.value));
    inst.vWide = wd.velocity;
    inst.lift = Math.max(0, Math.min(1, lf.value));
    inst.vLift = lf.velocity;
    inst.brow = Math.max(0, Math.min(1, bw.value));
    inst.vBrow = bw.velocity;
    inst.tilt = Math.max(-2.4, Math.min(2.4, tl.value));
    inst.vTilt = tl.velocity;
    inst.gazeX = Math.max(-1.4, Math.min(1.4, gx.value));
    inst.vgx = gx.velocity;
    inst.gazeY = Math.max(-1.2, Math.min(1.2, gy.value));
    inst.vgy = gy.velocity;
    applyFrame(inst);
  }

  function tick(time: number): void {
    rafId = 0;
    if (!docVisible || reduced) return;
    const dt = lastTime ? Math.max(0, Math.min(40, time - lastTime)) : 16;
    lastTime = time;
    let any = false;
    for (let i = 0; i < instances.length; i++) {
      const inst = instances[i];
      if (shouldAnimate(inst)) {
        any = true;
        inst.wasAnimated = true;
        advance(inst, dt, time);
      } else if (inst.wasAnimated) {
        inst.wasAnimated = false;
        staticFrame(inst);
      }
    }
    if (any) rafId = deps.raf(tick);
  }

  function kick(): void {
    if (rafId) return;
    if (!docVisible || reduced) return;
    let animatable = false;
    for (let i = 0; i < instances.length; i++) {
      if (shouldAnimate(instances[i])) {
        animatable = true;
        break;
      }
    }
    if (!animatable) return;
    lastTime = 0;
    rafId = deps.raf(tick);
  }

  function stop(): void {
    if (rafId) {
      deps.cancelRaf(rafId);
      rafId = 0;
    }
  }

  function onIo(entries: BotAvatarIoEntry[]): void {
    let anyVisible = false;
    for (let i = 0; i < entries.length; i++) {
      const inst = byAvatar.get(entries[i].target);
      if (!inst) continue;
      inst.visible = !!entries[i].isIntersecting;
      if (inst.visible) anyVisible = true;
    }
    if (!anyVisible) {
      for (let i = 0; i < instances.length; i++) {
        if (instances[i].visible) {
          anyVisible = true;
          break;
        }
      }
    }
    if (!anyVisible) stop();
    else kick();
  }

  function boot(): void {
    if (booted) return;
    booted = true;
    io = deps.makeIo(onIo);
    deps.onReduceChange(function () {
      reduced = deps.reduceMotion();
      if (reduced) {
        for (let i = 0; i < instances.length; i++) {
          instances[i].wasAnimated = false;
          staticFrame(instances[i]);
        }
        stop();
      } else {
        kick();
      }
    });
    deps.onVisibility(function () {
      docVisible = !deps.visibilityHidden();
      if (docVisible) {
        lastTime = 0;
        refresh();
      } else {
        stop();
      }
    });
    refresh();
  }

  /**
   * Play one expression on the live avatars. New AI messages and the typing row call this with
   * "happy"; the contract test calls it with wink / squint / surprised to prove each morph.
   */
  function react(kind?: string): void {
    const name = kind === "blink" || kind === "wink" || kind === "squint" || kind === "surprised"
      || kind === "happy" || kind === "open" ? kind : "happy";
    const now = deps.now();
    const duration = name === "open" ? 0 : name === "blink" ? 260 : name === "wink" ? 360 : name === "squint" ? 760 : 650;
    for (let i = 0; i < instances.length; i++) {
      if (!instances[i].live) continue;
      instances[i].expr = name;
      instances[i].exprUntil = name === "open" ? 0 : now + duration;
    }
    kick();
  }

  const api: BotAvatarApi = {
    paint: paint,
    refresh: refresh,
    react: react,
    stop: stop,
    _debug() {
      let live = 0;
      let visible = 0;
      let sample: BotAvatarInstance | null = null;
      for (let i = 0; i < instances.length; i++) {
        if (instances[i].live) {
          live++;
          if (!sample) sample = instances[i];
        }
        if (instances[i].visible) visible++;
      }
      return {
        instances: instances.length,
        live: live,
        ticking: rafId !== 0,
        reduced: reduced,
        visible: visible,
        rafId: rafId,
        sample: sample
          ? {
            y: sample.y, sx: sample.sx, sy: sample.sy, tilt: sample.tilt,
            expr: sample.expr, eyeL: sample.eyeL, eyeR: sample.eyeR,
            wide: sample.wide, lift: sample.lift, brow: sample.brow,
            gazeX: sample.gazeX, gazeY: sample.gazeY,
          }
          : null,
      };
    },
  };
  boot();
  return api;
}
