/**
 * Adds to each unit that serves a request the ways a function it calls
 * can end that request instead.
 *
 * A route that calls a helper which raises `HTTPException(404)` sends a
 * 404 although nothing the route writes says so. The adapter records the
 * raise on the helper's summary, as a response or as a throw. The rules
 * below follow the calls from one helper to the next, and the route gets
 * a transition at its call for each raise they reach. A throw with no
 * status the framework sends counts only where an error handler surely
 * catches it. This package's DESIGN.md has the rest.
 */

import {
  BOUNDARY_ROLE,
  callTargetsOf,
  exchangesHttpResponses,
  readWrapperMetadata,
} from "@suss/behavioral-ir";
import { Database, evaluate, lit, rule, variable as v } from "@suss/datalog";

import {
  catchMatch,
  uncaughtResponse,
  withContractStatusGaps,
  withDistinctIds,
} from "./composeWrappers.js";

import type {
  BehavioralSummary,
  Effect,
  Predicate,
  Transition,
  WrapperReference,
} from "@suss/behavioral-ir";
import type { ComposeOptions } from "./composeWrappers.js";

type Invocation = Extract<Effect, { type: "invocation" }>;
type Output = Transition["output"];
type CallTargets = ReturnType<typeof callTargetsOf>;

/** A helper raises what it ends with, and what any helper it calls raises. */
const RAISES_RULES = [
  rule("raises", [v("f"), v("e")], [lit("endsWith", v("f"), v("e"))]),
  rule(
    "raises",
    [v("f"), v("e")],
    [lit("calls", v("f"), v("g")), lit("raises", v("g"), v("e"))],
  ),
];

/**
 * Every summary, with each unit that serves a request given a
 * transition for every way a helper it calls can end the request.
 */
export function composeCalleeThrows(
  summaries: readonly BehavioralSummary[],
  options: ComposeOptions = {},
): BehavioralSummary[] {
  const targets = callTargetsOf(summaries);
  const raised = raisedByHelper(summaries, targets);
  if (raised.size === 0) {
    return [...summaries];
  }
  const keepGaps = options.gapHandling !== "silent";
  return summaries.map((summary) =>
    servesRequests(summary)
      ? withCalleeThrows(summary, raised, targets, keepGaps)
      : summary,
  );
}

/** Each helper, with the endings it or a helper it calls can raise. */
function raisedByHelper(
  summaries: readonly BehavioralSummary[],
  targets: CallTargets,
): Map<BehavioralSummary, Transition[]> {
  const helpers = summaries.filter((summary) => summary.kind === "library");
  const numberOf = new Map(helpers.map((helper, at) => [helper, at]));
  const db = new Database();
  const endings: Transition[] = [];
  helpers.forEach((helper, at) => {
    for (const transition of helper.transitions) {
      if (mayEndTheRequest(transition.output)) {
        db.add("endsWith", [at, endings.length]);
        endings.push(transition);
      }
    }
    for (const effect of invocationsOf(helper)) {
      const callee = targets(effect, helper);
      const calleeAt = callee === null ? undefined : numberOf.get(callee);
      if (calleeAt !== undefined) {
        db.add("calls", [at, calleeAt]);
      }
    }
  });
  if (endings.length === 0) {
    return new Map();
  }

  evaluate(db, RAISES_RULES);
  const found = new Map<BehavioralSummary, number[]>();
  for (const [at, index] of db.facts("raises")) {
    const helper = helpers[Number(at)];
    if (helper !== undefined) {
      found.set(helper, [...(found.get(helper) ?? []), Number(index)]);
    }
  }
  return new Map(
    [...found].map(([helper, indexes]) => [
      helper,
      indexes.sort((a, b) => a - b).flatMap((index) => endings[index] ?? []),
    ]),
  );
}

/**
 * A response a helper raised, a throw the framework has a status for, or
 * a throw whose class the run read, which a handler listing classes can
 * be sure it catches.
 */
