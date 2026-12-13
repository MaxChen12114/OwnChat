/**
 * The image-channel card's dependency surface: the channel registry, the escaper, the guest gate,
 * the feedback dialog, one fetch and the DOM port.
 *
 * Why this file exists: the card used to be one 265-line classic script that read
 * `window.imageChannelsSvc`, `window.escapeSvc.esc`, `window.authSvc`, `window.feedbackSvc`,
 * `window.fetch` and `document` at the point of use. Nothing named the seam, so a new pane could
 * invent another global silently. The markup builders and the panel live one directory down and
 * receive the {@link ChannelsUiDeps} object; {@link resolveChannelsUiDeps} — called by
 * tooling/l0/wiring/image-channels-ui.js, which is the adapter — is the seam.
 *
 * Load-bearing choices:
 *  - The registry and the escaper are captured once, exactly like the old `var C = window...` and
 *    `var esc = window.escapeSvc.esc` pair: the card is useless without the registry, so a missing
 *    one reports the old warning and publishes nothing, and neither module rebinds its global.
 *  - The auth token and the feedback dialog are getters: login state can change while the panel is
 *    open, and the confirm dialog mounts late.
 * @module services/image/channels-ui/deps
 */
import type { FeedbackApi } from "../../ui/feedback";
import type { Channels } from "../channels";
import type { EscapeApi } from "../../../lib/escape";
import type { EndpointsApi } from "../../platform/endpoints";

/** A DOM handle as the card uses it; additions are optional so an element assigns cleanly. */
export interface ChannelsUiEl extends HTMLElement {
  /** Input / select value. */
  value?: string;
}

/** The event shape the two delegated listeners read. */
export interface ChannelsUiEvent {
  readonly target: ChannelsUiEl | null;
}

/** DOM access; the adapter binds these to the real document, each call guarded. */
export interface ChannelsUiDom {
  doc(): Document;
  byId(id: string): ChannelsUiEl | null;
  make(tag: string): ChannelsUiEl;
  q(root: ChannelsUiEl | Document, selector: string): ChannelsUiEl | null;
  on(el: ChannelsUiEl, type: string, listener: (event: ChannelsUiEvent) => void): void;
}

/** The guest gate's input (`authSvc.getToken`). */
export interface ChannelsUiAuth {
  getToken?(): string;
}

/** Everything the card reads off a `window.<service>` global. */
export interface ChannelsUiServices {
  readonly imageChannels: Channels;
  /** The captured `window.escapeSvc.esc` function, exactly like the old `var esc = …`. */
  readonly escape: EscapeApi["esc"];
  readonly auth: ChannelsUiAuth | null;
  readonly feedback: FeedbackApi | null;
  /** Getter: the local endpoint table (the ComfyUI placeholder reads its default base). */
  readonly endpoints: EndpointsApi | null;
}

/** One dependency object per card mount. */
export interface ChannelsUiDeps {
  readonly dom: ChannelsUiDom;
  readonly fetch: (url: string, init?: RequestInit) => Promise<Response>;
  readonly services: ChannelsUiServices;
  /** Catalog lookup (`i18n.t`); a missing engine or key falls back to the key itself. */
  t(key: string, params?: Record<string, unknown>): string;
  /** Run once the active catalog is ready; runs immediately when there is no engine. */
  copyReady(fn: () => void): void;
}

/** A handle is an element when it can take listeners; the only narrowing this slice does. */
function isEl(value: unknown): value is ChannelsUiEl {
  return !!value && typeof value === "object" && "addEventListener" in value;
}

/** The narrowing as a value: `isEl` answers yes, this hands back the handle. */
function elOf(value: unknown): ChannelsUiEl | null {
  return isEl(value) ? value : null;
}

/** One listener wrapper, so every delegated handler sees the same narrowed target. */
function wrapListener(listener: (event: ChannelsUiEvent) => void): (event: Event) => void {
  return function (event: Event) {
    listener({ target: isEl(event.target) ? event.target : null });
  };
}

/**
 * Resolve the card's dependency object from the browser globals.
 *
 * The registry is required: a build without image-channels reports the old warning and `null` tells
 * the adapter to publish nothing (the boot flag stays unset, so a later load can retry).
 * @returns The dependency object, or null when the registry did not load first.
 */
export function resolveChannelsUiDeps(): ChannelsUiDeps | null {
  const channels = window.hostApi.service("imageChannelsSvc");
  if (!channels) {
    try {
      console.warn("[image-channels-ui] 缺少 image-channels.js");
    } catch (e) { swallow("image.channels-ui.deps", e); }
    return null;
  }

  // Captured once, exactly like the old `var esc = window.escapeSvc.esc`: a build without the
  // escaper fails where it always failed (at load), rather than silently escaping nothing.
  const escape = window.hostApi.service("escapeSvc").esc;

  const dom: ChannelsUiDom = {
    doc() {
      return document;
    },
    byId(id: string) {
      try {
        return elOf(document.getElementById(id));
      } catch (e) {
        return null;
      }
    },
    make(tag: string) {
      return document.createElement(tag);
    },
    q(root: ChannelsUiEl | Document, selector: string) {
      try {
        return elOf(root.querySelector(selector));
      } catch (e) {
        return null;
      }
    },
    on(el: ChannelsUiEl, type: string, listener: (event: ChannelsUiEvent) => void) {
      el.addEventListener(type, wrapListener(listener));
    },
  };

  return {
    dom: dom,
    fetch(url: string, init?: RequestInit): Promise<Response> {
      return window.fetch(url, init);
    },
    t: function (key: string, params?: Record<string, unknown>): string {
      try {
        return String(window.hostApi.get("i18n").t(key, params));
      } catch (e) {
        return key;
      }
    },
    copyReady: function (fn: () => void): void {
      try {
        const i18n = window.hostApi.get("i18n");
        if (i18n && typeof i18n.whenReady === "function") {
          i18n.whenReady(fn);
          return;
        }
      } catch (e) {
        /* paint with whatever the engine has */
      }
      fn();
    },
    services: {
      imageChannels: channels,
      escape: escape,
      get auth() {
        return window.hostApi.service("authSvc") || null;
      },
      get feedback() {
        return window.hostApi.service("feedbackSvc") || null;
      },
      get endpoints() {
        return window.hostApi.service("endpointsSvc") || null;
      },
    },
  };
}
