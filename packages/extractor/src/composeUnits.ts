import { composeCalleeThrows } from "./composeCalleeThrows.js";
import { composeWrappers } from "./composeWrappers.js";

import type {
  BehavioralSummary,
  Effect,
  Transition,
} from "@suss/behavioral-ir";
import type { ComposeOptions } from "./composeWrappers.js";

/**
 * Every summary with what runs on each unit's behalf folded into it: the
 * throws of the helpers it calls, then the code registered around it,
 * which settles those throws against the unit's error handlers. What
 * only those two steps read comes off at the end.
 */
export function composeUnits(
  summaries: readonly BehavioralSummary[],
  options: ComposeOptions = {},
): BehavioralSummary[] {
  return composeWrappers(composeCalleeThrows(summaries, options), options).map(
    withoutWorkingFields,
  );
}

/** The summary without the fields only composition reads, or the same one when it has none of them. */
function withoutWorkingFields(summary: BehavioralSummary): BehavioralSummary {
  const transitions = mapChanged(summary.transitions, settledTransition);
  if (summary.rejects === undefined && transitions === summary.transitions) {
    return summary;
  }
  const { rejects: _, ...rest } = summary;
  return { ...rest, transitions };
}

function settledTransition(transition: Transition): Transition {
  const effects = mapChanged(transition.effects, settledEffect);
  if (
    transition.raised === undefined &&
    transition.handedError === undefined &&
    transition.raisedAtCalls === undefined &&
    effects === transition.effects
  ) {
    return transition;
  }
  const {
    raised: _raised,
    handedError: _handedError,
    raisedAtCalls: _raisedAtCalls,
    ...rest
  } = transition;
  return { ...rest, effects };
}

function settledEffect(effect: Effect): Effect {
  if (effect.type !== "invocation" || effect.caughtBy === undefined) {
    return effect;
  }
  const { caughtBy: _, ...rest } = effect;
  return rest;
}

/** The list with each item mapped, or the same list when no item changed. */
function mapChanged<T>(items: T[], map: (item: T) => T): T[] {
  const mapped = items.map(map);
  return mapped.some((item, at) => item !== items[at]) ? mapped : items;
}
