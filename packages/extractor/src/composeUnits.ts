import { withWrapperMetadata } from "@suss/behavioral-ir";

import { composeCalleeThrows } from "./composeCalleeThrows.js";
import { composeWrappers } from "./composeWrappers.js";

import type {
  BehavioralSummary,
  Effect,
  Output,
  Transition,
  WrapperMetadata,
  WrapperReference,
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
  const metadata = withoutCatchesAncestry(summary);
  if (
    summary.rejects === undefined &&
    transitions === summary.transitions &&
    metadata === summary.metadata
  ) {
    return summary;
  }
  const { rejects: _, ...rest } = summary;
  return {
    ...rest,
    transitions,
    ...(metadata === undefined ? {} : { metadata }),
  };
}

function settledTransition(transition: Transition): Transition {
  const effects = mapChanged(transition.effects, settledEffect);
  const metadata = withoutCatchesAncestry(transition);
  const output = withoutClassLibraries(transition.output);
  if (
    transition.raised === undefined &&
    transition.handedError === undefined &&
    transition.raisedAtCalls === undefined &&
    effects === transition.effects &&
    metadata === transition.metadata &&
    output === transition.output
  ) {
    return transition;
  }
  const {
    raised: _raised,
    handedError: _handedError,
    raisedAtCalls: _raisedAtCalls,
    ...rest
  } = transition;
  return {
    ...rest,
    output,
    effects,
    ...(metadata === undefined ? {} : { metadata }),
  };
}

/** A throw without the libraries composition matched its class with, or the same output when it has none. */
function withoutClassLibraries(output: Output): Output {
  if (
    output.type !== "throw" ||
    (output.subclassesFrom === undefined && output.unreadFrom === undefined)
  ) {
    return output;
  }
  const { subclassesFrom: _, unreadFrom: __, ...rest } = output;
  return rest;
}

/**
 * The metadata with the ancestry of each class an error handler lists
 * taken off its references, or the same metadata when none has it. Only
 * composition reads it, to tell whether a handler lists a subclass.
 */
function withoutCatchesAncestry(
  carrier: BehavioralSummary | Transition,
): Record<string, unknown> | undefined {
  const wrappers = carrier.metadata?.wrappers;
  if (typeof wrappers !== "object" || wrappers === null) {
    return carrier.metadata;
  }
  const { applied, from } = wrappers as WrapperMetadata;
  if (!(applied ?? []).some(listsAncestry) && !listsAncestry(from)) {
    return carrier.metadata;
  }
  return withWrapperMetadata(carrier.metadata, {
    ...(wrappers as WrapperMetadata),
    ...(applied === undefined ? {} : { applied: applied.map(withoutAncestry) }),
    ...(from === undefined ? {} : { from: withoutAncestry(from) }),
  });
}

function listsAncestry(reference: WrapperReference | undefined): boolean {
  return reference?.catchesAncestry !== undefined;
}

function withoutAncestry(reference: WrapperReference): WrapperReference {
  const { catchesAncestry: _, ...rest } = reference;
  return rest;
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
