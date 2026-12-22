/**
 * Pair the invokes a recognizer found in code against the deployed
 * units a template declares.
 *
 * The two sides rarely write the callee the same way. Code refers to
 * the function through an env var or a full ARN, and the template gives
 * its logical id, so pairing resolves the env var first and then
 * compares names. The ARN is reduced to the name inside it when the
 * effect is recorded, so nothing here sees an ARN.
 */

import {
  deploymentOf,
  summaryIdentifier,
  summaryRef,
} from "@suss/behavioral-ir";
import { boundaryKey, groundBinding, unitIdentityKey } from "@suss/ir-core";

import {
  buildInteractionIndex,
  type InteractionIndex,
  type InteractionRecord,
  interactionsOf,
} from "../interactions/dispatcher.js";

import type {
  BehavioralSummary,
  BoundaryBinding,
  DeployableUnit,
  Finding,
  UnitInvocationSemantics,
} from "@suss/behavioral-ir";
import type { ComparedPair } from "../pairing/comparedPair.js";

/** One invoke, and the unit it turned out to reach. */
interface InvokeRecord {
  record: InteractionRecord<"unit-invoke">;
  semantics: UnitInvocationSemantics;
  /** The identity key this invoke reaches, or null when its target is unsettled. */
  key: string | null;
}

export function checkUnitInvocation(
  summaries: BehavioralSummary[],
  index?: InteractionIndex,
  /** Where to record what this pass compared; see `ComparedPair`. */
  compared?: ComparedPair[],
): Finding[] {
  const idx = index ?? buildInteractionIndex(summaries);
  const units = deployedUnits(summaries);
  const findings: Finding[] = [];

  for (const invoke of groundedInvokes(idx, summaries)) {
    if (invoke.key === null) {
      continue;
    }

    const reached = units.get(invoke.key);
    if (reached === undefined) {
      findings.push(makeUnknownTargetFinding(invoke));
      continue;
    }

    compared?.push({
      key: invoke.key,
      provider: summaryIdentifier(reached),
      consumer: summaryIdentifier(invoke.record.summary),
    });
  }

  return findings;
}

/**
 * Who invokes each unit in the run, keyed the same way as the unit's
 * own binding. `suss inspect` uses this to tell a function nothing
 * invokes from one something does, without having to know which
 * protocol the invoke went through.
 */
export function invokersOfUnits(summaries: BehavioralSummary[]): InvokesInRun {
  const idx = buildInteractionIndex(summaries);
  const byUnit = new Map<string, BehavioralSummary[]>();
  let unsettled = 0;
  for (const invoke of groundedInvokes(idx, summaries)) {
    if (invoke.key === null) {
      unsettled += 1;
      continue;
    }
    const callers = byUnit.get(invoke.key) ?? [];
    const invoker = invoke.record.summary;
    if (!callers.includes(invoker)) {
      callers.push(invoker);
    }
    byUnit.set(invoke.key, callers);
  }
  return { byUnit, unsettled };
}

/** What the invokes in a run add up to, for a reader asking who calls what. */
export interface InvokesInRun {
  /** The units something invokes, and who invokes each one. */
  byUnit: ReadonlyMap<string, BehavioralSummary[]>;
  /**
   * How many invokes pick their target at run time. Any of them could
   * reach a unit that nothing else invokes, so a report that says
   * nothing invokes a unit should give this count too.
   */
  unsettled: number;
}

/** Every invoke in the run, with env var values from the deployment filled in. */
function groundedInvokes(
  index: InteractionIndex,
  summaries: BehavioralSummary[],
): InvokeRecord[] {
  const deployment = deploymentOf(summaries);
  const invokes: InvokeRecord[] = [];

  for (const record of interactionsOf(
    index,
    "unit-invoke",
    "unit-invocation",
  )) {
    const semantics = record.effect.binding.semantics;
    if (semantics.name !== "unit-invocation") {
      continue;
    }
    invokes.push({
      record,
      semantics,
      key: boundaryKey(
        groundBinding(record.effect.binding, deployment(record.summary)),
      ),
    });
  }
  return invokes;
}

/**
 * Every unit the run deploys, with the one summary an invoke of it is
 * compared with.
 *
 * A function that a queue or a route also triggers is bound to that
 * boundary, so its binding doesn't say it can be invoked. The deployed
 * unit on its identity does, in code and in a template.
 */
function deployedUnits(
  summaries: BehavioralSummary[],
): ReadonlyMap<string, BehavioralSummary> {
  const byKey = new Map<string, BehavioralSummary>();
  for (const summary of summaries) {
    const unit = deployedUnitOf(summary);
    if (unit === null) {
      continue;
    }

    const key = unitIdentityKey(unit.deploymentTarget, unit.instanceName);
    const known = byKey.get(key);
    if (known === undefined || standInRank(summary) < standInRank(known)) {
      byKey.set(key, summary);
    }
  }
  return byKey;
}

/** The unit a summary is deployed as. A summary read from a file may give it only in its binding. */
function deployedUnitOf(summary: BehavioralSummary): DeployableUnit | null {
  if (summary.identity.deployableUnit !== undefined) {
    return summary.identity.deployableUnit;
  }

  const semantics = summary.identity.boundaryBinding?.semantics;
  if (semantics?.name !== "unit-invocation") {
    return null;
  }

  if (semantics.instanceName === null) {
    return null;
  }

  return {
    deploymentTarget: semantics.deploymentTarget,
    instanceName: semantics.instanceName,
  };
}

/**
 * Which of a unit's summaries an invoke is compared with, lowest first.
 * Code comes before a template, because the code is what runs. After
 * that, a summary of the function comes before one of an event on it.
 */
function standInRank(summary: BehavioralSummary): number {
  const declared = summary.confidence.source === "declared" ? 2 : 0;
  const semantics = summary.identity.boundaryBinding?.semantics.name;
  const describesTheUnit =
    semantics === "unit-invocation" || semantics === "runtime-config";
  return declared + (describesTheUnit ? 0 : 1);
}

function makeUnknownTargetFinding(invoke: InvokeRecord): Finding {
  const { record, semantics } = invoke;
  const binding = record.effect.binding as BoundaryBinding;
  const summary = record.summary;
  return {
    kind: "unitInvocationTargetUnknown",
    boundary: binding,
    provider: side(summary, record.transitionId),
    consumer: side(summary, record.transitionId),
    description: `${summary.identity.name} invokes the ${semantics.deploymentTarget} "${semantics.instanceName}", but there is no unit by that name deployed in this run. The unit may be deployed by a stack this run did not read, or not be set up yet. If neither is true, the name no longer exists.`,
    severity: "warning",
  };
}

function side(
  summary: BehavioralSummary,
  transitionId: string,
): {
  summary: string;
  location: BehavioralSummary["location"];
  transitionId?: string;
} {
  return {
    summary: summaryRef(summary),
    location: summary.location,
    transitionId,
  };
}
