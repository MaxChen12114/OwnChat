/**
 * The four ports the deploy executor runs on, plus the progress log it writes into.
 *
 * Every port is a real-world edge, so each one lives here instead of in the card: the verify HTTP
 * call goes through the capability kernel's transport when it is up and falls back to plain fetch
 * when the manifest has not applied yet; the command port refuses environments the shell cannot run
 * (a wrangler call without its token would come back as a confusing upstream 401); the handoff
 * hands the chosen base URL to the shell bridge; the journal is strict on save, because a
 * quota/private-mode failure must reach the executor so it can tell the user resume is unavailable.
 *
 * The progress lines are model-facing copy assembled from the `settings.deploy.event.*` keys, so
 * the classification lives here and the wording lives in the dictionary.
 *
 * @module services/ui/settings-deploy/ports
 */
import type { DeployDeps } from "./deps";
import { textOf } from "./deps";
import { DEPLOY_STORAGE_KEYS } from "../settings-deploy";

/** One HTTP request the executor issues (verify / probe steps). */
export interface DeployHttpCall {
  readonly method: string;
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body?: string;
  readonly timeoutMs?: number;
}

/** One shell command the executor issues (wrangler / docker compose). */
export interface DeployCommandCall {
  readonly command: string;
  readonly args?: string[];
  readonly cwd?: string;
  readonly env?: Record<string, string>;
  readonly stdin?: string;
  readonly timeoutMs?: number;
}

/** The handoff step's payload: where the deployed service answers. */
export interface DeployHandoffCall {
  readonly packId: string;
  readonly profile: string;
  readonly baseUrl?: string;
}

/** One progress event the executor emits; the strings are the model-visible log. */
export interface DeployEvent {
  readonly type: string;
  at?: number;
  index?: number | null;
  total?: number;
  title?: string;
  stepId?: string;
  message?: string;
  readonly [key: string]: unknown;
}

/** A journalled run: `packId` plus the executor's own capture fields. */
export interface DeployJournalState {
  packId: string;
  readonly [key: string]: unknown;
}

export interface DeployJournal {
  load(packId: string): unknown;
  save(state: DeployJournalState): void;
  clear(packId: string): void;
}

/** The object handed to `deployerSvc.run`/`rollback` as its ports argument. */
export interface DeployExecutorPorts {
  http(call: DeployHttpCall): Promise<{ status: number; body: string }>;
  command(call: DeployCommandCall): Promise<{ code: number; stdout?: string; stderr: string }>;
  handoff(call: DeployHandoffCall): void;
  journal: DeployJournal;
  now(): number;
  onEvent(event: DeployEvent): void;
}

export interface DeployPorts {
  /** Build a fresh ports object for one run (the executor may be called twice in a session). */
  build(): DeployExecutorPorts;
  /** Append one line to the progress box, scrolled to the bottom. */
  appendProgress(line: string): void;
  /** Render one executor event as a progress line. */
  eventLine(event: DeployEvent): string;
}

/** Shallow copy into a record view; every read below is a typeof check on a field. */
function recordOf(value: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const entries = Object.entries(value);
    for (let i = 0; i < entries.length; i++) out[entries[i][0]] = entries[i][1];
  }
  return out;
}

/** `String(e && e.message || e)` — the one error spelling the command port used. */
function errorText(e: unknown): string {
  if (e && typeof e === "object") {
    const message = Reflect.get(e, "message");
    if (message) return String(message);
  }
  return String(e);
}

