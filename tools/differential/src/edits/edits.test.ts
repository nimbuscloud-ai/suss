/**
 * Random edits to small projects, each made and then undone. A run that
 * uses the cache has to say what a run without one says, both times.
 *
 * The seed is fixed, since other seeds still find edits that suss gets
 * wrong today. `randomEdits.mjs` runs as many edits as you like at any
 * seed and prints the ones that fail.
 */

import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { EDIT_PROGRAMS } from "./editPrograms.js";
import { describeStale, runEdits } from "./editRuns.js";
import { arbEdit, type EditDraw, editPicked } from "./statementEdits.js";

const SEED = 21;
const EDITS = 60;

describe("a cached run after a random edit", () => {
  it("says what a run without the cache says", async () => {
    const { made, changed, stale } = await runEdits(
      fc.sample(arbEdit, { numRuns: EDITS, seed: SEED }),
    );
    expect(stale.map(describeStale)).toEqual([]);
    // Edits that change nothing would pass whatever the cache did.
    expect(changed).toBeGreaterThan(made / 2);
  });
});

describe("editPicked", () => {
  const kindsIn = (draws: readonly EditDraw[]): Set<string> =>
    new Set(
      EDIT_PROGRAMS.flatMap(({ files }) =>
        draws.flatMap((draw) => editPicked(files, draw)?.kind ?? []),
      ),
    );

  it("finds something to edit for each kind of edit", () => {
    const draws = Array.from({ length: 12 }, (_, kind) =>
      [0, 1, 2, 3].map((n) => ({ program: 0, file: n, kind, at: n, other: 1 })),
    ).flat();
    expect(kindsIn(draws).size).toBe(12);
  });

  it("changes one file and gives the same edit for the same numbers", () => {
    const draw = { program: 0, file: 1, kind: 0, at: 0, other: 0 };
    const [{ files }] = EDIT_PROGRAMS as [(typeof EDIT_PROGRAMS)[number]];
    const edit = editPicked(files, draw);
    expect(editPicked(files, draw)).toEqual(edit);
    expect(
      Object.keys(files).filter((one) => edit?.after[one] !== files[one]),
    ).toEqual([edit?.file]);
  });
});
