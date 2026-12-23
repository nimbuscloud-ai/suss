/** What every rewrite of a seed gives, and the ones known to differ from the direct program. */

import { seedName, verdictsOn } from "./verdicts.js";

import type { Change } from "./program.js";
import type { ProgramSeed } from "./seed.js";
import type { Verdict } from "./verdicts.js";

/** What differs for each rewrite, by the seed's name and then by the rewrite's. */
type Differences = Record<string, Record<string, string>>;

/** The outcomes that are a gap, the worst one first. */
export const GAPS = ["wrong", "missing", "noted"] as const;

type Gap = (typeof GAPS)[number];

/** The rewrites suss doesn't read like the direct program today. */
export interface KnownGaps extends Record<Gap, Differences> {
  /** What the run on the direct program leaves out, so no rewrite can lose it. */
  missingDirectly: Record<string, readonly string[]>;
}

export interface SeedOutcomes {
  readonly seed: ProgramSeed;
  readonly missingDirectly: readonly string[];
  readonly verdicts: ReadonlyArray<{
    readonly change: Change;
    readonly verdict: Verdict;
  }>;
}

export function changeName({ object, form }: Change): string {
  return `${object}: ${form}`;
}

function differencesOf(
  { verdicts }: SeedOutcomes,
  outcome: Gap,
): Record<string, string> {
  return Object.fromEntries(
    verdicts
      .filter(({ verdict }) => verdict.outcome === outcome)
      .map(({ change, verdict }) => [changeName(change), verdict.what]),
  );
}

/** The gaps in these outcomes, leaving out a seed that has none of a kind. */
export function gapsIn(outcomes: readonly SeedOutcomes[]): KnownGaps {
  const gaps: KnownGaps = {
    wrong: {},
    missing: {},
    noted: {},
    missingDirectly: {},
  };
  for (const one of outcomes) {
    const name = seedName(one.seed);
    for (const outcome of GAPS) {
      const differences = differencesOf(one, outcome);
      if (Object.keys(differences).length > 0) {
        gaps[outcome][name] = differences;
      }
    }

    if (one.missingDirectly.length > 0) {
      gaps.missingDirectly[name] = one.missingDirectly;
    }
  }
  return gaps;
}

export async function outcomesOf(
  seed: ProgramSeed,
  changes?: readonly Change[],
): Promise<SeedOutcomes> {
  return { seed, ...(await verdictsOn(seed, changes)) };
}
