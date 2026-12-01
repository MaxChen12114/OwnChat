/**
 * The deploy card: pack selector, input fields, plan preview, run and rollback.
 *
 * The pack's own rules (validation, masking, rollback order) stay in `services/platform/deployer.ts`
 * and the copy stays in the host (`services/ui/settings-deploy.ts`); this module is the DOM and the
 * click sequences. Two behaviours are deliberate:
 *  - the Run button previews first and only asks for confirmation on the second click. The confirm
 *    text names the pack and the step count, and the preview lines are the executor's own plan;
 *  - a run's last state is persisted before the outcome is painted, because rollback is driven by
 *    that record alone. The journal (inside the ports) is separate and strict: it is the resume
 *    record, and a write failure must not be silent.
 *
 * One wording note: if the executor global disappears after a preview, the run/rollback path
 * refuses with an explicit "deployerSvc 未就绪" error; the old code died on
 * `undefined.run(...)` and the catch printed that TypeError. The state is unreachable in practice
 * (preview already requires the executor), and the explicit message is what the status line shows.
 *
 * @module services/ui/settings-deploy/card
 */
import type { DeployDeps, DeployPack, DeployRunResult, DeployRunState } from "./deps";
import type { DeployPorts } from "./ports";
import type { DeployState } from "./state";
import type { DeployFirstConnect } from "./first-connect";
import {
  DEPLOY_PACK_CATALOG,
  DEPLOY_STORAGE_KEYS,
  capabilityCopy,
  deployAllowed,
  deployOutcomeCopy,
  formatPlanLines,
} from "../settings-deploy";

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;

export interface DeployCard {
  /** Mount into the account slot (after the dictionary is ready) and bind the controls. */
  mountCard(): void;
  /** Preview the current inputs; true when the plan was valid. */
  preview(): boolean;
  /** Repaint the capability line and the button enablement. */
  renderProfileLine(): void;
}

/** `String(e && e.message || e)` — the one error spelling every status line used. */
function errorText(e: unknown): string {
  if (e && typeof e === "object") {
    const message = Reflect.get(e, "message");
    if (message) return String(message);
  }
  return String(e);
}

/**
 * Build the card.
 *
 * @param deps - Dictionary, dialogs, storage, executor, slot registry and the manifest.
 * @param state - The shared pack/preview/running flags.
 * @param ports - The progress log and the executor ports for a run.
 * @param firstConnect - The first-connect notice, which shares the profile line.
 */
