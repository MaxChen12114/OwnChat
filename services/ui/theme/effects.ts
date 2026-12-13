/**
 * The one host-effect tier shared by the background field and the candle/glass pulse.
 *
 * Why this is its own module: `field.ts` decides whether the lumen WebGL pass may run and
 * `mixer.ts` decides whether `--pulse` may drive 20–60Hz repaints. Both answer the same question —
 * "is this a host where the composer and keyboard outrank decoration?" — and two copies of that
 * answer will drift. The rules live here once:
 *
 *  - an explicit `fx-rich` opt-in always wins (the Android settings switch);
 *  - an Android shell without that opt-in is low effects (existing behaviour);
 *  - a coarse pointer **at phone width** (<=1023px) is low effects by default; a touch laptop or
 *    a Surface in tablet mode stays on the full tier because its layout is still desktop;
 *  - a desktop pointer keeps the full tier, so the desktop look is untouched.
 *
 * `composerLive()` is the second half of the same priority: while the composer holds focus the
 * field drops to 12fps and CSS pauses the always-on animations.
 *
 * @module services/ui/theme/effects
 */

/** True when decoration should step back for input latency (phone / Android without fx-rich). */
export function isLowEffectsHost(): boolean {
  try {
    const el = document.documentElement;
    if (el.classList.contains("fx-rich")) return false;
    if (el.classList.contains("android-app")) return true;
    if (typeof matchMedia !== "function") return false;
    return matchMedia("(pointer: coarse)").matches === true
      && matchMedia("(max-width: 1023px)").matches === true;
  } catch (e) {
    return false;
  }
}

/** True while phone.ts marks the composer as focused (the `composer-live` class). */
export function composerLive(): boolean {
  try {
    return document.documentElement.classList.contains("composer-live");
  } catch (e) {
    return false;
  }
}
