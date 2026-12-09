/**
 * Adds to each unit that serves a request the ways a function it calls
 * can end that request instead.
 *
 * A route that calls a helper which raises `HTTPException(404)` sends a
 * 404 although nothing the route writes says so. The adapter records the
 * raise on the helper's summary, as a response or as a throw. The rules
 * follow the calls from one helper to the next, as far as no handler
 * around a call catches what it raises, and the route gets a transition
 * at its call for each raise that reaches it. A throw with no status the
 * framework sends counts only where an error handler surely catches it.
 * This package's DESIGN.md has the rest.
 */

import { createHash } from "node:crypto";

import {
  BOUNDARY_ROLE,
  CallTargets,
  exchangesHttpResponses,
  readWrapperMetadata,
  withWrapperMetadata,
} from "@suss/behavioral-ir";

import { catchMatch } from "./caughtOnTheWay.js";
import {
  uncaughtResponse,
  withContractStatusGaps,
  withDistinctIds,
} from "./composeWrappers.js";
import {
  type HelperRaise,
  type Invocation,
  raisedByHelper,
  raiseGetsOut,
} from "./helperRaises.js";

import type {
  BehavioralSummary,
  Predicate,
  Transition,
  WrapperReference,
} from "@suss/behavioral-ir";
import type { ComposeOptions } from "./composeWrappers.js";

type Output = Transition["output"];

/** A way a call ends its unit's request, and whether it surely can. */
interface AtCall {
  output: Output;
  sure: boolean;
}

/**
 * Every summary, with each unit that serves a request given a
 * transition for every way a helper it calls can end the request.
 */
export function composeCalleeThrows(
  summaries: readonly BehavioralSummary[],
  options: ComposeOptions = {},
): BehavioralSummary[] {
  const targets = new CallTargets(summaries);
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
  raised: ReadonlyMap<BehavioralSummary, HelperRaise[]>,
  targets: CallTargets,
  keepGaps: boolean,
): BehavioralSummary {
  const handlers = (readWrapperMetadata(unit)?.applied ?? []).filter(
    (reference) => reference.onThrow === true,
  );
  const added = new Map<string, Transition>();
  const seen = new Set<string>();
  for (const transition of unit.transitions) {
    transition.effects.forEach((effect, index) => {
      if (effect.type !== "invocation") {
        return;
      }
      const site = `${effect.callee}@${effect.location?.start ?? ""}`;
      // A call folded with others is under their handlers as well on the paths that make them.
      const under = `${site} ${JSON.stringify(effect.caughtBy)}`;
      const callee = targets.reachedBy(effect, unit);
      const reached = callee === null ? undefined : raised.get(callee);
      if (reached === undefined || seen.has(under)) {
        return;
      }
      seen.add(under);
      const conditions = [...(effect.preconditions ?? []), raisedAt(effect)];
      const past = raisesPast(effect, reached);
      for (const { output, sure } of outputsAtCall(past, unit, handlers)) {
        const id = transitionIdAtCall(unit, output, conditions);
        const key = `${site} ${id}`;
        const before = added.get(key);
        if (before !== undefined && (!sure || isSure(before))) {
          continue;
        }
        added.set(key, {
          id,
          conditions,
          output,
          effects: transition.effects.slice(0, index + 1),
          location: effect.location ?? transition.location,
          isDefault: false,
          ...(sure ? {} : { metadata: MAY_BE_CAUGHT }),
        });
      }
    });
  }
  if (added.size === 0) {
    return unit;
  }
  const transitions = withDistinctIds([...unit.transitions, ...added.values()]);
  // A status the contract declares that only a helper sends is produced.
  return keepGaps
    ? {
        ...unit,
        transitions,
        gaps: withContractStatusGaps(unit, transitions, []),
      }
    : { ...unit, transitions };
}

/** The mark on an outcome that a handler around the call may catch. */
const MAY_BE_CAUGHT = withWrapperMetadata(undefined, { catchUncertain: true });

function isSure(transition: Transition): boolean {
  return readWrapperMetadata(transition)?.catchUncertain !== true;
}

/** What a helper raises that gets past the handlers around the call, less surely where one may catch it. */
function raisesPast(
  effect: Invocation,
  raises: readonly HelperRaise[],
): HelperRaise[] {
  return raises.flatMap((raise) => {
    const answer = raiseGetsOut(effect.caughtBy, raise);
    return answer === "no"
      ? []
      : [{ ...raise, sure: raise.sure && answer === "yes" }];
  });
}

/**
 * What each outcome is at the call, each different one once, by status
 * and then by spelling, so the order does not depend on which summary
 * the run read first.
 */
function outputsAtCall(
  raises: readonly HelperRaise[],
  unit: BehavioralSummary,
  handlers: readonly WrapperReference[],
): AtCall[] {
  const byKey = new Map<string, AtCall>();
  for (const raise of raises) {
    const output = outputAtCall(raise.output, unit, handlers);
    if (output !== null) {
      const key = JSON.stringify(output);
      const sure = raise.sure || byKey.get(key)?.sure === true;
      byKey.set(key, { output, sure });
    }
  }
  return [...byKey]
    .sort(
      ([keyA, a], [keyB, b]) =>
        statusOf(a.output) - statusOf(b.output) || keyA.localeCompare(keyB),
    )
    .map(([, atCall]) => atCall);
}

/** The status an outcome sends, now or when nothing catches it, with one that has none last. */
function statusOf(output: Output): number {
  if (output.type === "response" && output.statusCode?.type === "literal") {
    return Number(output.statusCode.value);
  }
  return output.type === "throw" && output.statusWhenUncaught !== undefined
    ? output.statusWhenUncaught
    : Number.POSITIVE_INFINITY;
}

/**
 * The id `makeTransitionId` gives a raise the unit writes itself: the
 * unit's name, the status, and a hash of the conditions, so the id stays
 * the same until the call or what it raises changes.
 */
function transitionIdAtCall(
  unit: BehavioralSummary,
  output: Output,
  conditions: readonly Predicate[],
): string {
  const status =
    output.type === "response" && output.statusCode?.type === "literal"
      ? String(output.statusCode.value)
      : "none";
  const hash = createHash("sha1")
    .update(JSON.stringify([conditions, output]))
    .digest("hex")
    .slice(0, 7);
  return `${unit.identity.name}:throw:${status}:${hash}`;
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
