import { describe, expect, it } from "vitest";

import { sharedGatingConditions } from "./gatingConditions.js";

import type { RawCondition } from "../index.js";
import type { TestedAt } from "../sameTest.js";
import type { ConditionInfo } from "./structuredStatement.js";

const condition = (
  sourceText: string,
  polarity: "positive" | "negative" = "positive",
): ConditionInfo<null> => ({
  sourceText,
  polarity,
  source: "explicit",
  expression: null,
});

describe("what every path to a terminal agrees on", () => {
  it("claims nothing when nobody reached the terminal", () => {
    expect(sharedGatingConditions(undefined, null)).toEqual([]);
    expect(sharedGatingConditions([], null)).toEqual([]);
  });

  it("keeps the conditions of a terminal reached one way", () => {
    expect(sharedGatingConditions([[condition("a")]], null)).toEqual([
      {
        sourceText: "a",
        structured: null,
        polarity: "positive",
        source: "explicit",
      },
    ]);
  });

  it("keeps only what two paths share", () => {
    const paths = [
      [condition("a"), condition("b")],
      [condition("a"), condition("c")],
    ];
    expect(
      sharedGatingConditions(paths, null).map((c) => c.sourceText),
    ).toEqual(["a"]);
  });

  it("leaves out a test that reads another value on each path", () => {
    const at = (place: number): ConditionInfo<number> => ({
      ...condition("a"),
      expression: place,
    });
    const file: TestedAt["file"] = {
      readSame: ([a], [b]) => a?.start === 1 && b?.start === 2,
      linesOfOneArm: () => null,
    };
    const shared = (one: number, other: number): RawCondition[] =>
      sharedGatingConditions([[at(one)], [at(9), at(other)]], (place) => ({
        places: [{ start: place, end: place }],
        isArm: false,
        file,
      }));
    expect(shared(1, 1)).toHaveLength(1);
    expect(shared(1, 2)).toHaveLength(1);
    expect(shared(1, 3)).toEqual([]);
  });

  it("treats one test and its negation as different conditions", () => {
    const paths = [[condition("a")], [condition("a", "negative")]];
    expect(sharedGatingConditions(paths, null)).toEqual([]);
  });

  it("claims nothing when one path is unconditional", () => {
    expect(sharedGatingConditions([[condition("a")], []], null)).toEqual([]);
  });

  it("leaves the predicate unparsed, since the engine never read one", () => {
    const [only] = sharedGatingConditions([[condition("a")]], null);
    expect(only?.structured).toBeNull();
  });
});
