/**
 * The gap on a call through a function's own parameter, as in
 * `function get(run) { return run("a"); }`.
 *
 * It is a gap only when nothing in the run passes a function into that
 * position, so it depends on what every body passes. Each scan's record
 * says what its body passes and which of its parameters it calls, and
 * the gaps are worked out from the records at the end of every run, for
 * summaries the cache serves too. Nothing has to say which files such a
 * gap depends on, because no run takes one from an earlier run.
 */

import { unfollowedCallGap } from "@suss/behavioral-ir";
import { plainKeyOf, variantKey } from "@suss/resolution";

import { offsetKeyFor, offsetKeyOf } from "../walk/nodeKeys.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type { UnitRecord } from "@suss/extractor";
import type { SourceFileLookup } from "../bootstrap/sourceFileLookup.js";
import type { ParameterCall, ScanRecord } from "./closureRecords.js";

/** What some bodies pass, and which of their own parameters they call. */
export interface ParameterUse {
  readonly callsByKey: ReadonlyMap<string, readonly ParameterCall[]>;
  /** Every callee and position a body passes a function to. */
  readonly passed: ReadonlySet<string>;
}

/** The same for the bodies behind the summaries the cache serves, which this run may not have walked. */
export function servedParameterUse(
  bodies: readonly UnitRecord<ScanRecord>[],
): ParameterUse {
  const callsByKey = new Map<string, readonly ParameterCall[]>();
  const passed = new Set<string>();
  for (const { key, data } of bodies) {
    if (data.parameterCalls !== undefined) {
      callsByKey.set(key, data.parameterCalls);
    }
    for (const position of data.passed ?? []) {
      passed.add(position);
    }
  }
  return { callsByKey, passed };
}

/** Puts the gaps on each body's summaries, in place of any an earlier run left there. */
export function recordParameterGaps(
  callsByKey: ReadonlyMap<string, readonly ParameterCall[]>,
  summariesByKey: ReadonlyMap<string, readonly BehavioralSummary[]>,
  passed: ReadonlySet<string>,
): void {
  for (const [key, calls] of callsByKey) {
    const summaries = summariesByKey.get(key) ?? [];
    const own = calls.filter(({ inNestedUnit }) => inNestedUnit !== true);
    if (summaries.length === 0 || own.length === 0) {
      continue;
    }

    const gapOf = ({ callee }: ParameterCall) =>
      unfollowedCallGap({ callee, reason: "unboundParameter" });
    const descriptions = new Set(own.map((call) => gapOf(call).description));
    const unbound = own.filter(
      ({ parameterIndex }) =>
        !passed.has(`${plainKeyOf(key)}#${parameterIndex}`),
    );
    for (const summary of summaries) {
      const handsOnTo = continuationsCalledIn(summary);
      summary.gaps = [
        ...summary.gaps.filter((gap) => !descriptions.has(gap.description)),
        ...unbound.filter(({ callee }) => !handsOnTo.has(callee)).map(gapOf),
      ];
    }
  }
}

/** The callbacks a hook or a middleware hands the request on through. The framework passes those, so no caller in the run does. */
function continuationsCalledIn(
  summary: BehavioralSummary,
): ReadonlySet<string> {
  return new Set(
    summary.transitions.flatMap(({ output }) =>
      output.type === "delegate" ? [output.to] : [],
    ),
  );
}

/**
 * The served summaries of the bodies `keys` lists. A summary's own
 * offsets give its key, and a file is only indexed when one of its
 * summaries doesn't match that way.
 */
export function servedSummariesByKey(
  summaries: readonly BehavioralSummary[],
  keys: Pick<ReadonlyMap<string, unknown>, "has" | "keys">,
  lookup: SourceFileLookup,
): Map<string, BehavioralSummary[]> {
  const files = new Set([...keys.keys()].map(fileOfBody));
  const found = new Map<string, BehavioralSummary[]>();
  for (const summary of summaries) {
    if (!files.has(summary.location.file)) {
      continue;
    }
    const spelled = keyFromLocation(summary);
    const key =
      spelled !== null && keys.has(spelled)
        ? spelled
        : keyFromSyntax(summary, lookup);
    if (key !== null && keys.has(key)) {
      found.set(key, [...(found.get(key) ?? []), summary]);
    }
  }
  return found;
}

function fileOfBody(key: string): string {
  const plain = plainKeyOf(key);
  return plain.slice(0, plain.lastIndexOf(":"));
}

function keyFromLocation(summary: BehavioralSummary): string | null {
  const { file, span } = summary.location;
  return span === undefined
    ? null
    : keyOnClass(offsetKeyFor(file, span), summary);
}

function keyFromSyntax(
  summary: BehavioralSummary,
  lookup: SourceFileLookup,
): string | null {
  const func = lookup.functionAt(summary.location);
  return func === null ? null : keyOnClass(offsetKeyOf(func), summary);
}

function keyOnClass(key: string, { receiverClass }: BehavioralSummary): string {
  return receiverClass === undefined ? key : variantKey(key, receiverClass);
}
