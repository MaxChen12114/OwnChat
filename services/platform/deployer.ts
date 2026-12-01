/**
 * Deploy executor: one declarative pack in, one ordered, resumable, reversible run out.
 *
 * Why this is not the B7 workflow runner: a workflow step calls a model or a tool and produces
 * text; a deploy step provisions remote resources whose undo is a DELETE on the thing it just
 * created. Hence the three properties this file exists for:
 *   · verify is a step with a hard stop — a failed health check ends the run, later steps never
 *     see the light, and the state is left resumable;
 *   · every mutating step may carry an `inverse`, and rollback walks the COMPLETED steps backwards
 *     (the only order that can undo nested resources: a namespace after its keys, a database
 *     after the script that used it);
 *   · the journal records completed steps plus their captures, so a dropped connection resumes at
 *     the first incomplete step instead of creating a second KV namespace.
 *
 * Dry run is the same code path with every port replaced by a preview: it resolves the pack,
 * interpolates variables, and renders each action with secret values masked. It never calls a
 * port, never touches the journal and never writes anything.
 *
 * Boundary: no fetch, no DOM, no localStorage, no process. HTTP, commands, the journal and the
 * host hand-off arrive as per-call ports. Credentials are inputs marked `kind: "secret"`; they are
 * interpolated for execution but masked in every preview and never written to the journal (only
 * captures are). A missing reference is a validation error before any step runs — a typo must not
 * produce a half-provisioned host.
 *
 * The declaration surface and the four execution phases live one directory down
 * (services/platform/deployer/): values.ts narrows unknown JSON, validate.ts gates the pack,
 * plan.ts renders previews, journal.ts owns resume state and port bridges, execute.ts runs one
 * step, run.ts and rollback.ts are the two walks. This host only assembles them, so the emitted
 * artifact and its export bridge (`DEPLOY_STEP_KINDS`, `validateDeployPack`,
 * `validateDeployInputs`, `createDeployer`) stay exactly what they were.
 * @module services/platform/deployer
 */

import type { DeployInputValidation, DeployPackValidation, DeployStepKind, Deployer } from "./deployer/types";
import { runDeploy } from "./deployer/run";
import { rollbackDeploy } from "./deployer/rollback";
import { planDeploy } from "./deployer/plan";
import { validateInputsOf, validatePackOf } from "./deployer/validate";

export type {
  DeployAction,
  DeployActionKind,
  DeployCommandCall,
  DeployCommandResult,
  DeployEvent,
  DeployEventType,
  DeployHandoffCall,
  DeployHttpCall,
  DeployHttpResult,
  DeployInputKind,
  DeployInputSpec,
  DeployInputValidation,
  DeployIssue,
  DeployJournalState,
  DeployOptions,
  DeployPack,
  DeployPackValidation,
  DeployPlanEntry,
  DeployPlanResult,
  DeployPorts,
  DeployRollbackEntry,
  DeployRollbackResult,
  DeployRollbackSkip,
  DeployRunResult,
  DeployStep,
  DeployStepKind,
  DeployStepRecord,
  DeployStopReason,
  Deployer,
} from "./deployer/types";

/** Runtime list of the kinds; the validator and the tests iterate this, not a second copy. */
export const DEPLOY_STEP_KINDS: readonly DeployStepKind[] = ["http", "command", "verify", "profile"];

/** The public pack validator; the run loop uses the same function through its module. */
export function validateDeployPack(input: unknown): DeployPackValidation {
  return validatePackOf(input);
}

/** The public input resolver; the run loop uses the same function through its module. */
export function validateDeployInputs(pack: unknown, values: unknown): DeployInputValidation {
  return validateInputsOf(pack, values);
}

/** Build the deployer. One instance per page; calls are independent and carry their own ports. */
export function createDeployer(): Deployer {
  return {
    v: 1,
    validatePack: validateDeployPack,
    validateInputs: validateDeployInputs,
    plan: planDeploy,
    run: runDeploy,
    rollback: rollbackDeploy,
  };
}
