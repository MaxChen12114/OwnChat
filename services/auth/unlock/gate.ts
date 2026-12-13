/**
 * The private-mode gate's load-time behaviour: derive the content-mode key, wrap fetch so chat
 * bodies carry the unlock token, seed the auth token, prove the html class, wire the seven-tap
 * version tag and the settings switch, and own both directions of the relock/resume flow.
 *
 * The decisions (what an unlock writes, what a relock removes, whether a body needs the token, how
 * taps fold into a run) stay in `services/auth/unlock.ts`; this factory only executes them against
 * {@link UnlockDeps}. The sequence is load-order sensitive and deliberately identical to the old
 * 176-line wiring: enforce → patch fetch → seed → wait for DOMContentLoaded.
 * @module services/auth/unlock/gate
 */
import {
  AUTH_TOKEN_KEY,
  CONTENT_MODE_KEY,
  TAP_WINDOW_MS,
  THEME_KEY,
  UNLOCK_FLAG_KEY,
  UNLOCK_TOKEN_KEY,
  canResume,
  chatBodyWithUnlock,
  contentMode,
  nextTap,
  relockPlan,
  resumeWrites,
  seedAuthToken,
  tapFires,
} from "../unlock";
import type { TapState } from "../unlock";
import type { UnlockDeps } from "./deps";
import { createUnlockModal, showUnlockToast } from "./modal";

/** One pass through the unlock gate; the wiring calls this once at load. */
export function startUnlockGate(deps: UnlockDeps): void {
  const FLAG = UNLOCK_FLAG_KEY;
  const TOK = UNLOCK_TOKEN_KEY;

  function unlocked(): boolean {
    return deps.lsGet(FLAG) === "1";
  }
  function tok(): string {
    return deps.lsGet(TOK) || "";
  }

  // The content-mode key is a derived value, and this is its only writer on load. Other modules may
  // write it at runtime (the image side, theme coupling), but the next load corrects it. It cannot be
  // removed either: chat-image, theme, tools and the page's own data-nsfw attribute all read it.
  function enforceMaxed(): void {
    deps.lsSet(CONTENT_MODE_KEY, contentMode(unlocked()));
  }
  // Run immediately, after the FOUC inline script and before any consumer reads the key.
  enforceMaxed();

  deps.patchFetch(function (orig) {
    return function (input, init) {
      try {
        const url = typeof input === "string" ? input : (input && input.url) || "";
        const body = chatBodyWithUnlock(url, unlocked(), tok(), init && init.body);
        if (body) init = Object.assign({}, init, { body: body });
      } catch (e) { swallow("auth.unlock.gate", e); }
      return orig(input, init);
    };
  });

  // One passphrase is both the private-mode key and the app password, so a previous unlock seeds the
  // auth key — but only when that key is empty.
  try {
    const seed = seedAuthToken(deps.lsGet(FLAG) || "", deps.lsGet(TOK) || "", deps.lsGet(AUTH_TOKEN_KEY) || "");
    if (seed) deps.lsSet(AUTH_TOKEN_KEY, seed);
  } catch (e) { swallow("auth.unlock.gate", e); }

  function applyVisibility(): void {
    const on = unlocked();
    deps.doc.documentElement.classList.toggle("unlocked", on);
    if (on) deps.doc.querySelectorAll<HTMLElement>("[data-nsfw]").forEach(function (el) { if (el.style.display === "none") el.style.display = ""; });
  }

  const modal = createUnlockModal(deps, enforceMaxed);

  function wireTrigger(): void {
    ["appVersionTag", "appVersionTagHome"].forEach(function (id) {
      const tag = deps.doc.getElementById(id);
      if (!tag || tag.dataset.wired === "1") return;
      tag.dataset.wired = "1";
      let taps: TapState = { count: 0, last: 0 };
      tag.addEventListener("click", function () {
        taps = nextTap(taps, deps.now(), TAP_WINDOW_MS);
        if (tapFires(taps)) { taps = { count: 0, last: 0 }; modal.open(); }
      });
    });
  }

  // One switch, two directions; leaving is a mode change, not a logout.
  //
  // Keeping the access token on the way out is deliberate: the same passphrase is the app password,
  // so dropping it would sign the user out of sync just because they wanted the plain UI. The
  // content gate still closes — chat bodies stop carrying `unlockToken`, and the worker picks the
  // private registry only from that token.
  function doRelock(): void {
    let plan = relockPlan("");
    try {
      plan = relockPlan(deps.lsGet(THEME_KEY) || "", true);
      for (let i = 0; i < plan.remove.length; i++) deps.lsRemove(plan.remove[i]);
      if (plan.theme) deps.lsSet(THEME_KEY, plan.theme);
      deps.lsSet(CONTENT_MODE_KEY, plan.contentMode);
    } catch (e) { swallow("auth.unlock.gate", e); }
    showUnlockToast(deps, "已退出私密模式");
    deps.setTimeout(function () { deps.reload(); }, 700);
  }

  // Reopening asks for nothing: a stored access token means the passphrase was accepted on this
  // device already. No token means the caller is a fresh visitor and wireSwitch never offered this.
  function doResume(): void {
    try {
      const atok = deps.lsGet(AUTH_TOKEN_KEY) || "";
      if (!atok) return;
      const writes = resumeWrites(atok);
      for (let i = 0; i < writes.length; i++) deps.lsSet(writes[i].key, writes[i].value);
    } catch (e) { swallow("auth.unlock.gate", e); }
    deps.reload();
  }

  function wireSwitch(): void {
    if (deps.doc.getElementById("relockBtn")) return;
    const on = unlocked();
    let atok = "";
    try { atok = deps.lsGet(AUTH_TOKEN_KEY) || ""; } catch (e) { swallow("auth.unlock.gate", e); }
    // Locked visitors without a token see nothing: the switch must not advertise what it switches.
    // Unlocked always gets the way out, token or not — a one-way door is worse than a leaked word.
    if (!on && !canResume(atok, "0")) return;
    const b = deps.doc.createElement("button");
    b.id = "relockBtn";
    b.textContent = on ? "退出私密模式" : "进入私密模式";
    b.addEventListener("click", on ? doRelock : doResume);
    const footer = deps.doc.getElementById("settingsFooter");
    const host = footer ? footer.querySelector(".btn-row--end") : null;
    if (host) {
      b.className = "smallbtn";
      host.insertBefore(b, host.firstChild);
      return;
    }
    const tag = deps.doc.getElementById("appVersionTag");
    if (!tag) return;
    b.style.cssText = "display:block;margin:10px auto 0;padding:6px 14px;border-radius:8px;border:1px solid rgba(127,127,127,.3);background:transparent;color:#9aa3ff;font-size:12px;cursor:pointer;";
    tag.parentNode.insertBefore(b, tag.nextSibling);
  }

  deps.doc.addEventListener("DOMContentLoaded", function () {
    enforceMaxed();
    applyVisibility();
    wireTrigger();
    wireSwitch();
    const sb = deps.doc.getElementById("settingsBtn");
    if (sb) sb.addEventListener("click", function () { deps.setTimeout(wireSwitch, 120); });
  });
}
