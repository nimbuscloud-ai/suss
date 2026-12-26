import { describe, expect, it } from "vitest";

import { NOT_COUNTED } from "@suss/resolution/body";

import { fakeTree } from "./__fixtures__/fakeTree.js";
import { MirroredTree } from "./mirroredTree.js";
import {
  type DecidedBy,
  isWithin,
  NodesByPlace,
  placeKey,
} from "./nodesByPlace.js";

import type { If, Leave, Read } from "@suss/resolution/body";

const SOURCE = "run unless paid";
const read = (start: number, end: number) => ({
  type: "identifier",
  start,
  end,
});
const { rootNode } = new MirroredTree(
  SOURCE,
  fakeTree({
    type: "program",
    start: 0,
    end: 15,
    children: [
      {
        type: "unless_modifier",
        start: 0,
        end: 15,
        children: [
          { ...read(0, 3), field: "body" },
          { type: "unless", start: 4, end: 10, named: false },
          { ...read(11, 15), field: "condition" },
        ],
      },
    ],
  }),
);
const nodes = new NodesByPlace(rootNode);

const DECIDED_BY: DecidedBy = {
  unless_modifier: (node) => ({
    test: node.childForFieldName("condition"),
    isTrue: false,
  }),
};

const at = (start: number, end: number) => ({
  number: NOT_COUNTED,
  start,
  end,
});

const PAID: Read = {
  kind: "read",
  ...at(11, 15),
  variable: { name: "paid", declaredBy: "outside", nth: 0, isMember: false },
};

const branch = (step: Partial<If> = {}): If => ({
  kind: "if",
  ...at(0, 15),
  isWritten: true,
  test: { kind: "isTrue", ...at(11, 15), of: PAID },
  steps: [],
  otherwise: [],
  ...step,
});

describe("NodesByPlace", () => {
  it("finds the node of a type that has a place, and none when another one has it", () => {
    const place = { start: 0, end: 15 };
    expect(nodes.at(place, new Set(["unless_modifier"]))?.text).toBe(SOURCE);
    expect(nodes.at(place, new Set(["program"]))?.type).toBe("program");
    expect(nodes.at(place, new Set(["identifier"]))).toBeNull();
  });

  it("finds what starts at an offset, whatever its end is", () => {
    expect(nodes.startingAt(0, new Set(["unless_modifier"]))?.text).toBe(
      SOURCE,
    );
    expect(nodes.startingAt(4, new Set(["identifier"]))).toBeNull();
  });

  it("gives the text of a place that no node has", () => {
    expect(nodes.conditionAt({ start: 0, end: 10 })).toEqual({
      sourceText: "run unless",
      expression: null,
    });
    expect(nodes.conditionAt({ start: 11, end: 15 }).expression?.text).toBe(
      "paid",
    );
  });

  it("reads the test of a branch the way the source writes it", () => {
    const { condition, holdsInSteps } = nodes.testOf(branch(), DECIDED_BY);
    expect([condition.sourceText, holdsInSteps]).toEqual(["paid", false]);
  });

  it("reads the place of the test for syntax that isn't listed", () => {
    const { condition, holdsInSteps } = nodes.testOf(branch(), {});
    expect([condition.sourceText, holdsInSteps]).toEqual(["paid", true]);
  });

  it("reads the place of the branch for the test of a loop that has steps", () => {
    const leaves: Leave = {
      kind: "leave",
      ...at(11, 15),
      isWritten: false,
      block: { kind: "block", ...at(0, 15), isWritten: false, steps: [] },
    };
    const step = branch({
      ...at(11, 15),
      isWritten: false,
      test: { kind: "isTrue", ...at(0, 3), of: PAID },
      otherwise: [leaves],
    });
    const { condition } = nodes.testOf(step, DECIDED_BY);
    expect(condition.sourceText).toBe("paid");
  });
});

describe("placeKey", () => {
  it("is another one for each place", () => {
    const places = [0, 1, 2 ** 25].flatMap((start) =>
      [0, 1, 2 ** 25].map((length) => ({ start, end: start + length })),
    );
    expect(new Set(places.map(placeKey)).size).toBe(places.length);
  });
});

describe("isWithin", () => {
  it("is true for the same place and for one inside", () => {
    const outer = { start: 2, end: 8 };
    expect(
      [outer, { start: 3, end: 8 }].map((one) => isWithin(one, outer)),
    ).toEqual([true, true]);
    expect(isWithin({ start: 1, end: 4 }, outer)).toBe(false);
  });
});