/** A deadline wrapper: settle or reject within `ms`, always clearing the timer. */
function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>(function (resolve, reject) {
    const timer = setTimeout(function () {
      reject(new Error(message));
    }, ms);
    promise.then(
      function (value) {
        clearTimeout(timer);
        resolve(value);
      },
      function (error) {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * Build the ports over resolved page ports and the shared state.
 *
 * @param deps - The transport, shell, storage, dictionary and dialogs.
 */
export function createDeployPorts(deps: DeployDeps): DeployPorts {
  function appendProgress(line: string): void {
    const box = document.getElementById("deployProgress");
    if (!box) return;
    box.style.display = "block";
    box.textContent += (box.textContent ? "\n" : "") + line;
    box.scrollTop = box.scrollHeight;
  }

  function eventLine(event: DeployEvent): string {
    let time = "";
    try {
      const locale = deps.lang() === "en" ? "en-US" : "zh-CN";
      time = new Date(event.at || Date.now()).toLocaleTimeString(locale, { hour12: false });
    } catch (e) {
      time = "";
    }
    const head = time ? time + " " : "";
    const title = event.title || event.stepId || "";
    const messageSuffix = (key: string) => (event.message ? deps.t(key, { text: event.message }) : "");
    if (event.type === "run/start") return head + deps.t("settings.deploy.event.runStart", { message: messageSuffix("settings.deploy.event.detail") });
    if (event.type === "step/start") {
      if (event.index == null) return head + deps.t("settings.deploy.event.stepStartBare", { title: title, message: messageSuffix("settings.deploy.event.detailDash") });
      return head + deps.t("settings.deploy.event.stepStart", {
        index: event.index + 1,
        total: event.total != null ? event.total : "",
        title: title,
        message: messageSuffix("settings.deploy.event.detailDash"),
      });
    }
    if (event.type === "step/end") return head + deps.t("settings.deploy.event.stepEnd", { title: title, message: messageSuffix("settings.deploy.event.detailParen") });
    if (event.type === "step/skip") return head + deps.t("settings.deploy.event.stepSkip", { title: title, message: messageSuffix("settings.deploy.event.detailParen") });
    if (event.type === "step/error") return head + deps.t("settings.deploy.event.stepError", { title: title, error: event.message || deps.t("settings.deploy.event.failed") });
    if (event.type === "verify/fail") return head + deps.t("settings.deploy.event.verifyFail", { error: event.message || "" });
    if (event.type === "journal/error") return head + deps.t("settings.deploy.event.journalError", { error: event.message || "" });
    if (event.type === "rollback/start") return head + deps.t("settings.deploy.event.rollbackStart", { count: event.total || 0 });
    if (event.type === "rollback/skip") return head + deps.t("settings.deploy.event.rollbackSkip", { step: event.stepId || "", message: event.message || "" });
    if (event.type === "rollback/end") return head + deps.t("settings.deploy.event.rollbackEnd", { message: messageSuffix("settings.deploy.event.detailColon") });
    if (event.type === "run/end") return head + deps.t("settings.deploy.event.runEnd", { message: messageSuffix("settings.deploy.event.detailColon") });
    return head + event.type + messageSuffix("settings.deploy.event.detailColon");
  }

  function httpPort(call: DeployHttpCall): Promise<{ status: number; body: string }> {
    const transport = deps.transport();
    let work: Promise<{ status: number; body: string }>;
    if (transport) {
      // Verify goes through the capability kernel's transport when it is up (the seam the plan
      // asks for), and falls back to plain fetch when the manifest has not applied yet.
      work = transport
        .send({
          method: call.method,
          url: call.url,
          headers: call.headers,
          body: call.body == null ? undefined : call.body,
        })
        .then(function (res) {
          return res.text().then(function (body) {
            return { status: res.status, body: body };
          });
        });
    } else {
      let controller: AbortController | null = null;
      try {
        controller = new AbortController();
      } catch (e) {
        controller = null;
      }
      const init: RequestInit = { method: call.method, headers: call.headers, cache: "no-store" };
      if (call.body != null) init.body = call.body;
      if (controller) init.signal = controller.signal;
      const ctrl = controller;
      work = fetch(call.url, init).then(function (res) {
        return res.text().then(function (body) {
          return { status: res.status, body: body };
        });
      });
      if (ctrl) setTimeout(function () {
        try {
          ctrl.abort();
        } catch (e) {
          /* already done */
        }
      }, call.timeoutMs);
    }
    return withTimeout(work, (call.timeoutMs || 30000) + 1000, deps.t("settings.deploy.port.timeout"));
  }

  function commandPort(call: DeployCommandCall): Promise<{ code: number; stdout?: string; stderr: string }> {
    const shell = deps.invoke();
    if (!shell) {
      return Promise.resolve({ code: -1, stderr: deps.t("settings.deploy.port.commandWebOnly") });
    }
    const envKeys = call.env ? Object.keys(call.env) : [];
    if (envKeys.length || call.stdin || "") {
      // The shell's local_run_command has no env/stdin yet. Fail loudly instead of running
      // wrangler without its token, which would produce a confusing upstream 401.
      return Promise.resolve({ code: -1, stderr: deps.t("settings.deploy.port.commandEnvUnsupported") });
    }
    return shell("local_run_command", {
      cmd: call.command,
      args: call.args && call.args.length ? Array.prototype.slice.call(call.args) : null,
      cwd: call.cwd || null,
      timeoutMs: call.timeoutMs || null,
    }).then(
      function (result) {
        const record = recordOf(result);
        const ok = record.ok === true;
        const code = ok ? 0 : typeof record.exitCode === "number" ? record.exitCode : 1;
        return { code: code, stdout: textOf(record.stdout), stderr: textOf(record.stderr) };
      },
      function (error) {
        return { code: -1, stderr: errorText(error) };
      },
    );
  }

  function handoffPort(call: DeployHandoffCall): void {
    deps.storage.set(
      DEPLOY_STORAGE_KEYS.hostConfig,
      JSON.stringify({
        packId: call.packId,
        profile: call.profile,
        baseUrl: call.baseUrl,
        at: Date.now(),
      }),
    );
    appendProgress(
      deps.t("settings.deploy.progress.handoff", {
        profile: call.profile,
        base: call.baseUrl ? deps.t("settings.deploy.progress.handoffBase", { base: call.baseUrl }) : "",
      }),
    );
  }

  function journalKey(packId: string): string {
    return "cfw_deploy_journal_v1::" + packId;
  }

  function journalPort(): DeployJournal {
    return {
      load: function (packId: string) {
        const raw = deps.storage.get(journalKey(packId));
        if (!raw) return null;
        try {
          return JSON.parse(raw);
        } catch (e) {
          return null;
        }
      },
      save: function (state: DeployJournalState) {
        // Strict on purpose: a quota/private-mode failure must reach the executor so it can tell
        // the user resume is unavailable.
        deps.storage.setStrict(journalKey(state.packId), JSON.stringify(state));
      },
      clear: function (packId: string) {
        deps.storage.remove(journalKey(packId));
      },
    };
  }

  function build(): DeployExecutorPorts {
    return {
      http: httpPort,
      command: commandPort,
      handoff: handoffPort,
      journal: journalPort(),
      now: function () {
        return Date.now();
      },
      onEvent: function (event: DeployEvent) {
        appendProgress(eventLine(event));
      },
    };
  }

  return { build: build, appendProgress: appendProgress, eventLine: eventLine };
}
