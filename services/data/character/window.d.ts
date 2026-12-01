/**
 * The character slice's page globals, declared once so `deps.ts`'s resolver can name them without
 * an assertion.
 *
 * `chatImageSvc`, `chatImageTextSvc`, `multiSvc`, `lorebookSvc`, `feedbackSvc`, `dbSvc` and
 * `__charMemory` are already declared by tooling/typecheck/globals.d.ts and the chat/app slice; they
 * are not repeated here. The avatar map is provided through hostApi (`provide("avatar", …)` in
 * tooling/l0/wiring/image-avatar.js) but no slice had declared its shape, so `hostApi.get("avatar")`
 * would read as `unknown`; the one member the card panel calls is declared below.
 * @module services/data/character/window
 */

declare global {
  interface Window {
    /** tooling/l0/wiring/image-avatar.js → hostApi.provide("avatar", …): the per-card avatar map. */
    __avatar?: { get(id: unknown): string | null };
  }
}

export {};
