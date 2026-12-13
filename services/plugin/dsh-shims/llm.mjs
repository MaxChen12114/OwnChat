// services/plugin/dsh-shims/llm.mjs — our implementation of `@deepseek-ai/dsh-llm`.
//
// Four exports, and the plugin uses them as DATA SHAPES, not as a model backend: it builds user and
// assistant messages, assembles streamed text blocks, and names a reasoning effort. Verified against
// dsh-pet 0.4.11 — the module-level imports are exactly these four symbols, and the actual streaming
// goes through the `llm` HOST SERVICE (`ctx.llm.stream`), not through this module.
//
// That split is why this shim can be this thin and still be correct: messages are plain objects in
// both ecosystems, so a message built here is accepted by a host service that reads `role`/`content`.
// The one thing deliberately NOT invented is a model. `BlockAssembler` collects text and nothing else,
// and reports an empty array for an empty stream — the honest answer when there is no backend.

/** `{ role, content, source }` — the minimal message shape both ecosystems already agree on. */
export function createUserMessage(input) {
  return { role: "user", content: input.content, source: input.source };
}

export function createAssistantMessage(input) {
  return { role: "assistant", content: input.content, source: input.source };
}

/** Collects `{ type: "text" }` chunks into one block list. Non-text chunks are ignored. */
export class BlockAssembler {
  constructor() {
    this.chunks = [];
  }

  push(chunk) {
    if (chunk === null || typeof chunk !== "object") return;
    if (chunk.type !== "text") return;
    if (typeof chunk.text === "string") this.chunks.push(chunk.text);
  }

  blocks() {
    const text = this.chunks.join("");
    return text === "" ? [] : [{ type: "text", text: text }];
  }
}

/** Reasoning-effort id factory: DSH tags the effort an id; the value is opaque to us. */
export function ReasoningEffortId(id) {
  return id;
}
