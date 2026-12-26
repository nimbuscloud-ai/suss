import { describe, expect, it } from "vitest";

import { fakeTree } from "./paths/__fixtures__/fakeTree.js";
import { type MirroredNode, MirroredTree } from "./paths/mirroredTree.js";
import {
  agree,
  contradict,
  placesInTrees,
  type TestedAt,
  testedAt,
} from "./sameTest.js";

import type { RawCondition } from "./index.js";

const SOURCE = "conn and up; conn; conn = open(); conn; case kind when 1";
const WRITE = SOURCE.indexOf("conn =");

const leaf = (text: string, from = 0) => {
  const start = SOURCE.indexOf(text, from);
  return { type: "test", start, end: start + text.length };
};

function parsed(): MirroredNode {
  return new MirroredTree(
    SOURCE,
    fakeTree({
      type: "program",
      start: 0,
      end: SOURCE.length,
      children: [
        { ...leaf("conn and up"), children: [leaf("conn"), leaf("up")] },
        leaf("conn", 5),
        leaf("conn", WRITE + 5),
        {
          ...leaf("case kind when 1"),
          type: "case",
          children: [leaf("kind"), leaf("1")],
        },
      ],
    }),
  ).rootNode;
}

/** The nodes in the order they're written, each one before the ones inside it. */
const nodesIn = (node: MirroredNode): MirroredNode[] => [
  node,
  ...node.children.flatMap(nodesIn),
];

/** A file where two tests read the same unless the write is between them. */
const fileOf = (): TestedAt["file"] => ({
  readSame: ([one], [other]) =>
    (one?.start ?? 0) < WRITE === (other?.start ?? 0) < WRITE,
});

const placeIn = placesInTrees(fileOf, (node) =>
  node.type === "case" ? node.children : null,
);

const condition = (
  node: MirroredNode | undefined,
  polarity: RawCondition["polarity"] = "positive",
): RawCondition => {
  if (node === undefined) {
    throw new Error("the tree has fewer nodes than the test asks for");
  }
  const raw: RawCondition = {
    sourceText: node.text,
    structured: null,
    polarity,
    source: "explicit",
  };
  return testedAt(raw, placeIn(node));
};

const root = parsed();
const [, , inside, , before, after, arm] = nodesIn(root);

describe("two conditions with one text", () => {
  it("are one test when nothing between them writes what they read", () => {
    const failed = condition(before, "negative");
    expect(agree(condition(inside), condition(before))).toBe(true);
    expect(contradict(condition(inside), failed)).toBe(true);
    expect(agree(condition(inside), failed)).toBe(false);
  });

  it("are two tests when the name is written again between them", () => {
    expect(agree(condition(before), condition(after))).toBe(false);
    expect(contradict(condition(before), condition(after, "negative"))).toBe(
      false,
    );
  });

  it("are two tests when they're in two files", () => {
    const [, , elsewhere] = nodesIn(parsed());
    expect(agree(condition(inside), condition(elsewhere))).toBe(false);
  });
});

describe("placesInTrees", () => {
  it("gives a condition inside another one its own place", () => {
    expect(inside && placeIn(inside).places).toEqual([{ start: 0, end: 4 }]);
  });

  it("gives an arm of a case the places of what it reads", () => {
    const [kind, one] = [SOURCE.indexOf("kind"), SOURCE.indexOf("1")];
    expect(arm && placeIn(arm).places).toEqual([
      { start: kind, end: kind + 4 },
      { start: one, end: one + 1 },
    ]);
  });
});
