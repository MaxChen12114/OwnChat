/**
 * The `Window` members the agent-steps slice reads, declared once so
 * `services/agent/steps/deps.ts` can name them without an assertion.
 *
 * `escapeSvc` is already declared by services/ui/settings/window.d.ts (the settings cards read the
 * same escaper); redeclaring it with another type would be a duplicate property error, so this file
 * only adds the optional vendor highlighter.
 */
declare global {
  interface Window {
    /** index.html's highlight.js vendor script; absent on a trimmed build (results fall back to text). */
    hljs?: {
      highlight(code: string, options: { language: string; ignoreIllegals: boolean }): { value: string };
    } | null;
  }
}

export {};
