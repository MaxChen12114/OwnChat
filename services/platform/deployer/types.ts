/**
 * The deploy executor's declaration surface: the pack model, the ports, the result shapes.
 *
 * Why these live apart from the assembly: every consumer (the settings card, the first-connect
 * choice, the tests) names the same pack/plan/run shapes, and the executor's own modules share
 * them implicitly in the emitted IIFE. Keeping the declarations in one file makes the contract
 * readable without walking the execution code, and the host re-exports them so an importer still
 * writes `from "../platform/deployer"`.
 * @module services/platform/deployer/types
 */

/** Step kinds the executor understands. `verify` is an HTTP step whose failure stops the run. */
export type DeployStepKind = "http" | "command" | "verify" | "profile";

/** Input field kinds. `secret` is about masking and journal exclusion, not storage policy. */
export type DeployInputKind = "text" | "secret" | "url" | "path";

/** Action kinds shared by steps and their inverses. */
export type DeployActionKind = "http" | "command" | "profile";

export interface DeployInputSpec {
  readonly id: string;
  readonly label: string;
  readonly kind?: DeployInputKind;
  readonly required?: boolean;
  readonly default?: string;
  readonly hint?: string;
  readonly placeholder?: string;
}

export interface DeployAction {
  readonly kind: DeployActionKind;
  readonly method?: string;
  readonly url?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: unknown;
  readonly expect?: readonly number[];
  readonly expectJson?: unknown;
  readonly command?: string;
  readonly args?: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
  readonly stdin?: string;
  readonly cwd?: string;
  readonly timeoutMs?: number;
  readonly profile?: string;
  readonly baseUrl?: string;
}

export interface DeployStep {
  readonly id: string;
  readonly title: string;
  readonly kind: DeployStepKind;
  /** Input id; the step is skipped when its resolved value is empty. */
  readonly when?: string;
  readonly action: DeployAction;
  /** Capture key → JSON path into an HTTP response body (or command stdout when path is `stdout`). */
  readonly capture?: Readonly<Record<string, string>>;
  readonly secret?: boolean;
  readonly irreversible?: boolean;
  readonly inverse?: DeployAction;
  readonly note?: string;
}

export interface DeployPack {
  readonly id: string;
  readonly name: string;
  readonly version: 1;
  readonly target: string;
  /** Profile written to the host record when the pack finishes (`account` / `selfhost` / …). */
  readonly resultProfile: string;
  readonly description?: string;
  readonly inputs: readonly DeployInputSpec[];
  readonly steps: readonly DeployStep[];
  readonly notes?: readonly string[];
}

export interface DeployIssue {
  readonly code: string;
  readonly message: string;
  readonly stepId?: string;
  readonly field?: string;
}

export interface DeployPackValidation {
  readonly ok: boolean;
  readonly pack: DeployPack | null;
  readonly errors: readonly DeployIssue[];
  readonly warnings: readonly DeployIssue[];
}

export interface DeployInputValidation {
  readonly ok: boolean;
  readonly values: Readonly<Record<string, string>>;
  readonly errors: readonly DeployIssue[];
  readonly warnings: readonly DeployIssue[];
}

export interface DeployHttpCall {
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string | null;
  readonly timeoutMs: number;
}

export interface DeployHttpResult {
  readonly status: number;
  readonly body: string;
}

export interface DeployCommandCall {
  readonly command: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly stdin: string;
  readonly cwd: string;
  readonly timeoutMs: number;
}

export interface DeployCommandResult {
  readonly code: number;
  readonly stdout?: string;
  readonly stderr?: string;
}

export interface DeployHandoffCall {
  readonly packId: string;
  readonly profile: string;
  readonly baseUrl: string;
}

export interface DeployJournalState {
  readonly packId: string;
  readonly version: 1;
  readonly startedAt: number;
  readonly updatedAt: number;
  readonly completed: readonly DeployStepRecord[];
  readonly failedStep?: string;
  readonly resultProfile?: string;
  readonly baseUrl?: string;
}

export interface DeployStepRecord {
  readonly stepId: string;
  readonly at: number;
  readonly captures: Readonly<Record<string, string>>;
}

export type DeployEventType =
  | "run/start"
  | "step/start"
  | "step/end"
  | "step/skip"
  | "step/error"
  | "verify/fail"
  | "journal/error"
  | "rollback/start"
  | "rollback/end"
  | "rollback/skip"
  | "run/end";

export interface DeployEvent {
  readonly type: DeployEventType;
  readonly packId: string;
  readonly stepId?: string;
  readonly index?: number;
  readonly total?: number;
  readonly title?: string;
  readonly message?: string;
  readonly at: number;
}

/** Ports are per call: the same pack can run in a browser, a Node test or the desktop shell. */
export interface DeployPorts {
  http?: (call: DeployHttpCall) => Promise<DeployHttpResult> | DeployHttpResult;
  command?: (call: DeployCommandCall) => Promise<DeployCommandResult> | DeployCommandResult;
  handoff?: (call: DeployHandoffCall) => Promise<void> | void;
  journal?: {
    load?: (packId: string) => Promise<unknown> | unknown;
    save?: (state: DeployJournalState) => Promise<void> | void;
    clear?: (packId: string) => Promise<void> | void;
  };
  now?: () => number;
  onEvent?: (event: DeployEvent) => void;
}

export type DeployStopReason =
  | "done"
  | "dry_run"
  | "verify_failed"
  | "step_failed"
  | "invalid"
  | "aborted";

export interface DeployPlanEntry {
  readonly stepId: string;
  readonly title: string;
  readonly kind: DeployStepKind;
  readonly preview: string;
  readonly inverse?: string;
  readonly skipped?: string;
  readonly secret: boolean;
  readonly note?: string;
}

export interface DeployPlanResult {
  readonly ok: boolean;
  readonly packId: string;
  readonly entries: readonly DeployPlanEntry[];
  readonly errors: readonly DeployIssue[];
  readonly warnings: readonly DeployIssue[];
}

export interface DeployRunResult {
  readonly ok: boolean;
  readonly packId: string;
  readonly stopReason: DeployStopReason;
  readonly state: DeployJournalState;
  readonly planned?: readonly DeployPlanEntry[];
  readonly errors: readonly DeployIssue[];
  readonly warnings: readonly DeployIssue[];
  readonly failedStep?: string;
}

export interface DeployRollbackEntry {
  readonly stepId: string;
  readonly inverse: string;
}

export interface DeployRollbackSkip {
  readonly stepId: string;
  readonly reason: string;
}

export interface DeployRollbackResult {
  readonly ok: boolean;
  readonly packId: string;
  readonly stopReason: "done" | "invalid" | "rollback_failed";
  readonly ran: readonly DeployRollbackEntry[];
  readonly skipped: readonly DeployRollbackSkip[];
  readonly errors: readonly DeployIssue[];
}

export interface DeployOptions {
  readonly dryRun?: boolean;
  readonly resume?: unknown;
  readonly signal?: unknown;
}

export interface Deployer {
  readonly v: 1;
  validatePack(input: unknown): DeployPackValidation;
  validateInputs(pack: unknown, values: unknown): DeployInputValidation;
  plan(pack: unknown, inputs: unknown): DeployPlanResult;
  run(pack: unknown, inputs: unknown, ports: unknown, opts?: unknown): Promise<DeployRunResult>;
  rollback(pack: unknown, state: unknown, inputs: unknown, ports: unknown, opts?: unknown): Promise<DeployRollbackResult>;
}
