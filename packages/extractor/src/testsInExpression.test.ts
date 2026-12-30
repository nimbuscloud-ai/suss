import { describe, expect, it } from "vitest";

import { fakeTree } from "./paths/__fixtures__/fakeTree.js";
import { MirroredTree } from "./paths/mirroredTree.js";
import { behindTestsInExpression } from "./testsInExpression.js";

import type { Predicate } from "@suss/behavioral-ir";
import type { TestedAt } from "./sameTest.js";
import type { PassedTest } from "./testedReads.js";

const SOURCE = "ok fresh";
const { rootNode } = new MirroredTree(
  SOURCE,
  fakeTree({
    type: "program",
    start: 0,
    end: SOURCE.length,
    children: [
      { type: "test", start: 0, end: 2 },
      { type: "test", start: 3, end: 8 },
    ],
  }),
);
const [ok, fresh] = rootNode.children as [typeof rootNode, typeof rootNode];

const okIsTrue: Predicate = {
  type: "truthinessCheck",
  subject: { type: "dependency", name: "res", accessChain: ["ok"] },
  negated: false,
};
const file: TestedAt["file"] = {
  readSame: () => true,
  linesOfOneArm: () => null,
};

const behind = (passed: readonly PassedTest<typeof rootNode>[]) =>
  behindTestsInExpression(
    { line: 4 },
    {
      passed,
      statusTest: (test) => (test.id === ok.id ? okIsTrue : null),
      readsPlace: (test) => ({
        places: [{ start: test.startIndex, end: test.endIndex }],
        isArm: false,
        file,
      }),
    },
  );

describe("behindTestsInExpression", () => {
  it("adds a status test the expression makes, with the way it came out", () => {
    const passed = { test: ok, inExpression: true } as const;
    const stated = {
      sourceText: "ok",
      structured: okIsTrue,
      source: "explicit",
    };
    expect(behind([{ ...passed, outcome: true }])).toEqual({
      line: 4,
      preconditions: [{ ...stated, polarity: "positive" }],
    });
    expect(behind([{ ...passed, outcome: false }])).toEqual({
      line: 4,
      preconditions: [{ ...stated, polarity: "negative" }],
    });
  });

  it("leaves out the test of an `if`, which the paths have already", () => {
    expect(behind([{ test: ok, outcome: true }])).toEqual({ line: 4 });
  });

  it("leaves out a test of anything but the status", () => {
    expect(
      behind([{ test: fresh, outcome: true, inExpression: true }]),
    ).toEqual({ line: 4 });
  });
});