export function createDeployCard(
  deps: DeployDeps,
  state: DeployState,
  ports: DeployPorts,
  firstConnect: DeployFirstConnect,
): DeployCard {
  const KEYS = DEPLOY_STORAGE_KEYS;
  const CATALOG = DEPLOY_PACK_CATALOG || [];

  function byId(id: string): HTMLElement | null {
    return document.getElementById(id);
  }

  function renderProfileLine(): void {
    const line = byId("deployProfileLine");
    if (!line) return;
    const manifest = deps.manifest();
    line.textContent = deps.tCopy(capabilityCopy(manifest));
    const allowed = deployAllowed(manifest);
    const note = byId("deployGateNote");
    const buttons = [byId("deployPreviewBtn"), byId("deployRunBtn"), byId("deployRollbackBtn")];
    for (let i = 0; i < buttons.length; i++) {
      const button = buttons[i];
      if (button instanceof HTMLButtonElement) button.disabled = !allowed || state.running;
    }
    if (note) {
      note.style.display = allowed ? "none" : "block";
      note.textContent = allowed ? "" : deps.t("settings.deploy.card.gate");
    }
  }

  function packRef(id: string): (typeof CATALOG)[number] | null {
    for (let i = 0; i < CATALOG.length; i++) if (CATALOG[i].id === id) return CATALOG[i];
    return null;
  }

  function selectedPackId(): string {
    const sel = byId("deployPackSel");
    const value = sel instanceof HTMLSelectElement ? sel.value : "";
    return value ? String(value) : CATALOG.length ? CATALOG[0].id : "";
  }

  function renderPackSelect(): void {
    const sel = byId("deployPackSel");
    if (!(sel instanceof HTMLSelectElement)) return;
    domSvc.clear(sel);
    for (let i = 0; i < CATALOG.length; i++) {
      const option = document.createElement("option");
      option.value = CATALOG[i].id;
      option.textContent = CATALOG[i].label;
      sel.appendChild(option);
    }
    if (CATALOG.length) sel.value = CATALOG[0].id;
  }

  function collectValues(): Record<string, string> {
    const values: Record<string, string> = {};
    const nodes = document.querySelectorAll<HTMLInputElement>("[data-deploy-input]");
    for (let i = 0; i < nodes.length; i++) {
      const id = nodes[i].getAttribute("data-deploy-input");
      if (id) values[id] = nodes[i].value == null ? "" : String(nodes[i].value);
    }
    return values;
  }

  function renderFields(): void {
    const host = byId("deployFields");
    if (!host) return;
    domSvc.clear(host);
    const pack = state.pack;
    if (!pack) return;
    for (let i = 0; i < pack.inputs.length; i++) {
      const spec = pack.inputs[i];
      const row = document.createElement("label");
      row.style.cssText = "display:flex;flex-direction:column;gap:4px;font-size:12px;color:var(--muted);";
      const name = document.createElement("span");
      name.textContent = spec.label + (spec.required ? " *" : "");
      row.appendChild(name);
      const input = document.createElement("input");
      input.type = spec.kind === "secret" ? "password" : spec.kind === "url" ? "url" : "text";
      input.setAttribute("data-deploy-input", spec.id);
      input.autocomplete = "off";
      input.spellcheck = false;
      if (spec.placeholder) input.placeholder = spec.placeholder;
      if (spec.default != null) input.value = String(spec.default);
      input.style.cssText =
        "padding:8px 10px;border-radius:6px;border:1px solid var(--border,#333);background:transparent;color:inherit;font-size:13px;";
      row.appendChild(input);
      if (spec.hint) {
        const hint = document.createElement("span");
        hint.style.cssText = "font-size:11px;color:var(--muted);line-height:1.5;";
        hint.textContent = spec.hint;
        row.appendChild(hint);
      }
      host.appendChild(row);
    }
  }

  function resetPreview(): void {
    state.previewed = false;
    const runBtn = byId("deployRunBtn");
    if (runBtn) runBtn.textContent = deps.t("settings.deploy.card.run");
  }

  function showErrors(errors: unknown): void {
    const list = Array.isArray(errors) ? errors : [];
    const lines: string[] = [];
    for (let i = 0; i < list.length; i++) {
      const item = list[i];
      const message = item && typeof item === "object" ? Reflect.get(item, "message") : undefined;
      lines.push("✗ " + (message ? String(message) : String(item)));
    }
    const status = byId("deployStatus");
    if (status) status.textContent = lines.join("\n") || deps.t("settings.deploy.status.invalidPack");
  }

  function loadPack(id: string): Promise<DeployPack | null> {
    const ref = packRef(id);
    const status = byId("deployStatus");
    if (!ref) return Promise.resolve(null);
    const deployer = deps.deployer();
    if (!deployer) {
      if (status) status.textContent = deps.t("settings.deploy.status.executorMissing");
      return Promise.resolve(null);
    }
    return fetch(ref.file, { cache: "no-store" })
      .then(function (res) {
        if (!res.ok) throw new Error("HTTP " + res.status);
        return res.text();
      })
      .then(function (text) {
        const json = JSON.parse(text);
        const validation = deployer.validatePack(json);
        if (!validation.ok) {
          showErrors(validation.errors);
          return null;
        }
        const pack = validation.pack;
        // A valid plan always carries the pack; a shaped-wrong answer falls into the catch below
        // exactly where the old `pack.description` read would have thrown.
        if (!pack) throw new Error("pack missing");
        state.pack = pack;
        renderFields();
        resetPreview();
        const desc = byId("deployPackDesc");
        if (desc) desc.textContent = pack.description || "";
        if (status) status.textContent = "";
        return pack;
      })
      .catch(function (error) {
        state.pack = null;
        renderFields();
        if (status) {
          status.textContent =
            deps.t("settings.deploy.status.packUnreadable", { file: ref.file, error: errorText(error) }) +
            "\n" +
            deps.t("settings.deploy.hint.publish");
        }
        return null;
      });
  }

  function preview(): boolean {
    const pack = state.pack;
    const deployer = deps.deployer();
    if (!pack || !deployer) return false;
    const result = deployer.plan(pack, collectValues());
    if (!result.ok) {
      showErrors(result.errors);
      state.previewed = false;
      return false;
    }
    const box = byId("deployPreview");
    if (box) {
      box.style.display = "block";
      box.textContent = formatPlanLines(result.entries)
        .map(function (copy) {
          return deps.tCopy(copy);
        })
        .join("\n");
    }
    state.previewed = true;
    const runBtn = byId("deployRunBtn");
    if (runBtn) runBtn.textContent = deps.t("settings.deploy.card.runConfirm");
    const status = byId("deployStatus");
    if (status) status.textContent = deps.t("settings.deploy.status.previewed");
    return true;
  }

  function saveRunState(result: DeployRunResult): void {
    if (!result || !result.state || !result.state.completed || !result.state.completed.length) return;
    deps.storage.set(KEYS.runState, JSON.stringify(result.state));
    deps.storage.set(
      KEYS.lastRun,
      JSON.stringify({
        packId: result.packId,
        at: Date.now(),
        profile: state.pack ? state.pack.resultProfile : "",
        baseUrl: result.state.baseUrl || "",
        ok: !!result.ok,
        stopReason: result.stopReason,
      }),
    );
  }

  function runDeploy(): void {
    if (state.running) return;
    const pack = state.pack;
    if (!pack) return;
    if (!state.previewed) {
      preview();
      return;
    }
    deps
      .confirm({
        title: deps.t("settings.deploy.confirm.runTitle", { pack: pack.name }),
        message: deps.t("settings.deploy.confirm.runMessage", { count: pack.steps.length }),
        okText: deps.t("settings.deploy.confirm.runOk"),
        danger: true,
      })
      .then(function (ok) {
        if (!ok) return;
        state.running = true;
        renderProfileLine();
        const progress = byId("deployProgress");
        if (progress) {
          progress.textContent = "";
          progress.style.display = "block";
        }
        const status = byId("deployStatus");
        if (status) status.textContent = deps.t("settings.deploy.status.running");
        const deployer = deps.deployer();
        if (!deployer) throw new Error("deployerSvc 未就绪");
        return deployer.run(pack, collectValues(), ports.build(), {}).then(function (result) {
          saveRunState(result);
          if (status) {
            const outcome = deployOutcomeCopy(result);
            status.textContent = outcome
              ? deps.tCopy(outcome.base) + (outcome.detail ? deps.t("settings.deploy.outcome.detail", { error: outcome.detail }) : "")
              : JSON.stringify(result);
          }
          if (result.ok) deps.toast(deps.t("settings.deploy.toast.done"), "ok");
          else
            deps.toast(
              result.stopReason === "verify_failed" ? deps.t("settings.deploy.toast.verifyStopped") : deps.t("settings.deploy.toast.failed"),
              "err",
            );
        }).catch(function (error) {
          if (status) status.textContent = deps.t("settings.deploy.status.exception", { error: errorText(error) });
        }).then(function () {
          state.running = false;
          resetPreview();
          renderProfileLine();
        });
      });
  }

  function rollbackDeploy(): void {
    if (state.running) return;
    const raw = deps.storage.get(KEYS.runState);
    if (!raw) {
      const status = byId("deployStatus");
      if (status) status.textContent = deps.t("settings.deploy.status.noRecord");
      return;
    }
    let record: DeployRunState | null;
    try {
      record = JSON.parse(raw);
    } catch (e) {
      record = null;
    }
    if (!record || !record.packId) return;
    // A const copy: the confirm/rollback closures below outlive this block, and a narrowed `let`
    // loses its narrowing inside a callback.
    const saved = record;
    const ref = packRef(saved.packId);
    if (!ref) {
      const s = byId("deployStatus");
      if (s) s.textContent = deps.t("settings.deploy.status.packMissing", { id: saved.packId });
      return;
    }
    deps
      .confirm({
        title: deps.t("settings.deploy.confirm.rollbackTitle", { pack: ref.label }),
        message: deps.t("settings.deploy.confirm.rollbackMessage"),
        okText: deps.t("settings.deploy.confirm.rollbackOk"),
        danger: true,
      })
      .then(function (ok) {
        if (!ok) return;
        state.running = true;
        renderProfileLine();
        const progress = byId("deployProgress");
        if (progress) {
          progress.textContent = "";
          progress.style.display = "block";
        }
        const status = byId("deployStatus");
        if (status) status.textContent = deps.t("settings.deploy.status.rollingBack");
        const ready = state.pack && state.pack.id === saved.packId ? Promise.resolve(state.pack) : loadPack(saved.packId);
        return ready
          .then(function () {
            const pack = state.pack;
            if (!pack) return null;
            const deployer = deps.deployer();
            if (!deployer) throw new Error("deployerSvc 未就绪");
            return deployer.rollback(pack, saved, collectValues(), ports.build(), {}).then(function (result) {
              if (status) {
                status.textContent = result.ok
                  ? deps.t("settings.deploy.status.rollbackDone", { ran: result.ran.length, skipped: result.skipped.length })
                  : deps.t("settings.deploy.status.rollbackFailed", {
                      error: result.errors.length ? errorText(result.errors[0]) : deps.t("common.unknownReason"),
                    });
              }
              if (result.ok) {
                deps.storage.remove(KEYS.runState);
                deps.storage.remove(KEYS.lastRun);
                deps.toast(deps.t("settings.deploy.toast.rollbackDone"), "ok");
              } else {
                deps.toast(deps.t("settings.deploy.toast.rollbackFailed"), "err");
              }
            });
          })
          .catch(function (error) {
            if (status) status.textContent = deps.t("settings.deploy.status.rollbackException", { error: errorText(error) });
          })
          .then(function () {
            state.running = false;
            renderProfileLine();
          });
      });
  }

  function mountCard(): void {
    deps.copyReady(mountCardNow);
  }

  function mountCardNow(): void {
    if (byId("deployCard")) {
      renderProfileLine();
      firstConnect.render();
      return;
    }
    const slot = deps.slot();
    const picked = slot ? slot.pick("setAccountSlot") : null;
    if (!picked || byId("deployCard")) return;
    if (slot) {
      try {
        slot.claim({ cardId: "deployCard", slotId: "setAccountSlot" });
      } catch (e) {
        /* claim is bookkeeping */
      }
    }

    const card = document.createElement("div");
    card.className = "card";
    card.id = "deployCard";
    card.innerHTML =
      '<h4><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12"/><path d="M8 7l4-4 4 4"/><path d="M4 14v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"/></svg>' +
      deps.t("settings.deploy.card.title") +
      "</h4>" +
      "<p>" +
      deps.t("settings.deploy.card.intro") +
      "</p>" +
      '<div id="deployProfileLine" style="font-size:11px;color:var(--muted);margin:6px 0;"></div>' +
      '<div id="deployFirstConnect" style="display:none;"><div id="deployFirstConnectTitle" style="font-size:13px;font-weight:700;"></div><div id="deployFirstConnectWarning" style="font-size:11px;color:var(--muted);line-height:1.6;margin:4px 0;"></div><div class="btns" id="deployFirstConnectBtns" style="flex-wrap:wrap;"></div></div>' +
      '<div class="rowline" style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:8px;"><label for="deployPackSel" style="font-size:12px;color:var(--muted);">' +
      deps.t("settings.deploy.card.target") +
      '</label><select id="deployPackSel" style="flex:1;max-width:220px;padding:6px 8px;border-radius:6px;border:1px solid var(--border,#333);background:transparent;color:inherit;font-size:12px;"></select></div>' +
      '<div id="deployPackDesc" style="font-size:11px;color:var(--muted);line-height:1.6;margin-top:6px;"></div>' +
      '<div id="deployFields" style="display:flex;flex-direction:column;gap:8px;margin-top:8px;"></div>' +
      '<div class="btns" style="margin-top:10px;flex-wrap:wrap;"><button class="smallbtn" id="deployPreviewBtn" type="button">' +
      deps.t("settings.deploy.card.preview") +
      '</button><button class="smallbtn" id="deployRunBtn" type="button">' +
      deps.t("settings.deploy.card.run") +
      '</button><button class="smallbtn danger" id="deployRollbackBtn" type="button">' +
      deps.t("settings.deploy.card.rollback") +
      "</button></div>" +
      '<div id="deployGateNote" style="display:none;font-size:11px;color:var(--muted);margin-top:6px;"></div>' +
      '<pre id="deployPreview" style="display:none;white-space:pre-wrap;word-break:break-word;font-size:11px;line-height:1.6;background:rgba(127,127,127,.08);border-radius:8px;padding:8px;margin-top:8px;max-height:260px;overflow:auto;"></pre>' +
      '<pre id="deployProgress" style="display:none;white-space:pre-wrap;word-break:break-word;font-size:11px;line-height:1.6;background:rgba(127,127,127,.08);border-radius:8px;padding:8px;margin-top:8px;max-height:220px;overflow:auto;"></pre>' +
      '<div id="deployStatus" style="font-size:11px;color:var(--muted);line-height:1.6;margin-top:8px;"></div>';
    if (!(picked instanceof HTMLElement)) return;
    picked.appendChild(card);

    renderPackSelect();
    renderProfileLine();
    firstConnect.render();

    const select = byId("deployPackSel");
    if (select) select.addEventListener("change", function () {
      state.pack = null;
      resetPreview();
      loadPack(selectedPackId());
    });
    const fields = byId("deployFields");
    if (fields) fields.addEventListener("input", function () {
      resetPreview();
    });
    const previewBtn = byId("deployPreviewBtn");
    if (previewBtn) previewBtn.addEventListener("click", function () {
      preview();
    });
    const runBtn = byId("deployRunBtn");
    if (runBtn) runBtn.addEventListener("click", function () {
      runDeploy();
    });
    const rollbackBtn = byId("deployRollbackBtn");
    if (rollbackBtn) rollbackBtn.addEventListener("click", function () {
      rollbackDeploy();
    });
    const firstBtns = byId("deployFirstConnectBtns");
    if (firstBtns) firstBtns.addEventListener("click", function (event) {
      const target = event.target instanceof Element ? event.target.closest("[data-deploy-choice]") : null;
      if (!target) return;
      firstConnect.apply(target.getAttribute("data-deploy-choice"));
    });

    firstConnect.subscribeManifest();
    loadPack(selectedPackId());
  }

  return { mountCard: mountCard, preview: preview, renderProfileLine: renderProfileLine };
}
