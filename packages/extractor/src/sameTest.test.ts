import { describe, expect, it } from "vitest";

import { fakeTree } from "./paths/__fixtures__/fakeTree.js";
import { type MirroredNode, MirroredTree } from "./paths/mirroredTree.js";
import {
  agree,
  areOtherArms,
  contradict,
  entersHandlerOf,
  placesInTrees,
  rawConditionOf,
  states,
  testedAt,
  withPlaceOf,
} from "./sameTest.js";

import type { Predicate } from "@suss/behavioral-ir";
import type { RawCondition } from "./index.js";

const SOURCE = `conn and up; conn; conn = open(); conn; case kind
when 1 then one
when 2 then two
end`;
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
        leaf("kind"),
        { ...leaf("when 1"), type: "when", children: [leaf("1")] },
        { ...leaf("when 2"), type: "when", children: [leaf("2")] },
      ],
    }),
  ).rootNode;
}

/** The nodes in the order they're written, each one before the ones inside it. */
const nodesIn = (node: MirroredNode): MirroredNode[] => [
  node,
  ...node.children.flatMap(nodesIn),
];

/** A file where two tests read the same unless the write is between them. Only one arm runs, from the first `when` on. */
const fileOf: Parameters<typeof placesInTrees>[0] = (_root, lineOf) => ({
  readSame: ([one], [other]) =>
    (one?.start ?? 0) < WRITE === (other?.start ?? 0) < WRITE,
  linesOfOneArm: ([, one], [, other]) =>
    one?.start === other?.start
      ? null
      : {
          start: lineOf(SOURCE.indexOf("when")),
          end: lineOf(SOURCE.length),
        },
});

const placeIn = placesInTrees(fileOf, (node) =>
  node.type === "when" && kind !== undefined ? [kind, ...node.children] : null,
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
const [, , inside, , before, after, kind, first, , second] = nodesIn(root);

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

describe("the conditions of two arms", () => {
  const one = condition(first);
  const other = condition(second);
  const lines = { start: 2, end: 3 };

  it("can't both have come out true where only one arm runs", () => {
    expect(areOtherArms(one, other, lines)).toBe(true);
    expect(areOtherArms(one, one, lines)).toBe(false);
  });

  it("can both have come out true by the time a path ends somewhere else", () => {
    expect(areOtherArms(one, other, { start: 1, end: 3 })).toBe(false);
    expect(areOtherArms(one, other, { start: 3, end: 5 })).toBe(false);
  });

  it("say nothing about each other when one of them came out false", () => {
    const failed = condition(second, "negative");
    expect(areOtherArms(one, failed, lines)).toBe(false);
    expect(areOtherArms(failed, one, lines)).toBe(false);
  });

  it("aren't any other tests, and aren't in two files", () => {
    const elsewhere = nodesIn(parsed()).find(({ text }) => text === "when 2");
    expect(areOtherArms(one, condition(before), lines)).toBe(false);
    expect(areOtherArms(condition(before), one, lines)).toBe(false);
    expect(areOtherArms(one, condition(elsewhere), lines)).toBe(false);
  });
});

describe("a condition that says an unknown error got to a handler", () => {
  const lines = { start: 3, end: 8 };
  const caught = rawConditionOf(
    {
      sourceText: "catch",
      polarity: "positive",
      source: "catchBlock",
      expression: null,
      handlerOf: lines,
    },
    null,
    null,
  );

  it("is of the try on those lines and of no other", () => {
    expect(entersHandlerOf(caught, { ...lines })).toBe(true);
    expect(entersHandlerOf(caught, { start: 3, end: 9 })).toBe(false);
    expect(entersHandlerOf(condition(inside), lines)).toBe(false);
  });

  it("is still of that try in a copy", () => {
    expect(entersHandlerOf({ ...caught }, lines)).toBe(false);
    expect(entersHandlerOf(withPlaceOf(caught, { ...caught }), lines)).toBe(
      true,
    );
  });
});

describe("what a condition with parts states", () => {
  const isTrue = (name: string): Predicate => ({
    type: "truthinessCheck",
    subject: { type: "dependency", name, accessChain: [] },
    negated: false,
  });
  const not = (operand: Predicate): Predicate => ({
    type: "negation",
    operand,
  });
  const both = (op: "and" | "or", ...operands: Predicate[]): Predicate => ({
    type: "compound",
    op,
    operands,
  });
  const came = (
    structured: Predicate | null,
    polarity: RawCondition["polarity"],
  ): RawCondition => ({
    sourceText: "written another way each time".slice(0, ++written),
    structured,
    polarity,
    source: "explicit",
  });
  let written = 0;
  const ok = isTrue("ok");
  const fresh = isTrue("fresh");

  it("is each part of an `and` that came out true", () => {
    const branch = came(both("and", ok, fresh), "positive");
    expect(states(branch, came(ok, "positive"))).toBe(true);
    expect(states(branch, came(ok, "negative"))).toBe(false);
  });

  it("is no part of an `and` that came out false", () => {
    const branch = came(both("and", ok, fresh), "negative");
    expect(states(branch, came(ok, "negative"))).toBe(false);
  });

  it("is that each part of an `or` that came out false is false", () => {
    const failed = came(both("or", not(ok), fresh), "negative");
    expect(states(failed, came(ok, "positive"))).toBe(true);
    expect(states(failed, came(fresh, "negative"))).toBe(true);
  });

  it("covers a guard with parts when it states every one of them", () => {
    const guard = came(both("and", ok, fresh), "positive");
    expect(states(came(both("and", fresh, ok), "positive"), { ...guard })).toBe(
      true,
    );
    expect(states(came(ok, "positive"), guard)).toBe(false);
  });

  it("is nothing for a condition with no predicate", () => {
    expect(states(came(ok, "positive"), came(null, "positive"))).toBe(false);
    expect(states(came(null, "positive"), came(ok, "positive"))).toBe(false);
  });
});

describe("placesInTrees", () => {
  it("gives a condition inside another one its own place", () => {
    const place = inside && placeIn(inside);
    expect(place?.places).toEqual([{ start: 0, end: 4 }]);
    expect(place?.isArm).toBe(false);
  });

  it("gives an arm of a case the places of what it reads", () => {
    const [subject, value] = [SOURCE.indexOf("kind"), SOURCE.indexOf("1")];
    const place = first && placeIn(first);
    expect(place?.isArm).toBe(true);
    expect(place?.places).toEqual([
      { start: subject, end: subject + 4 },
      { start: value, end: value + 1 },
    ]);
  });
});
