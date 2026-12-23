/**
 * What suss says about the one call a program makes out of itself, and
 * how that differs from what it says about the direct program.
 *
 * A rewrite can put the call in another function, and the call is then on
 * that function's summary. So two things are compared: the calls anywhere
 * in the run, and the ones the program's handler reaches.
 */

import { functionOf, readCallFacts } from "@suss/cli";

import { changeBetween, missing, wrong } from "./difference.js";
import { EVERYTHING } from "./seed.js";

import type { BehavioralSummary, Effect } from "@suss/behavioral-ir";
import type { Difference } from "./difference.js";
import type { ProgramSeed } from "./seed.js";

/** The function every program with a call starts in. */
export const HANDLER = "handler";

interface DescribedCalls {
  readonly made: readonly unknown[];
  readonly reached: readonly unknown[];
}

type Interaction = Extract<Effect, { type: "interaction" }>;

/** A scheduled call also has the name of the function that schedules it, as it is written. */
function withoutName(effect: Interaction): unknown {
  const { interaction } = effect;
  return interaction.class === "schedule"
    ? { ...effect, interaction: { ...interaction, via: null } }
    : effect;
}

/** The calls on one summary, each as everything suss says about it. */
function callsOn(summary: BehavioralSummary): unknown[] {
  const semantics = summary.identity.boundaryBinding?.semantics;
  const isClient = summary.kind === "client" && semantics !== undefined;
  return [
    ...(isClient ? [{ type: "request", semantics }] : []),
    ...summary.transitions
      .flatMap((transition) => transition.effects)
      .filter((effect) => effect.type === "interaction")
      .map(withoutName),
  ];
}

type IsStart = (summary: BehavioralSummary) => boolean;

function describedCalls(
  summaries: readonly BehavioralSummary[],
  isStart: IsStart,
): DescribedCalls {
  const facts = readCallFacts(summaries);
  const starts = summaries.filter(isStart).map(functionOf);
  const reached = [...starts, ...facts.reachedFrom(starts).keys()];
  return {
    made: summaries.flatMap(callsOn),
    reached: reached.flatMap((key) =>
      (facts.units.get(key) ?? []).flatMap(callsOn),
    ),
  };
}

/**
 * Whether one call in the source goes to two places. When suss mixes up
 * the objects of two callers, each place is right for one of them, so
 * comparing the places with the direct program doesn't show it.
 */
export function hasMixedCall(calls: readonly unknown[]): boolean {
  const byCallee = new Map<string, unknown[]>();
  for (const call of calls as ReadonlyArray<{ readonly callee?: string }>) {
    const { callee } = call;
    if (callee !== undefined) {
      byCallee.set(callee, [...(byCallee.get(callee) ?? []), call]);
    }
  }

  return [...byCallee.values()].some(
    ([first, ...rest]) => changeBetween([first], rest) === "says another",
  );
}

/** How the calls differ, and which of them a function the framework calls still reaches. */
export function differenceInCalls(
  direct: readonly BehavioralSummary[],
  rewritten: readonly BehavioralSummary[],
  isStart: IsStart,
): Difference | null {
  const before = describedCalls(direct, isStart);
  const after = describedCalls(rewritten, isStart);
  if (hasMixedCall(after.made) && !hasMixedCall(before.made)) {
    return wrong("one call to two places");
  }

  const change = changeBetween(before.made, after.made);
  if (change === "says another") {
    return wrong("another call");
  }

  if (change === "says less") {
    return missing(
      after.made.length < before.made.length ? "no call" : "part of the call",
    );
  }

  return changeBetween(before.reached, after.reached) === "none"
    ? null
    : missing("not reached");
}

/** How a program with one call out of itself is compared, given how to tell the function it starts in. */
export function comparedAsCallFrom(
  isStart: IsStart,
): Pick<ProgramSeed, "compare" | "missingDirectly"> {
  return {
    compare: (direct, rewritten) =>
      differenceInCalls(direct, rewritten, isStart),
    missingDirectly: (direct) => {
      const { made, reached } = describedCalls(direct, isStart);
      if (made.length === 0) {
        return [EVERYTHING];
      }

      return changeBetween(made, reached) === "none"
        ? []
        : ["the handler reaching the call"];
    },
  };
}

export const COMPARED_AS_CALL = comparedAsCallFrom(
  (summary) => summary.identity.name === HANDLER,
);
