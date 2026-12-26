import { describe, expect, it } from "vitest";

import { NOT_COUNTED } from "@suss/resolution/body";

import { fakeTree } from "./paths/__fixtures__/fakeTree.js";
import { MirroredTree } from "./paths/mirroredTree.js";
import { valuesInTrees, writtenValues } from "./valuesInTrees.js";

import type { TestedValueAt } from "@suss/resolution";
import type { MirroredNode } from "./paths/mirroredTree.js";

const SOURCE = "m = error; show(m)";

/** The program `m = error; show(m)`, with a node for `error` and one for the `m` that's shown. */
function program(): MirroredNode {
  const node = (start: number, end: number) => ({
    type: "identifier",
    start,
    end,
  });
  return new MirroredTree(
    SOURCE,
    fakeTree({
      type: "program",
      start: 0,
      end: SOURCE.length,
      children: [node(4, 9), node(16, 17)],
    }),
  ).rootNode;
}

const nameIn = (root: MirroredNode): MirroredNode => {
  const name = root.namedChild(1);
  if (name === null) {
    throw new Error("the program shows a name");
  }
  return name;
};

const writtenAt = (start: number, end: number): TestedValueAt => ({
  value: {
    kind: "literal",
    is: "text",
    text: "",
    number: NOT_COUNTED,
    start,
    end,
  },
  passed: [],
});

describe("valuesInTrees", () => {
  it("gives the node of each value, and null for one that isn't written out", () => {
    const valuesOf = valuesInTrees(() => ({
      at: ({ start, end }) =>
        SOURCE.slice(start, end) === "m"
          ? [writtenAt(4, 9), { value: null, passed: [] }]
          : null,
    }));
    const root = program();
    const nodes = writtenValues(valuesOf(nameIn(root)));
    expect(nodes.map((node) => node?.text ?? null)).toEqual(["error", null]);
  });

  it("has one unknown value for a name whose values nobody can tell", () => {
    const valuesOf = valuesInTrees(() => ({ at: () => null }));
    expect(writtenValues(valuesOf(nameIn(program())))).toEqual([null]);
  });

  it("asks for the values of a file once", () => {
    let asked = 0;
    const valuesOf = valuesInTrees(() => {
      asked += 1;
      return { at: () => [] };
    });
    const root = program();
    valuesOf(nameIn(root));
    valuesOf(nameIn(root));
    expect(asked).toBe(1);
    valuesOf(nameIn(program()));
    expect(asked).toBe(2);
  });
});
