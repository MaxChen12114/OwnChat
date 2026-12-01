/**
 * tooling/l0/wiring/attachments.js — the attachments slice's single browser adapter.
 *
 * The slice (services/ui/attachments.ts plus the factories under services/ui/attachments/) touches
 * no `window` service, no document root and no IndexedDB factory itself; `resolveAttachDeps` is the
 * only reader. This file does the other half of the seam: resolve the dependencies, mount the
 * product, and publish the frozen `attachSvc` global.
 *
 * The `if (global.attachSvc) return;` guard is the old idempotence rule: a second copy of this
 * script (a lazy re-include in the shell) must not replace a live facade and orphan the pending
 * list the user can see.
 */
(function (global) {
  "use strict";
  if (global.hostApi.service("attachSvc")) return;

  global.attachSvc = initAttachments(resolveAttachDeps()).facade;
})(typeof globalThis !== "undefined" ? globalThis : this);

import type * as AttachmentsDeps from "../../../services/ui/attachments/deps.ts";
import type * as AttachmentsFacade from "../../../services/ui/attachments/facade.ts";
declare const initAttachments: (deps: AttachmentsDeps.AttachDeps) => { facade: AttachmentsFacade.AttachFacade };
declare const resolveAttachDeps: typeof AttachmentsDeps.resolveAttachDeps;
export type {};
