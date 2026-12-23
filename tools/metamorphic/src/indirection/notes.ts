import { readServedBesideMetadata } from "@suss/behavioral-ir";

import { stable } from "../extract.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

// What an entry of the summary format says about a value suss found and couldn't read.
const UNREAD_VALUE = /"type":"(?:unresolved|opaque)"/g;

/**
 * How many times a run says there is something it couldn't read. The
 * direct program can have some too, such as a call to `next`, so a
 * rewrite counts as noted when it has more.
 */
export function notesIn(summaries: readonly BehavioralSummary[]): number {
  return summaries.reduce(
    (sum, summary) =>
      sum +
      summary.gaps.length +
      (summary.confidence.level === "low" ? 1 : 0) +
      (readServedBesideMetadata(summary)?.entries.length ?? 0) +
      (stable(summary.transitions).match(UNREAD_VALUE)?.length ?? 0),
    0,
  );
}
