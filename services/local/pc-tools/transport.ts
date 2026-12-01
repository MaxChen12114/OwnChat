/**
 * The remote desk's two transports: the direct Rust path (no CORS, keeps working when the tunnel is
 * down) and the Worker path through `/api/pc`.
 *
 * Both get a hard deadline. A dead tunnel, a wedged bridge or a Rust client without a timeout used to
 * hang the agent loop forever on this tool; from the outside that reads as "the agent is stuck", with
 * no failing call to point at. The two layers are preserved verbatim: `withTimeout` for the whole
 * exchange, `fetchT` for the abort + 20s body read.
 * @module services/local/pc-tools/transport
 */
import type { PcCallOptions, PcShot } from "../pc-tools";
import type { PcHttpResponse, PcToolsDeps, PcTauriReply } from "./deps";
import type { PcGatePort } from "./gate";

const CALL_TIMEOUT_MS = 45000;

export interface PcTransportPort {
  /** JSON call; rejects with the transport error. */
  api(op: string, opts?: PcCallOptions): Promise<unknown>;
  /** Binary call (screenshots); rejects with the transport error. */
  apiBlob(op: string): Promise<PcShot>;
}

/** A direct Rust reply after the base64 body is decoded. */
interface DirectReply {
  status: number;
  contentType: string;
  bytes: Uint8Array;
  headers: Record<string, string>;
}

/** A record value; used to read an error reply without an assertion. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** `recOf` without colliding with the host's private helper of that name. */
function bagOf(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

/**
 * Build the two call paths.
 * @param deps Platform ports (fetch, shell, abort controllers, timers).
 * @param gate The storage gate (readiness + both tokens).
 * @returns The two call members the tool ports carry.
 */
export function createPcTransport(deps: PcToolsDeps, gate: PcGatePort): PcTransportPort {
  function withTimeout<T>(promise: Promise<T>, ms?: number, label?: string): Promise<T> {
    let timer: number | null = null;
    return Promise.race([
      promise,
      new Promise<T>(function (_resolve, reject) {
        timer = deps.setTimeout(function () {
          reject(new Error((label || "远程电脑请求") + "超时（" + Math.round((ms || CALL_TIMEOUT_MS) / 1000) + "s）"));
        }, ms || CALL_TIMEOUT_MS);
      }),
    ]).finally(function () {
      try {
        deps.clearTimeout(timer);
      } catch (error) {
        /* timer already fired */
      }
    });
  }

  async function fetchT(url: string, init: { method?: string; headers?: Record<string, string>; body?: string }, ms?: number): Promise<PcHttpResponse> {
    const controller = deps.newAbortController();
    const timer = deps.setTimeout(function () {
      try {
        controller.abort();
      } catch (error) {
        /* already aborted */
      }
    }, ms || CALL_TIMEOUT_MS);
    try {
      return await deps.fetch(url, Object.assign({}, init || {}, { signal: controller.signal }));
    } catch (error) {
      if (isRecord(error) && error["name"] === "AbortError") {
        throw new Error("远程电脑请求超时（" + Math.round((ms || CALL_TIMEOUT_MS) / 1000) + "s）");
      }
      throw error;
    } finally {
      try {
        deps.clearTimeout(timer);
      } catch (error) {
        /* timer already fired */
      }
    }
  }

  async function tauriHttp(op: string, opts: PcCallOptions): Promise<DirectReply> {
    if (!deps.hasInvoke()) throw new Error("Tauri 环境不可用");
    const headers: Record<string, string> = { "x-pc-token": gate.bridgeToken() };
    let body: string | undefined;
    if (opts.body !== undefined) {
      headers["content-type"] = "application/json";
      body = JSON.stringify(opts.body);
    }
    const response: PcTauriReply = await withTimeout(
      deps.invokeHttp({
        method: opts.method || (opts.body !== undefined ? "POST" : "GET"),
        url: deps.bridgeBase() + "/pc" + op,
        headers: headers,
        body: body,
      }),
      CALL_TIMEOUT_MS,
      "远程电脑请求",
    );
    const binary = deps.atob(response.body_base64 || "");
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return { status: response.status || 0, contentType: response.content_type || "", bytes: bytes, headers: response.headers || {} };
  }

  function parseErr(text: string, status: number): Error {
    try {
      const data = bagOf(JSON.parse(text));
      return new Error(data["error"] ? String(data["error"]) : "HTTP " + status);
    } catch (error) {
      return new Error("HTTP " + status);
    }
  }

  async function api(op: string, opts?: PcCallOptions): Promise<unknown> {
    const options = opts || {};
    if (!gate.ready()) throw new Error("远程电脑未启用或未解锁");
    if (deps.hasInvoke() && gate.bridgeToken()) {
      const direct = await tauriHttp(op, options);
      const text = deps.decode(direct.bytes);
      if (direct.status >= 400) throw parseErr(text, direct.status);
      try {
        return JSON.parse(text);
      } catch (error) {
        return text;
      }
    }
    const headers: Record<string, string> = { authorization: "Bearer " + gate.token() };
    const init: { method?: string; headers?: Record<string, string>; body?: string } = {
      method: options.method || (options.body !== undefined ? "POST" : "GET"),
      headers: headers,
    };
    if (options.body !== undefined) {
      headers["content-type"] = "application/json";
      init.body = JSON.stringify(options.body);
    }
    const response = await fetchT("/api/pc" + op, init, CALL_TIMEOUT_MS);
    let data: unknown = null;
    try {
      data = await withTimeout(response.json(), 20000, "读取远程电脑响应");
    } catch (error) {
      data = null;
    }
    if (!response.ok) throw new Error(bagOf(data)["error"] ? String(bagOf(data)["error"]) : "HTTP " + response.status);
    return data;
  }

  async function apiBlob(op: string): Promise<PcShot> {
    if (!gate.ready()) throw new Error("远程电脑未启用或未解锁");
    if (deps.hasInvoke() && gate.bridgeToken()) {
      const direct = await tauriHttp(op, {});
      if (direct.status >= 400) throw parseErr(deps.decode(direct.bytes), direct.status);
      return {
        blob: deps.makeBlob([direct.bytes], { type: direct.contentType || "image/jpeg" }),
        width: direct.headers["x-pc-width"],
        height: direct.headers["x-pc-height"],
        sourceWidth: direct.headers["x-pc-source-width"],
        sourceHeight: direct.headers["x-pc-source-height"],
      };
    }
    const response = await fetchT("/api/pc" + op, { headers: { authorization: "Bearer " + gate.token() } }, CALL_TIMEOUT_MS);
    if (!response.ok) {
      let message = "HTTP " + response.status;
      try {
        const data = await withTimeout(response.json(), 20000, "读取远程电脑响应");
        const error = bagOf(data)["error"];
        if (error) message = String(error);
      } catch (e) {
        /* body was not JSON: keep the status line */
      }
      throw new Error(message);
    }
    const blob = await withTimeout(response.blob(), CALL_TIMEOUT_MS, "读取截图");
    return {
      blob: blob,
      width: response.headers.get("x-pc-width"),
      height: response.headers.get("x-pc-height"),
      sourceWidth: response.headers.get("x-pc-source-width"),
      sourceHeight: response.headers.get("x-pc-source-height"),
    };
  }

  return { api, apiBlob };
}
