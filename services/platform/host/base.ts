/**
 * The shell's saved-base handshake and its two host events.
 *
 * Sequence (the old wiring started all of it at load): ask the shell for `get_server_url`, then point
 * the registry at the saved base (or re-probe the default), then broadcast `ownchat:host-ready`.
 * Independently, subscribe to the tray's host wizard entry (`ownchat:host-settings`) and to a saved
 * base (`ownchat:host-changed`, whose payload carries `url`); each is forwarded as a page event so
 * the settings card can open.
 *
 * An older shell without the event bridge still works through `invoke` alone — that is why the two
 * subscriptions are optional and separately probed.
 * @module services/platform/host/base
 */
import type { HostRegistry } from "../host";
import type { HostDeps, HostShellPort } from "./deps";

/** A record value; used to read the tray payload without an assertion. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Start the handshake and the event subscriptions.
 * @param deps Platform ports (tokens of the dispatch broadcast).
 * @param host The registry to point at the saved base.
 * @param shell The shell facade, or null on the web.
 * @param shellDetected Whether the shell probe answered true (the old `shell` constant).
 * @returns The unlisten handles collected so far; the caller drains them on dispose.
 */
export function startHostBase(deps: HostDeps, host: HostRegistry, shell: HostShellPort | null, shellDetected: boolean): unknown[] {
  let baseReady: Promise<string> = Promise.resolve("");
  if (shellDetected && shell && shell.invoke) {
    baseReady = shell.invoke("get_server_url").then(
      function (saved) {
        return typeof saved === "string" && saved.trim() ? saved.trim() : "";
      },
      function () {
        return "";
      },
    );
  }
  baseReady
    .then(function (saved) {
      if (saved) return host.setBase(saved);
      return host.refresh();
    })
    .then(
      function (status) {
        deps.dispatch("ownchat:host-ready", status);
      },
      function () {},
    );

  // Shell events: the tray's host wizard entry and a saved base.
  const unlisten: unknown[] = [];
  if (shellDetected && shell && shell.listen) {
    try {
      const settings = shell.listen("ownchat:host-settings", function () {
        deps.dispatch("ownchat:host-settings");
      });
      if (settings) unlisten.push(settings);
      const changed = shell.listen("ownchat:host-changed", function (event) {
        const payload = isRecord(event) && isRecord(event["payload"]) ? event["payload"] : {};
        const url = typeof payload["url"] === "string" ? payload["url"] : "";
        host.setBase(url).then(
          function () {
            deps.dispatch("ownchat:host-changed");
          },
          function () {},
        );
      });
      if (changed) unlisten.push(changed);
    } catch (e) {
      /* No event bridge (older shell): the wizard still works through invoke/get_server_url. */
    }
  }
  return unlisten;
}
