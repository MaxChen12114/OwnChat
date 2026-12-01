/**
 * The engine half of the quick panel: the ports the pure `createQuickgen` factory needs (storage,
 * the streamed prompt request, the style suffix, the two model lists) and the one streamed fetch.
 *
 * The request frame parsing and the fallback chain stay in `services/image/quickgen.ts`; this module
 * only reads bytes and appends them. The client id, the endpoint and the "empty" rejection are the
 * old wiring's, so the local template fallback fires under exactly the conditions it used to.
 * @module services/image/quickgen/engine
 */
import type { QuickgenDeps } from "./deps";
import type { QuickgenPorts } from "../quickgen";
import type { Quickgen } from "../quickgen";
import { createQuickgen } from "../quickgen";

/**
 * Stream one chat completion from `/api/chat` and return the accumulated `delta.content` text.
 *
 * The append rule is passed in (`appendSse` from the host) because this module must not reach back
 * into the host's value exports at runtime — the emitter only carries them in one shared IIFE.
 * @param deps - the resolved dependency object (fetch).
 * @param append - the host's incremental frame parser.
 * @returns The whole answer, or a rejection the engine turns into the template fallback.
 */
export function createAskPort(deps: QuickgenDeps, append: (text: string, chunk: string) => string): (body: Record<string, unknown>) => Promise<string> {
  return async function ask(body: Record<string, unknown>): Promise<string> {
    const res = await deps.fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error("llm " + res.status);
    const stream = res.body;
    if (!stream) throw new Error("empty");
    const reader = stream.getReader();
    const dec = new TextDecoder();
    let out = "";
    while (true) {
      const step = await reader.read();
      if (step.done) break;
      out = append(out, dec.decode(step.value, { stream: true }));
    }
    if (!out.trim()) throw new Error("empty");
    return out;
  };
}

/**
 * Build the engine from the resolved dependencies and the host's frame parser.
 * @param deps - the resolved dependency object.
 * @param append - the host's incremental frame parser.
 * @returns The pure engine's public surface.
 */
export function createQuickgenEngine(deps: QuickgenDeps, append: (text: string, chunk: string) => string): Quickgen {
  const ports: QuickgenPorts = {
    storage: {
      getItem(key: string): string | null {
        return deps.storage.read(key);
      },
      setItem(key: string, value: string): void {
        deps.storage.write(key, value);
      },
      removeItem(key: string): void {
        deps.storage.remove(key);
      },
    },
    ask: createAskPort(deps, append),
    styleTags(): string {
      return deps.services.imageCommon.styleSuffix();
    },
    freeModels(): unknown {
      return deps.services.freeModels();
    },
    fastModel(): unknown {
      return deps.services.fastModel();
    },
  };
  return createQuickgen(ports);
}
