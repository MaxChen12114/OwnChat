/**
 * The first-connect notice: "this host is not the one you last used — keep local, take the host's
 * copy, or merge", with the backup-first rule and the three-way choice.
 *
 * Why the decision lives in core and the copy lives here: `core/runtime-manifest.ts`'s
 * `planFirstConnect` decides whether this *is* a new host and which choice is destructive; this
 * module turns the warning code into addressed copy, renders the buttons and applies the choice.
 * The choice is recorded **before** any sync action, because `pullOnStartup` may reload the page —
 * an unrecorded decision would ask again on the next boot.
 *
 * Boot rule: the notice cannot decide anything until `/api/runtime` applies, and boot must not wait
 * for the network. So the probe retries (bounded, 40 x 250ms) and also subscribes to the manifest,
 * closing the race where the answer lands between the check and the subscription.
 *
 * @module services/ui/settings-deploy/first-connect
 */
import type { DeployDeps, DeployFirstConnectPlan } from "./deps";
import type { DeployPorts } from "./ports";
import type { DeployState } from "./state";
import type { DeployCard } from "./card";
import { DEPLOY_STORAGE_KEYS, firstConnectChoiceCopy, firstConnectView } from "../settings-deploy";

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;

export interface DeployFirstConnect {
  /** Repaint the notice from the current pending/host keys and the manifest. */
  render(): void;
  /** Apply one choice (`local` / `host` / `merge`) after the backup dialog. */
  apply(choice: unknown): void;
  /** Install the manifest subscription once; the profile line and the notice repaint on change. */
  subscribeManifest(): void;
  /** Boot decision: if the manifest is present, decide now; otherwise retry/subscribe. */
  check(): void;
  /** The bounded wait-for-manifest probe, started once by the adapter. */
  boot(): void;
}

/** `String(e && e.message || e)` — the spelling every failure toast in this module used. */
function errorText(e: unknown): string {
  if (e && typeof e === "object") {
    const message = Reflect.get(e, "message");
    if (message) return String(message);
  }
  return String(e);
}

/**
 * Build the first-connect half.
 *
 * @param deps - Storage, backup/sync, the plan function and the dialogs.
 * @param state - The shared `wiredManifest` flag.
 * @param ports - The progress log (the backup outcome is appended there).
 * @param card - Late-bound accessor: the card exists after this factory, and only its profile line
 *   is shared (the manifest subscription repaints both).
 */
