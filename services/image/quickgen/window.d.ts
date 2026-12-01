/**
 * The `Window` members the quick panel reads, declared once so `services/image/quickgen/deps.ts`
 * can name them without an assertion.
 *
 * Everything else this slice touches (`imageCommonSvc`, `characterSvc`, `appSvc`,
 * `convSummarySvc`, `imageStudioSvc`, `chatImageSvc`, `hostApi`) is already declared by the slice
 * that owns it: `services/image/embed/window.d.ts`, `services/tools/agent/tools/window.d.ts`,
 * `services/chat/app/window.d.ts` and `tooling/typecheck/globals.d.ts`. Redeclaring one of those
 * here with another shape would be a duplicate-property error, so this file only adds the two
 * `/config.js` lists no slice has declared yet.
 */
declare global {
  interface Window {
    /** `/config.js` free-tier model catalogue; the engine falls back to its built-in default. */
    APP_MODELS_FREE?: unknown;
    /** `/config.js` fast-tier default model id; the engine has its own fallback. */
    APP_DEFAULT_MODEL_FAST?: string;
  }
}

export {};
