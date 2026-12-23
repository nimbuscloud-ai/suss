/** Reads and writes the file of known gaps, which only gets shorter unless somebody says what to add. */

import fs from "node:fs";

import { GAPS } from "./outcomes.js";

import type { KnownGaps } from "./outcomes.js";

const FILE = new URL("knownGaps.json", import.meta.url);

export function readKnownGaps(): KnownGaps {
  return JSON.parse(fs.readFileSync(FILE, "utf8")) as KnownGaps;
}

export function writeKnownGaps(gaps: KnownGaps): void {
  fs.writeFileSync(FILE, `${JSON.stringify(gaps, null, 2)}\n`);
}

/** How many gaps of each kind the file has. */
export function countsOf(gaps: KnownGaps): Record<keyof KnownGaps, number> {
  const count = (kind: keyof KnownGaps) =>
    Object.values(gaps[kind]).flatMap((one) => Object.values(one)).length;
  return {
    wrong: count("wrong"),
    missing: count("missing"),
    noted: count("noted"),
    missingDirectly: count("missingDirectly"),
  };
}

interface Gap {
  readonly seed: string;
  /** The rewrite, or null for what the direct program's run leaves out. */
  readonly change: string | null;
  readonly what: string;
  /** Its place in `GAPS`, so a lower one is worse. */
  readonly badness: number;
}

function listed(gaps: KnownGaps): Gap[] {
  const rewrites = GAPS.flatMap((kind, badness) =>
    Object.entries(gaps[kind]).flatMap(([seed, differences]) =>
      Object.entries(differences).map(([change, what]) => ({
        seed,
        change,
        what,
        badness,
      })),
    ),
  );
  const direct = Object.entries(gaps.missingDirectly).flatMap(([seed, parts]) =>
    parts.map((what) => ({ seed, change: null, what, badness: 0 })),
  );
  return [...rewrites, ...direct];
}

function isKnown(gap: Gap, known: readonly Gap[]): boolean {
  return known.some(
    (one) =>
      one.seed === gap.seed &&
      one.change === gap.change &&
      one.badness <= gap.badness &&
      (gap.change !== null || one.what === gap.what),
  );
}

/**
 * The gaps in `found` that `known` doesn't have, or has as something less
 * bad. `added` has the seeds and the rewrites that are new.
 */
export function newGaps(
  found: KnownGaps,
  known: KnownGaps,
  added: readonly string[],
): string[] {
  const before = listed(known);
  return listed(found)
    .filter((gap) => !isKnown(gap, before))
    .filter(
      ({ seed, change }) =>
        !added.includes(seed) &&
        !added.some((form) => change?.endsWith(`: ${form}`)),
    )
    .map(({ seed, change, what }) => `${seed}, ${change ?? "direct"}: ${what}`);
}
