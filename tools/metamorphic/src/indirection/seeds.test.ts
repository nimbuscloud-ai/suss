import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { GAPS, REWRITE_GAPS } from "./knownGaps.js";
import { changeName } from "./outcomes.js";
import { programFor } from "./program.js";
import { PROGRAM_SEEDS } from "./seeds.js";
import { changesOf, seedName } from "./verdicts.js";
import { WITHOUT_SEED } from "./withoutSeed.js";

const PACKS = new URL("../../../../packages/packs/src/", import.meta.url);

function packNames(): string[] {
  return fs
    .readdirSync(PACKS)
    .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
    .map((file) => path.basename(file, ".ts"));
}

describe("the seeds", () => {
  it("cover every pack, or say why one has none", () => {
    const seeded = new Set(PROGRAM_SEEDS.map((seed) => seed.pack));
    const uncovered = packNames().filter(
      (pack) => !seeded.has(pack) && WITHOUT_SEED[pack] === undefined,
    );
    expect(uncovered).toEqual([]);
  });

  it("have no reason written down for a pack that has a seed, or that is gone", () => {
    const seeded = new Set(PROGRAM_SEEDS.map((seed) => seed.pack));
    const packs = new Set(packNames());
    expect(
      Object.keys(WITHOUT_SEED).filter(
        (pack) => seeded.has(pack) || !packs.has(pack),
      ),
    ).toEqual([]);
  });

  // A seed's text can use an object that isn't in its `Parts`, and the types don't catch that.
  it("write every piece of a program", () => {
    const unwritten = PROGRAM_SEEDS.flatMap((seed) =>
      [null, ...changesOf(seed)]
        .filter((change) =>
          Object.entries(programFor(seed.parts, change) ?? {}).some(
            ([file, text]) =>
              seed.parts.library[file] === undefined &&
              /\bundefined\b/.test(text),
          ),
        )
        .map((change) => [seedName(seed), change]),
    );
    expect(unwritten).toEqual([]);
  });

  it("have a rewrite for every known gap", () => {
    const known = REWRITE_GAPS.read();
    const rewrites = new Set(
      PROGRAM_SEEDS.flatMap((seed) =>
        changesOf(seed).map(
          (change) => `${seedName(seed)}, ${changeName(change)}`,
        ),
      ),
    );
    const written = GAPS.flatMap((gap) =>
      Object.entries(known[gap]).flatMap(([seed, differences]) =>
        Object.keys(differences).map((change) => `${seed}, ${change}`),
      ),
    );
    expect(written.filter((one) => !rewrites.has(one))).toEqual([]);
  });
});
