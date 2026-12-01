/**
 * The one `Window` member the attachments slice reads that no other slice declares: the desktop
 * shell's file exit (`save-file.js`). The web build leaves it unset, which is how the lightbox
 * download falls back to the browser's native anchor behaviour.
 */
import type { AttachSaveFile } from "./deps";

declare global {
  interface Window {
    /** services/platform/save-file.ts as the lightbox uses it (tooling/l0/wiring/save-file.js). */
    saveFileSvc?: AttachSaveFile | null;
  }
}

export {};
