/**
 * Where a boundary name with a hole in it gets filled in.
 *
 * `deployedValues` handles a variable set to a string, and
 * `deployedRefs` handles one set to a resource. `deploymentOf` puts a
 * `Deployment` in front of both, so a protocol can look a reference up
 * without knowing which kind it is. The pairing pass, the drafter that
 * writes an intent document and the intent checker that reads one back
 * all go through here.
 *
 * The rule for which variable a reference points at, `variableAsked`,
 * is defined here once so no two callers can disagree about it.
 */

import { type DeployedRef, targetsIn, targetTableOf } from "./deployedRefs.js";
import {
  type DeployedValue,
  valuesIn,
  valueTableOf,
} from "./deployedValues.js";
import { deploymentScope } from "./deploymentScope.js";

import type { Deployment, Reference } from "@suss/ir-core";
import type { BehavioralSummary } from "../index.js";

/** The role a pack gives the parameter a runtime's configuration is passed in. */
const CONFIG_ROLE = "config";

/**
 * A `Deployment` for one summary, including every runtime's own value
 * or resource target when the same code is deployed more than once.
 */
export interface SummaryDeployment extends Deployment {
  /** Every string value the variable is set to for this unit, each with its runtime. */
  valuesOf(reference: Reference): DeployedValue[];
  /** Every template resource the variable points at for this unit, each with its runtime. */
  targetsOf(reference: Reference): DeployedRef[];
}

/**
 * A `Deployment` for each unit, built once for a set of summaries.
 *
 * Lookups are per unit because two services in one repository can both
 * set `API_BASE`, and only the unit shows which value applies.
 */
export function deploymentOf(
  summaries: BehavioralSummary[],
): (code: BehavioralSummary) => SummaryDeployment {
  // Both lookups share one placement, so the module graph is walked once.
  const scope = deploymentScope(summaries);
  const values = valueTableOf(summaries, scope);
  const targets = targetTableOf(summaries, scope);

  return (code) => {
    const variableFor = (reference: Reference): string | null =>
      variableAsked(code, reference);
    const valuesOf = (reference: Reference): DeployedValue[] => {
      const variable = variableFor(reference);
      return variable === null ? [] : valuesIn(values, code, variable);
    };
    const targetsOf = (reference: Reference): DeployedRef[] => {
      const variable = variableFor(reference);
      return variable === null ? [] : targetsIn(targets, code, variable);
    };
    return {
      variableFor,
      valuesOf,
      targetsOf,
      setTo: (reference) => {
        const found = new Set(valuesOf(reference).map((one) => one.value));
        return found.size === 1 ? ([...found][0] ?? null) : null;
      },
      pointsAt: (reference) => {
        const found = new Set(
          targetsOf(reference).map((target) => target.logicalId),
        );
        const [only] = [...found];
        return found.size === 1 && only !== undefined ? only : null;
      },
    };
  };
}

/**
 * The variable a reference points at, or null when an argument a caller
 * passes settles it.
 *
 * A bare name is a variable, since that is how a pack writes a
 * `process.env` read. A path is a variable only when it starts at the
 * parameter a pack marks as the configuration, because the runtime
 * fills that argument and no call site in the run does.
 */
export function variableAsked(
  summary: BehavioralSummary,
  reference: Reference,
): string | null {
  if (reference.fields.length === 0) {
    return reference.root;
  }
  const parameter = parameterNamed(summary, reference.root);
  return parameter?.role === CONFIG_ROLE ? reference.fields.join(".") : null;
}

/** The unit's parameter with this name, or null when it has none. */
export function parameterNamed(
  summary: BehavioralSummary,
  name: string,
): { position: number; role: string | null } | null {
  for (const input of summary.inputs) {
    if (input.type === "parameter" && input.name === name) {
      return { position: input.position, role: input.role };
    }
  }

  return null;
}
