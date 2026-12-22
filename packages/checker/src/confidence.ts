/**
 * How sure the run is of each finding, and how that gets settled.
 *
 * A pass marks a finding low when it knows something the finding rests
 * on went unread: a consumer it read in part, a value it could not
 * evaluate. After dedupe, `checkAll` adds the low confidence of either
 * side the finding cites, with the reason the extract recorded. The
 * severity never changes with confidence. A reader filters on it.
 */

import { summariesAtSide, summariesByRef } from "./sideSummary.js";

import type {
  BehavioralSummary,
  Finding,
  FindingConfidence,
} from "@suss/behavioral-ir";

export const HIGH_CONFIDENCE: FindingConfidence = {
  level: "high",
  reasons: [],
};

export type ConfidenceLevel = FindingConfidence["level"];

/** A finding's confidence. One a pass made before `checkAll` settled it counts as high. */
export function confidenceOf(finding: Finding): FindingConfidence {
  return finding.confidence ?? HIGH_CONFIDENCE;
}

/** The finding marked low, with this reason added to any it has. */
export function markedLow(finding: Finding, reason: string): Finding {
  const reasons = confidenceOf(finding).reasons;
  return {
    ...finding,
    confidence: {
      level: "low",
      reasons: reasons.includes(reason) ? reasons : [...reasons, reason],
    },
  };
}

/** The finding marked low with every reason that isn't null, or left alone when they all are. */
export function markedLowForEach(
  finding: Finding,
  reasons: readonly (string | null)[],
): Finding {
  return reasons.reduce<Finding>(
    (marked, reason) => (reason === null ? marked : markedLow(marked, reason)),
    finding,
  );
}

/**
 * The confidence of two findings merged into one. Either one shows the
 * claim, so one that is high makes the merged finding high.
 */
export function eitherConfidence(
  a: Finding,
  b: Finding,
): FindingConfidence | undefined {
  if (a.confidence === undefined && b.confidence === undefined) {
    return undefined;
  }
  const first = confidenceOf(a);
  const second = confidenceOf(b);
  if (first.level === "high" || second.level === "high") {
    return HIGH_CONFIDENCE;
  }
  return {
    level: "low",
    reasons: [...new Set([...first.reasons, ...second.reasons])],
  };
}

/**
 * Every finding with its confidence set, adding the low confidence of
 * either side the finding cites, with the reason the summary at that
 * side records.
 */
export function withSideConfidence(
  findings: readonly Finding[],
  summaries: readonly BehavioralSummary[],
): Finding[] {
  const byRef = summariesByRef(summaries);
  return findings.map((finding) => {
    // A note says what suss could not compare, which is its own reason.
    const settled: Finding =
      finding.kind === "lowConfidence"
        ? markedLow(finding, finding.description)
        : { ...finding, confidence: confidenceOf(finding) };
    return [finding.provider, finding.consumer].reduce((marked, side) => {
      const low = summariesAtSide(side, byRef).find(
        (summary) => summary.confidence.level === "low",
      );
      return low === undefined
        ? marked
        : markedLow(marked, sideReason(side.summary, low.confidence.reason));
    }, settled);
  });
}

/** The reason a finding gives for resting on a summary with low confidence. */
export function sideReason(ref: string, reason: string | undefined): string {
  return reason === undefined
    ? `suss read ${ref} with low confidence`
    : `suss read ${ref} with low confidence: ${reason}`;
}
