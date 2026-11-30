/**
 * The counts every surface shows: findings by severity, each with how
 * many are low confidence, and how many boundaries were compared out of
 * all the run read. `check`, `map`, the MCP server and the plugin print
 * these numbers, so each counts with these two functions and none of
 * them can disagree with another.
 */

import { HIGH_CONFIDENCE } from "./confidence.js";

import type { Finding, FindingSeverity } from "@suss/behavioral-ir";
import type { ComparedPair } from "./pairing/comparedPair.js";

export interface SeverityCount {
  total: number;
  /** How many of them are low confidence. */
  low: number;
}

export interface FindingCounts {
  total: number;
  low: number;
  error: SeverityCount;
  warning: SeverityCount;
  info: SeverityCount;
}

/** What a count reads off a finding, so a surface's own copy of one counts the same way. */
export type CountedFinding = Pick<Finding, "severity" | "confidence">;

/** Every finding counted once, by severity, `lowConfidence` notes among the info ones. */
export function countFindings(
  findings: readonly CountedFinding[],
): FindingCounts {
  const counts: FindingCounts = {
    total: 0,
    low: 0,
    error: { total: 0, low: 0 },
    warning: { total: 0, low: 0 },
    info: { total: 0, low: 0 },
  };
  for (const finding of findings) {
    const low = (finding.confidence ?? HIGH_CONFIDENCE).level === "low" ? 1 : 0;
    const severity: SeverityCount = counts[finding.severity];
    severity.total += 1;
    severity.low += low;
    counts.total += 1;
    counts.low += low;
  }
  return counts;
}

export const SEVERITIES: readonly FindingSeverity[] = [
  "error",
  "warning",
  "info",
];

export interface ComparedCounts {
  /** Provider and consumer summaries compared, one per pair. */
  pairs: number;
  /** Boundaries with both sides compared, counted by key. */
  compared: number;
  /** Boundaries a provider serves that nothing in the run calls. */
  providersOnly: number;
  /** Boundaries something calls that nothing in the run serves. */
  clientsOnly: number;
  /** Boundaries with no name to pair on. */
  nothingToPair: number;
  /** Every boundary the run read: compared, or one of the three above. */
  total: number;
}

interface Unmatched {
  id: string;
  key: string | null;
}

/**
 * How much a run compared. A route that a service and its document both
 * describe is one boundary, so boundaries are counted by key, the way
 * the unpaired lists group them.
 */
export function countCompared(result: {
  pairs: readonly ComparedPair[];
  unmatched: {
    providers: readonly Unmatched[];
    consumers: readonly Unmatched[];
    unpairable: ReadonlyArray<Unmatched & { reason: string }>;
  };
}): ComparedCounts {
  const { providers, consumers, unpairable } = result.unmatched;
  const compared = new Set(result.pairs.map((pair) => pair.key)).size;
  const providersOnly = keysOf(providers);
  const clientsOnly = keysOf(consumers);
  const nothingToPair = unpairable.filter(
    (u) => u.reason === "unnamedBoundary",
  ).length;
  return {
    pairs: result.pairs.length,
    compared,
    providersOnly,
    clientsOnly,
    nothingToPair,
    total: compared + providersOnly + clientsOnly + nothingToPair,
  };
}

function keysOf(entries: readonly Unmatched[]): number {
  return new Set(entries.map((entry) => entry.key ?? "no name to pair on"))
    .size;
}