export function createDeployFirstConnect(
  deps: DeployDeps,
  state: DeployState,
  ports: DeployPorts,
  card: () => DeployCard | null,
): DeployFirstConnect {
  const KEYS = DEPLOY_STORAGE_KEYS;

  function byId(id: string): HTMLElement | null {
    return document.getElementById(id);
  }

  /** The card's capability line, when the card has been built. */
  function profileLine(): void {
    const current = card();
    if (current) current.renderProfileLine();
  }

  /**
   * The notice is about the page that is open *now*, never about a stale pending value: coming back
   * to the previously recorded host must hide the notice instead of offering a choice for a host
   * that is no longer on screen.
   */
  function firstConnectPlan(): DeployFirstConnectPlan | null {
    const current = deps.hostKey();
    const previous = deps.storage.get(KEYS.host) || "";
    if (!current || !previous) return null;
    return deps.planFirstConnect(current, previous, !!deps.backup());
  }

  function render(): void {
    const box = byId("deployFirstConnect");
    if (!box) return;
    const plan = firstConnectPlan();
    if (!plan || !plan.isNewHost) {
      // A pending host from an earlier visit is stale once we are back on the recorded host.
      if (deps.storage.get(KEYS.pending)) deps.storage.remove(KEYS.pending);
      box.style.display = "none";
      return;
    }
    const current = deps.hostKey();
    if (current && deps.storage.get(KEYS.pending) !== current) deps.storage.set(KEYS.pending, current);

    const view = firstConnectView(plan);
    box.style.display = "block";
    box.style.border = "1px solid var(--danger-border, rgba(232,96,125,.45))";
    box.style.background = "var(--danger-soft, rgba(232,96,125,.10))";
    box.style.borderRadius = "10px";
    box.style.padding = "10px";
    box.style.margin = "8px 0";
    const title = byId("deployFirstConnectTitle");
    if (title) title.textContent = deps.tCopy(view.title);
    const warning = byId("deployFirstConnectWarning");
    if (warning) {
      const warningText = view.warning ? deps.tCopy(view.warning) : "";
      warning.textContent = warningText;
      warning.style.display = warningText ? "block" : "none";
    }
    const host = byId("deployFirstConnectBtns");
    if (!host) return;
    domSvc.clear(host);
    for (let i = 0; i < view.options.length; i++) {
      const option = view.options[i];
      const button = document.createElement("button");
      button.type = "button";
      button.className = "smallbtn" + (option.destructive ? " danger" : "");
      button.textContent = deps.tCopy(option.title);
      button.title = deps.tCopy(option.detail);
      button.setAttribute("data-deploy-choice", option.id);
      host.appendChild(button);
    }
  }

  /**
   * The three-way choice. backupSvc is a deferred module (2026-12-16 boot 分层) while this notice
   * renders at boot, so the settings group loads first — otherwise an unloaded backupSvc would be
   * reported as "this host has no backup" and skip the safety copy. A failed load continues anyway:
   * the no-backup confirm is the correct fail-safe answer.
   */
  function apply(choice: unknown): void {
    deps.ensureGroup("settings").then(function () { render(); applyNow(choice); }, function () { applyNow(choice); });
  }

  function applyNow(choice: unknown): void {
    const pending = deps.storage.get(KEYS.pending);
    const current = deps.hostKey();
    // The buttons can outlive the visit that created them: a pending host that is not the one open
    // now must not overwrite the recorded host with a stale value.
    if (!pending || !current || pending !== current) {
      if (pending) deps.storage.remove(KEYS.pending);
      render();
      return;
    }
    const backup = deps.backup();
    let backupStep: Promise<boolean>;
    if (backup) {
      const choiceCopy = firstConnectChoiceCopy(choice);
      backupStep = deps
        .confirm({
          title: deps.t("settings.deploy.firstConnect.backupTitle"),
          message: deps.t("settings.deploy.firstConnect.backupMessage", {
            choice: choiceCopy ? deps.tCopy(choiceCopy) : String(choice),
          }),
          okText: deps.t("settings.deploy.firstConnect.backupOk"),
        })
        .then(function (ok) {
          if (!ok) return false;
          return Promise.resolve()
            .then(backup)
            .then(
              function () {
                ports.appendProgress(deps.t("settings.deploy.firstConnect.backupDone"));
                return true;
              },
              function (error) {
                return deps.alert(deps.t("settings.deploy.firstConnect.backupFailed", { error: errorText(error) })).then(function () {
                  return false;
                });
              },
            );
        });
    } else {
      backupStep = deps.confirm({
        title: deps.t("settings.deploy.firstConnect.noBackupTitle"),
        message: deps.t("settings.deploy.firstConnect.noBackupMessage"),
        okText: deps.t("settings.deploy.firstConnect.noBackupOk"),
        danger: true,
      });
    }
    backupStep.then(function (go) {
      if (!go) return;
      // Record the decision before any sync action, because pullOnStartup may reload the page.
      deps.storage.set(KEYS.host, pending);
      deps.storage.set(KEYS.choice, JSON.stringify({ host: pending, choice: choice, at: Date.now() }));
      deps.storage.remove(KEYS.pending);
      render();
      const sync = deps.sync();
      const done = function (text: string): void {
        deps.toast(text, "ok");
        const status = byId("deployStatus");
        if (status) status.textContent = text;
      };
      if (choice === "local") {
        const getStatus = sync ? sync.getStatus : undefined;
        const pushNow = sync ? sync.pushNow : undefined;
        let syncStatus: { hasToken?: boolean } | null = null;
        try {
          syncStatus = getStatus ? getStatus() : null;
        } catch (e) {
          syncStatus = null;
        }
        if (pushNow && syncStatus && syncStatus.hasToken) {
          Promise.resolve().then(function () {
            return pushNow();
          }).then(
            function () {
              done(deps.t("settings.deploy.firstConnect.localDone"));
            },
            function (error) {
              done(deps.t("settings.deploy.firstConnect.localUploadFailed", { error: errorText(error) }));
            },
          );
        } else {
          done(deps.t("settings.deploy.firstConnect.localOffline"));
        }
        return;
      }
      const pullOnStartup = sync ? sync.pullOnStartup : undefined;
      if (pullOnStartup) {
        Promise.resolve().then(function () {
          return pullOnStartup();
        }).then(
          function () {
            done(choice === "merge" ? deps.t("settings.deploy.firstConnect.mergeDone") : deps.t("settings.deploy.firstConnect.hostDone"));
          },
          function (error) {
            done(deps.t("settings.deploy.firstConnect.pullFailed", { error: errorText(error) }));
          },
        );
      } else {
        done(deps.t("settings.deploy.firstConnect.syncMissing"));
      }
    });
  }

  function subscribeManifest(): void {
    if (state.wiredManifest) return;
    const unsubscribe = deps.manifestOnChange(function () {
      profileLine();
      render();
    });
    if (!unsubscribe) return;
    state.wiredManifest = true;
  }

  function check(): void {
    profileLine();
    subscribeManifest();
    const current = deps.hostKey();
    if (!current) return;
    const previous = deps.storage.get(KEYS.host) || "";
    if (!previous) {
      // First ever connection: nothing to choose, record the host so the next one is comparable.
      deps.storage.set(KEYS.host, current);
      deps.storage.remove(KEYS.pending);
      render();
      return;
    }
    const plan = deps.planFirstConnect(current, previous, !!deps.backup());
    if (plan && plan.isNewHost) {
      const announced = deps.storage.get(KEYS.pending) || "";
      deps.storage.set(KEYS.pending, current);
      // Toast once per detected host. A pending value equal to the current host means a previous
      // launch already announced this exact switch and the user has not resolved it yet; repeating
      // the popup on every boot is the nag this guard removes. The card notice stays visible.
      if (announced !== current) deps.toast(deps.t("settings.deploy.toast.newHost"), "warn");
    } else if (plan && previous !== current) {
      // Same host, older spelling (`origin|adapter` stores from before 2026-12-10): upgrade the
      // stored value silently. Treating the format change as a new host is what made the popup
      // reappear on every launch after the identity stopped carrying the DB adapter.
      deps.storage.set(KEYS.host, current);
      deps.storage.remove(KEYS.pending);
    }
    render();
  }

  // Boot: wait (bounded) for the runtime manifest, then decide whether this is a new host.
  function boot(): void {
    let tries = 0;
    function step(): void {
      if (deps.manifest()) {
        check();
        return;
      }
      let fired = false;
      let off: () => void = function () {};
      const unsubscribe = deps.manifestOnChange(function () {
        if (fired) return;
        fired = true;
        try {
          off();
        } catch (e) {
          /* one-shot */
        }
        check();
      });
      if (unsubscribe) {
        off = unsubscribe;
        // Close the race: the manifest may have arrived between the check above and the
        // subscription. Re-check once and consume the subscription if it already did.
        if (deps.manifest() && !fired) {
          fired = true;
          try {
            off();
          } catch (e) {
            /* one-shot */
          }
          check();
        }
        return;
      }
      tries++;
      if (tries < 40) setTimeout(step, 250);
    }
    if (typeof document === "undefined") return;
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", step);
    else step();
  }

  return { render: render, apply: apply, subscribeManifest: subscribeManifest, check: check, boot: boot };
}
