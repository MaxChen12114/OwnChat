/**
 * Explicit dependency contract for the channel-mode slice (`services/ui/channel-mode.ts` plus the
 * channel reader and the pill under this directory).
 *
 * Why this file exists: `tooling/l0/wiring/channel-mode.js` used to be the whole feature — the
 * `providersSvc` state reads, the guest check on `authSvc`, the `cfw_mode` write, the
 * `cfw:providers-changed` subscription and the pill's DOM writes, all in one 121-line classic
 * script. The bodies now live behind {@link ChannelModeDeps}, and {@link resolveChannelModeDeps} —
 * called by `tooling/l0/wiring/channel-mode.js`, which is the adapter — is the slice's only page
 * boundary.
 *
 * @module services/ui/channel-mode/deps
 */

/** The provider-registry members this slice reads; everything else on `providersSvc` is out of scope. */
export interface ChannelProviders {
  read?(): { activeId?: unknown } | null;
  parseKey?(key: unknown): { kind?: unknown; id?: unknown } | null;
  presetMeta?(id: unknown): { title?: unknown; label?: unknown } | null;
  modeForActive?(): unknown;
  channels?(): Array<{ key?: unknown; name?: unknown; id?: unknown }>;
  setActive?(value: unknown): void;
}

/** The auth facade members this slice reads. */
export interface ChannelAuth {
  getToken?(): string | null;
}

/** The element handle the pill paints: `textContent`/`title` plus the icon-painter target. */
export interface ChannelEl extends HTMLElement {
  textContent: string | null;
  title: string;
}

/** One dependency object for the channel-mode product. */
export interface ChannelModeDeps {
  /** `window.providersSvc`, or null. */
  providers(): ChannelProviders | null;
  /** `window.authSvc.getToken()` is empty — the guest gate. A throwing read is not a guest. */
  guest(): boolean;
  /** `localStorage.setItem(host.lsModeKey, mode)`; a storage failure must not stop the switch. */
  lsSet(key: string, value: string): void;
  /** `window.alert` for the guest guard. */
  alert(message: string): void;
  /** `setTimeout(fn, 0)` — the host may supply its own deferrer instead. */
  defer(fn: () => void): void;
  /** `window.addEventListener("cfw:providers-changed", …)`. */
  onProvidersChanged(listener: () => void): void;
  /** `document.getElementById("modeToggle")`, read once per `create()`. */
  modeToggle(): ChannelEl | null;
}

/** The page, or null in a realm without one. Port bodies call this, never the resolver. */
function pageOf(): Window | null {
  return typeof window === "undefined" ? null : window;
}

/** The document, or null in a realm without one. */
function docOf(): Document | null {
  return typeof document === "undefined" ? null : document;
}

/**
 * Resolve the page ports for one channel-mode product.
 *
 * Every facade read is a closure over the live page, so a providers module that mounts after this
 * artifact is still seen by the first click.
 */
export function resolveChannelModeDeps(): ChannelModeDeps {
  return {
    providers: function (): ChannelProviders | null {
      const page = pageOf();
      return (page && page.hostApi.service("providersSvc")) || null;
    },
    guest: function (): boolean {
      try {
        const page = pageOf();
        const auth = page ? page.hostApi.service("authSvc") : null;
        return !!(auth && auth.getToken && !auth.getToken());
      } catch (e) {
        return false;
      }
    },
    lsSet: function (key: string, value: string): void {
      // Bare `localStorage`, the spelling the old wiring used: the write must not depend on the
      // window facade being the same object a harness hands in.
      localStorage.setItem(key, value);
    },
    alert: function (message: string): void {
      alert(message);
    },
    defer: function (fn: () => void): void {
      setTimeout(fn, 0);
    },
    onProvidersChanged: function (listener: () => void): void {
      const page = pageOf();
      if (page) page.addEventListener("cfw:providers-changed", listener);
    },
    modeToggle: function (): ChannelEl | null {
      const doc = docOf();
      return doc ? doc.getElementById("modeToggle") : null;
    },
  };
}
