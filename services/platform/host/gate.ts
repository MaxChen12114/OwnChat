/**
 * The shell boot gate: the first `/config.js` answer, with a bounded retry ladder.
 *
 * The shell starts the sidecar in a background thread at the same moment the window loads; the page
 * can reach its first `/api` call before the host listens. Failing those requests would look like an
 * empty database, so API calls wait for the host to answer `/config.js` once (12 × 400ms cap). After
 * the cap the gate opens anyway: a dead host must degrade, not hang.
 *
 * The gate is a promise plus the `gated` wrapper, exactly as the old wiring built them; `gated`
 * short-circuits while the host is already healthy so the common path stays synchronous.
 * @module services/platform/host/gate
 */
import type { HostRegistry, HostStatus } from "../host";
import type { HostDeps } from "./deps";

/** The retry ladder: 12 attempts, 400ms apart, then open regardless. */
const MAX_ATTEMPTS = 12;
const RETRY_MS = 400;

export interface BootGate {
  /** Resolves with the first decision; never rejects. */
  readonly ready: Promise<HostStatus | null>;
  /** Run now when the host is healthy, otherwise once the gate settles. */
  gated<T>(fn: () => T | Promise<T>): Promise<T>;
}

/**
 * Build the boot gate over one registry.
 * @param deps Platform ports (only the timer is used).
 * @param host The provider registry whose `ready`/`refresh`/`status` drive the ladder.
 * @returns The gate promise and the wrapper every routed call goes through.
 */
export function createBootGate(deps: HostDeps, host: HostRegistry): BootGate {
  let settle: (status: HostStatus | null) => void = function () {};
  const ready = new Promise<HostStatus | null>(function (resolve) {
    settle = resolve;
  });
  let attempts = 0;

  function tick(): void {
    if (host.status().health === "ok" || attempts >= MAX_ATTEMPTS) {
      settle(host.status());
      return;
    }
    attempts++;
    deps.setTimeout(function () {
      host.refresh().then(tick, tick);
    }, RETRY_MS);
  }

  host.ready.then(
    function (status) {
      if (status.health === "ok") settle(status);
      else tick();
    },
    function () {
      settle(null);
    },
  );

  return {
    ready: ready,
    gated<T>(fn: () => T | Promise<T>): Promise<T> {
      if (host.status().health === "ok") return Promise.resolve(fn());
      return ready.then(fn, fn);
    },
  };
}
