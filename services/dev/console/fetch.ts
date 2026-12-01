/**
 * The fetch interception: every `/api/chat` request is captured into the ring, measured and
 * persisted; nothing else is touched.
 *
 * Why the middleware shape: the patch must wrap the auth wrapper (it loads after it) so captured
 * bodies are post-auth, and it sits below the unlock gate, which stacks on top. The adapter keeps
 * only the binding (`window.fetch` and its original); every decision — echo, sampling overrides,
 * debug-stream header, fault injection, the clone skip — is here.
 *
 * Non-obvious choice (kept from the wiring): with developer mode off nobody could open the panel to
 * read a per-chunk record, so the response is NOT cloned — cloning buffers a second copy of the
 * whole stream and doubles peak memory. Only status/latency is recorded in that mode.
 * @module services/dev/console/fetch
 */
import type { DevDeps, FetchNext } from "./deps";
import type { DevIo } from "./io";
import type { DevLate, DevState } from "./state";
import type { DevHandle } from "./handle";
import type { CaptureEntry } from "../console";
import { DEV_CONSOLE_MODE_KEY, RAW_CAP, STREAM_PROBE_KEY, applySamplingOverrides, createSseParser } from "../console";
import { isPlainRecord } from "./values";

/** The one probe buffered for the panel; a tail without a newline is flushed by `finish`. */
interface StreamTail {
  ms: number;
  ttfb: number;
}

/** `name: message` for a thrown value, matching the original concatenation. */
function errText(e: unknown): string {
  let name = "";
  let message = "";
  if (e && typeof e === "object") {
    if ("name" in e && typeof e.name === "string") name = e.name ? e.name + ": " : "";
    if ("message" in e && typeof e.message === "string") message = e.message;
  }
  return name + (message || String(e));
}

/**
 * Install the middleware.
 * @param deps - platform ports (fetch binding, storage, timing).
 * @param state - the ring overrides, the HUD numbers, the fault knob and the panel mask.
 * @param handle - the frozen handle (isOn, log, setLastPayload).
 * @param io - persistence.
 * @param late - the HUD repaint and the panel repaint.
 */
