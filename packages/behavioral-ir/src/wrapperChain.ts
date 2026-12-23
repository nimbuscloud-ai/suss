/**
 * The summary each wrapper on a unit's chain refers to.
 *
 * A unit records the wrappers registered around it as file-and-name
 * references, and each wrapper's behavior is in its own summary. Any
 * reader that wants the effects along a request, and not only the
 * unit's own outcomes, follows the chain to those summaries through
 * these functions.
 */

import { librarySummaryOf } from "./libraryWrapper.js";
import { readWrapperMetadata } from "./metadata.js";

import type {
  BehavioralSummary,
  Predicate,
  Transition,
  WrapperReference,
} from "./index.js";

/** A run's summaries keyed by file and name, the two fields a wrapper reference gives. */
export type WrapperIndex = ReadonlyMap<string, BehavioralSummary[]>;

function keyOf(file: string, name: string): string {
  return `${file}::${name}`;
}

export function wrapperIndex(
  summaries: readonly BehavioralSummary[],
): WrapperIndex {
  const byKey = new Map<string, BehavioralSummary[]>();
  for (const summary of summaries) {
    const key = keyOf(summary.location.file, summary.identity.name);
    const sharing = byKey.get(key);
    if (sharing === undefined) {
      byKey.set(key, [summary]);
      continue;
    }
    sharing.push(summary);
  }
  return byKey;
}

/**
 * The summary this reference points at, or undefined when the run has
 * none. Two inline functions registered in one file can share a name,
 * and the line tells them apart. A factory written as
 * `(role) => (req, res, next) => ...` shares its name and its line with
 * the function it returns, whose name is only a label.
 */
export function wrapperFor(
  index: WrapperIndex,
  reference: WrapperReference,
): BehavioralSummary | undefined {
  const sharing = index.get(keyOf(reference.file, reference.name)) ?? [];
  if (reference.line === undefined) {
    return sharing[0];
  }
  const onLine = sharing.filter(
    (one) => one.location.range.start === reference.line,
  );
  return (
    onLine.find((one) => one.identity.nameKind === "label") ??
    onLine[0] ??
    sharing[0]
  );
}

/**
 * What this reference's wrapper does: its summary, or for a library's own
 * wrapper the one its pack's list comes to. A reader that joins wrappers
 * to the run's other units takes `wrapperFor` instead, since the second
 * kind isn't one of them.
 */
export function wrapperOutcomesFor(
  index: WrapperIndex,
  reference: WrapperReference,
): BehavioralSummary | undefined {
  return wrapperFor(index, reference) ?? librarySummaryOf(reference);
}

/** The chain recorded on a unit, in the order it runs. */
export function wrapperChain(
  summary: BehavioralSummary,
): readonly WrapperReference[] {
  return readWrapperMetadata(summary)?.applied ?? [];
}

/**
 * What the registration of a wrapper tests before it runs the wrapper,
 * for one outcome of it on this unit. Empty for a wrapper that runs for
 * every request, and for an outcome of the unit's own. An outcome lists
 * these ahead of its own conditions. A wrapper can be registered twice,
 * and then the outcome belongs to the registration it starts with.
 */
export function registrationConditions(
  unit: BehavioralSummary,
  outcome: Transition,
): readonly Predicate[] {
  const from = readWrapperMetadata(outcome)?.from;
  if (from === undefined) {
    return [];
  }
  const registered = wrapperChain(unit)
    .filter(
      (one) =>
        one.file === from.file &&
        one.name === from.name &&
        one.line === from.line &&
        one.onThrow === from.onThrow,
    )
    .map((one) => one.conditions ?? [])
    .filter((conditions) => startsWith(outcome.conditions, conditions));
  return registered.reduce(
    (longest, one) => (one.length > longest.length ? one : longest),
    [],
  );
}

function startsWith(
  conditions: readonly Predicate[],
  first: readonly Predicate[],
): boolean {
  return (
    JSON.stringify(conditions.slice(0, first.length)) === JSON.stringify(first)
  );
}

/**
 * The summaries of the wrappers around each unit, for a whole run. A
 * reference without a summary in the run is left out, as happens for
 * middleware imported from a package the extraction never walked.
 */
export function wrappersAround(
  summaries: readonly BehavioralSummary[],
): (unit: BehavioralSummary) => BehavioralSummary[] {
  const index = wrapperIndex(summaries);
  return (unit) =>
    wrapperChain(unit).flatMap((reference) => {
      const found = wrapperFor(index, reference);
      return found === undefined ? [] : [found];
    });
}
