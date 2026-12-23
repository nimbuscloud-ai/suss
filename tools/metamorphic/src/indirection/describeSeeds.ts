import { describe, expect, it } from "vitest";

import { REWRITE_GAPS } from "./knownGaps.js";
import { changeName, gapsIn, outcomesOf } from "./outcomes.js";
import { SEED_GROUPS } from "./seeds.js";
import { changesOf, seedName } from "./verdicts.js";

import type { KnownGaps } from "./knownGaps.js";
import type { Change } from "./program.js";
import type { ProgramSeed } from "./seed.js";

/**
 * How many rewrites of a seed a pull request skips for each one it runs.
 * All of them take minutes, so the nightly runs those with ALL_REWRITES=1.
 */
const STRIDE = process.env.ALL_REWRITES === "1" ? 1 : 12;

/** Starts at another rewrite for each seed, so that together they run every kind of rewrite. */
function changesToRun(seed: ProgramSeed, at: number): Change[] {
  return changesOf(seed).filter(
    (_change, index) => (index + at) % STRIDE === 0,
  );
}

function knownFor(
  known: KnownGaps,
  seed: ProgramSeed,
  changes: readonly Change[],
): KnownGaps {
  const name = seedName(seed);
  const names = new Set(changes.map(changeName));
  const among = (gaps: Readonly<Record<string, string>> = {}) => {
    const run = Object.entries(gaps).filter(([change]) => names.has(change));
    return run.length === 0 ? {} : { [name]: Object.fromEntries(run) };
  };
  const direct = known.missingDirectly[name];
  return {
    wrong: among(known.wrong[name]),
    missing: among(known.missing[name]),
    noted: among(known.noted[name]),
    missingDirectly: direct === undefined ? {} : { [name]: direct },
  };
}

/** Reads the rewrites of every seed in a group, and expects the known gaps and no others. */
export function describeSeeds(group: keyof typeof SEED_GROUPS): void {
  const known = REWRITE_GAPS.read();
  describe(group, () => {
    for (const [at, seed] of (SEED_GROUPS[group] ?? []).entries()) {
      it(seedName(seed), async () => {
        const changes = changesToRun(seed, at);
        expect(
          gapsIn([await outcomesOf(seed, changes)]),
          "Compared with knownGaps.json. If a gap is gone, take it out of the file.",
        ).toEqual(knownFor(known, seed, changes));
      });
    }
  });
}