export function installDevFetch(deps: DevDeps, state: DevState, handle: DevHandle, io: DevIo, late: DevLate): void {
  function isOn(): boolean {
    return deps.storage.get(DEV_CONSOLE_MODE_KEY) === "1";
  }

  function renderIfOpen(): void {
    try {
      if (state.mask && state.mask.style.display !== "none" && late.renderPanel) late.renderPanel();
    } catch (e) {
      /* a panel that cannot repaint must not break the request */
    }
  }

  function streamTail(entry: CaptureEntry | null): void {
    if (entry) entry.done = true;
    if (late.updateHud) {
      try {
        late.updateHud();
      } catch (e) {
        /* cosmetic */
      }
    }
    io.persist(entry);
  }

  // Stream measurement: the reader and the raw cap stay here; the parser accumulates
  // content / reasoning / usage / chunk count / the assembly echo into the capture entry.
  function measureStream(resp: Response, t0: number, entry: CaptureEntry | null): void {
    const rd = resp && resp.body && resp.body.getReader ? resp.body.getReader() : null;
    if (!rd) {
      state.hud.inflight = false;
      streamTail(entry);
      return;
    }
    const dec = new TextDecoder();
    let bytes = 0;
    let raw = "";
    let firstAt = 0;
    const parser = createSseParser();
    function finalize(entryDone: StreamTail | null): void {
      if (entry) {
        entry.bytes = bytes;
        entry.done = true;
        entry.raw = raw;
        entry.content = parser.content();
        entry.reasoning = parser.reasoning();
        entry.chunks = parser.chunks();
        entry.usage = parser.usage();
        if (entryDone) {
          entry.ms = entryDone.ms;
          entry.ttfb = entryDone.ttfb;
        }
      }
      state.hud.bytes = bytes;
      state.hud.at = deps.win.now();
      state.hud.inflight = false;
      if (late.updateHud) {
        try {
          late.updateHud();
        } catch (e) {
          /* cosmetic */
        }
      }
      renderIfOpen();
      io.persist(entry);
    }
    (function pump(): void {
      rd.read().then(function (o) {
        if (o.done) {
          const tail = dec.decode();
          if (tail) {
            if (raw.length < RAW_CAP) raw += tail;
            parser.feed(tail);
          }
          parser.finish();
          const ms = Math.round(deps.win.perfNow() - t0);
          state.hud.ms = ms;
          finalize({ ms: ms, ttfb: firstAt ? Math.round(firstAt - t0) : 0 });
          return;
        }
        if (!firstAt) firstAt = deps.win.perfNow();
        bytes += o.value ? o.value.length : 0;
        const txt = dec.decode(o.value, { stream: true });
        if (raw.length < RAW_CAP) raw += txt;
        parser.feed(txt);
        pump();
      }).catch(function (err) {
        if (entry) entry.error = errText(err);
        finalize(null);
      });
    })();
  }

  async function handleRequest(orig: FetchNext, input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    let isChat = false;
    let entry: CaptureEntry | null = null;
    try {
      let url = "";
      if (typeof input === "string") url = input;
      else if (input && typeof input === "object" && "url" in input && typeof input.url === "string") url = input.url;
      isChat = url.indexOf("/api/chat") >= 0;
      if (isChat && init && init.body) {
        try {
          const parsed: unknown = typeof init.body === "string" ? JSON.parse(init.body) : init.body;
          entry = handle.setLastPayload(parsed);
          // Dev panel echo: the server reflects the truly assembled prompt read-only, only for
          // requests that passed the access check; the reflection never modifies the prompt.
          if (handle.isOn() && isPlainRecord(parsed)) parsed._debugEcho = true;
          const dbgStream = deps.storage.get(STREAM_PROBE_KEY) === "1";
          if (dbgStream) {
            const h = new Headers(init.headers || {});
            h.set("X-Debug-Stream", "1");
            init = Object.assign({}, init, { headers: h });
          }
          if (entry) entry.debugStream = dbgStream;
          if (isPlainRecord(parsed)) applySamplingOverrides(parsed, state.ovr);
          init = Object.assign({}, init, { body: JSON.stringify(parsed) });
          if (isPlainRecord(parsed) && parsed.model) state.hud.model = String(parsed.model);
        } catch (e) {
          /* a body that is not JSON passes through with only the ring entry recorded */
        }
      }
    } catch (e) {
      /* reading the request shape is best-effort, exactly as before */
    }
    if (isChat && state.fault) {
      handle.log("fault inject", state.fault);
      if (state.fault === "error") return Promise.reject(new TypeError("[dev] 故障注入:模拟网络中断"));
      if (state.fault === "http500") return new Response('{"error":"[dev] injected 500"}', { status: 500, statusText: "Dev Injected", headers: { "content-type": "application/json" } });
      if (state.fault === "slow") await new Promise<void>(function (r) { deps.win.later(function () { r(); }, state.faultMs); });
    }
    if (!isChat) return orig(input, init);
    const t0 = deps.win.perfNow();
    state.hud.inflight = true;
    if (late.updateHud) {
      try {
        late.updateHud();
      } catch (e) {
        /* cosmetic */
      }
    }
    let resp: Response;
    try {
      resp = await orig(input, init);
    } catch (e) {
      state.hud.inflight = false;
      if (entry) {
        entry.done = true;
        entry.status = "ERR";
        entry.error = errText(e);
        entry.ms = Math.round(deps.win.perfNow() - t0);
      }
      io.persist(entry);
      if (late.updateHud) {
        try {
          late.updateHud();
        } catch (_) {
          /* cosmetic */
        }
      }
      renderIfOpen();
      throw e;
    }
    if (entry) entry.status = resp.status;
    try {
      if (entry && !isOn()) {
        entry.done = true;
        entry.ms = Math.round(deps.win.perfNow() - t0);
        state.hud.inflight = false;
        if (late.updateHud) {
          try {
            late.updateHud();
          } catch (_) {
            /* cosmetic */
          }
        }
        io.persist(entry);
      } else {
        measureStream(resp.clone(), t0, entry);
      }
    } catch (e) {
      state.hud.inflight = false;
      if (late.updateHud) {
        try {
          late.updateHud();
        } catch (_) {
          /* cosmetic */
        }
      }
    }
    return resp;
  }

  deps.win.installFetch(function (orig, input, init) {
    return handleRequest(orig, input, init);
  });
}