function mayEndTheRequest(output: Output): boolean {
  if (output.type === "response") {
    return true;
  }
  return (
    output.type === "throw" &&
    (output.statusWhenUncaught !== undefined ||
      output.exceptionAncestors !== undefined)
  );
}

/** A route, or code the framework runs around one. */
function servesRequests(summary: BehavioralSummary): boolean {
  if (summary.kind === "middleware") {
    return true;
  }
  const binding = summary.identity.boundaryBinding;
  return (
    BOUNDARY_ROLE[summary.kind] === "provider" &&
    binding !== null &&
    exchangesHttpResponses(binding)
  );
}

function withCalleeThrows(
  unit: BehavioralSummary,
  raised: ReadonlyMap<BehavioralSummary, Transition[]>,
  targets: CallTargets,
  keepGaps: boolean,
): BehavioralSummary {
  const handlers = (readWrapperMetadata(unit)?.applied ?? []).filter(
    (reference) => reference.onThrow === true,
  );
  const added: Transition[] = [];
  const seen = new Set<string>();
  for (const transition of unit.transitions) {
    transition.effects.forEach((effect, index) => {
      if (effect.type !== "invocation") {
        return;
      }
      const site = `${effect.callee}@${effect.location?.start ?? ""}`;
      const callee = targets(effect, unit);
      const reached = callee === null ? undefined : raised.get(callee);
      if (reached === undefined || seen.has(site)) {
        return;
      }
      seen.add(site);
      const atCall = {
        conditions: [...(effect.preconditions ?? []), raisedAt(effect)],
        effects: transition.effects.slice(0, index + 1),
        location: effect.location ?? transition.location,
        isDefault: false,
      };
      for (const [id, output] of outcomesAtCall(reached, unit, handlers)) {
        added.push({ id, output, ...atCall });
      }
    });
  }
  if (added.length === 0) {
    return unit;
  }
  const transitions = withDistinctIds([...unit.transitions, ...added]);
  // A status the contract declares that only a helper sends is produced.
  return keepGaps
    ? {
        ...unit,
        transitions,
        gaps: withContractStatusGaps(unit, transitions, []),
      }
    : { ...unit, transitions };
}

/**
 * The outcome each ending has at the call, by the id of the first ending
 * that has it. The call is all the unit sees of a helper's raise, so two
 * raises that end the same way are one outcome there.
 */
function outcomesAtCall(
  endings: readonly Transition[],
  unit: BehavioralSummary,
  handlers: readonly WrapperReference[],
): Map<string, Output> {
  const byOutcome = new Map<string, [string, Output]>();
  for (const ending of endings) {
    const output = outputAtCall(ending.output, unit, handlers);
    const key = JSON.stringify(output);
    if (output !== null && !byOutcome.has(key)) {
      byOutcome.set(key, [ending.id, output]);
    }
  }
  return new Map(byOutcome.values());
}

/**
 * What a helper's ending is at the call in this unit. A wrapper, or a
 * route with error handlers, keeps a throw for composition to settle. A
 * route with neither gets the framework's status straight away.
 */
function outputAtCall(
  output: Output,
  unit: BehavioralSummary,
  handlers: readonly WrapperReference[],
): Output | null {
  if (output.type !== "throw") {
    return output;
  }
  const settledLater = unit.kind === "middleware" || handlers.length > 0;
  if (output.statusWhenUncaught !== undefined) {
    return settledLater ? output : uncaughtResponse(output.statusWhenUncaught);
  }
  const caught = handlers.some(
    (handler) =>
      handler.catches !== undefined && catchMatch(handler, output) === "yes",
  );
  return unit.kind !== "middleware" && caught ? output : null;
}

/** The condition a helper's ending comes under at the call: the call raised it. */
function raisedAt(effect: Invocation): Predicate {
  return {
    type: "opaque",
    sourceText: `${effect.callee} throws`,
    reason: "complexExpression",
  };
}

function invocationsOf(summary: BehavioralSummary): Invocation[] {
  return summary.transitions.flatMap((transition) =>
    transition.effects.filter(
      (effect): effect is Invocation => effect.type === "invocation",
    ),
  );
}
