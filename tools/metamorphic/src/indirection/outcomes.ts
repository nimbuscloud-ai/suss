/** What every rewrite of a seed gives, and the ones known to differ from the direct program. */

import { gapsAmong } from "./knownGaps.js";
import { seedName, verdictsOn } from "./verdicts.js";

import type { KnownGaps } from "./knownGaps.js";
import type { Change } from "./program.js";
import type { ProgramSeed } from "./seed.js";
import type { Verdict } from "./verdicts.js";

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

export function gapsIn(outcomes: readonly SeedOutcomes[]): KnownGaps {
  const cells = outcomes.flatMap(({ seed, verdicts }) =>
    verdicts.map(({ change, verdict }) => ({
      column: seedName(seed),
      row: changeName(change),
      ...verdict,
    })),
  );
  const missing = outcomes.filter((one) => one.missingDirectly.length > 0);
  return {
    ...gapsAmong(cells),
    missingDirectly: Object.fromEntries(
      missing.map((one) => [seedName(one.seed), one.missingDirectly]),
    ),
  };
}

export async function outcomesOf(
  seed: ProgramSeed,
  changes?: readonly Change[],
): Promise<SeedOutcomes> {
  return { seed, ...(await verdictsOn(seed, changes)) };
}
