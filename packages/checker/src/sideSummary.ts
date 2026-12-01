/**
 * The summary a finding's side was made from. A side gives the summary's
 * `file::name` reference, and several summaries can share one, such as
 * every arrow function in a file that has no name of its own. The side
 * also has that summary's location, so the place picks it out.
 */

import { summaryRef } from "@suss/behavioral-ir";

import type { BehavioralSummary, FindingSide } from "@suss/behavioral-ir";

export type SummariesByRef = ReadonlyMap<string, readonly BehavioralSummary[]>;

export function summariesByRef(
  summaries: readonly BehavioralSummary[],
): Map<string, BehavioralSummary[]> {
  const byRef = new Map<string, BehavioralSummary[]>();
  for (const summary of summaries) {
    const ref = summaryRef(summary);
    const sharing = byRef.get(ref);
    if (sharing === undefined) {
      byRef.set(ref, [summary]);
      continue;
    }
    sharing.push(summary);
  }
  return byRef;
}

/**
 * The summaries with the side's reference at the side's place, or every
 * one with its reference when none is there, as for a side a test wrote
 * by hand.
 */
export function summariesAtSide(
  side: FindingSide,
  byRef: SummariesByRef,
): readonly BehavioralSummary[] {
  const named = byRef.get(side.summary) ?? [];
  const there = named.filter(
    (summary) =>
      summary.location.file === side.location.file &&
      summary.location.range.start === side.location.range.start &&
      summary.location.range.end === side.location.range.end,
  );
  return there.length > 0 ? there : named;
}
