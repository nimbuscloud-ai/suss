import { describe, expect, it } from "vitest";

import { countsOf, newGaps, REWRITE_GAPS } from "./knownGaps.js";

import type { KnownGaps } from "./knownGaps.js";

/**
 * How many gaps `knownGaps.json` has. A fix takes some out of the file,
 * and lowers these with it. They only go up in a change that adds a seed
 * or a rewrite.
 */
const COUNTS = { wrong: 21, missing: 601, noted: 302, missingDirectly: 17 };

const NONE: KnownGaps = {
  wrong: {},
  missing: {},
  noted: {},
  missingDirectly: {},
};

const NOTED: KnownGaps = {
  ...NONE,
  noted: { redis: { "object: another file": "no call" } },
};

const MISSING: KnownGaps = {
  ...NONE,
  missing: { redis: { "object: another file": "no call" } },
};

describe("knownGaps.json", () => {
  it("only gets shorter", () => {
    expect(countsOf(REWRITE_GAPS.read())).toEqual(COUNTS);
  });
});

describe("newGaps", () => {
  it("finds none when the run found the same gaps, or fewer", () => {
    expect(newGaps(MISSING, MISSING, [])).toEqual([]);
    expect(newGaps(NONE, MISSING, [])).toEqual([]);
  });

  it("finds a gap that isn't in the file", () => {
    expect(newGaps(MISSING, NONE, [])).toEqual([
      "redis, object: another file: no call",
    ]);
  });

  it("finds a gap that got worse, and not one that got better", () => {
    expect(newGaps(MISSING, NOTED, [])).toHaveLength(1);
    expect(newGaps(NOTED, MISSING, [])).toEqual([]);
  });

  it("finds a part of the direct program that suss doesn't read any more", () => {
    const direct = { ...NONE, missingDirectly: { express: ["401"] } };
    expect(newGaps(direct, NONE, [])).toEqual(["express, direct: 401"]);
    expect(newGaps(direct, direct, [])).toEqual([]);
  });

  it("allows the gaps of a seed or a rewrite that is new", () => {
    expect(newGaps(MISSING, NONE, ["redis"])).toEqual([]);
    expect(newGaps(MISSING, NONE, ["another file"])).toEqual([]);
    expect(newGaps(MISSING, NONE, ["express"])).toHaveLength(1);
  });
});
