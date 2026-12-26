import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { pointsOf, statementsOf } from "@suss/resolution";

import { blocks, endsInSteps, withReadAfter } from "../__fixtures__/waysOut.js";
import { children, field } from "../ast.js";
import { parsePython } from "../parser.js";
import { flowOf, hasFlow, isStatement } from "./nameFlow.js";

import type { Language } from "@suss/resolution";
import type { PyNode } from "../parser.js";

describe("the table of constructs", () => {
  it("says how every kind of statement runs", () => {
    const grammar = readFileSync(
      new URL("../../grammar/tree-sitter-python.wasm", import.meta.url),
      "latin1",
    );
    const kinds = [
      ...new Set(grammar.match(/[a-z_]+_(statement|definition)(?=\0)/g)),
    ].filter((kind) => !kind.startsWith("_") && isStatement(kind));
    expect(kinds).toContain("while_statement");
    expect(kinds.filter((kind) => !hasFlow(kind))).toEqual([]);
  });
});

describe("the walk of names and the steps of a body", () => {
  it("agree on which arms end", async () => {
    let compared = 0;
    const apart = new Set<string>();
    for (const [name, written] of blocks()) {
      if (GOES_ELSEWHERE_IN_STEPS.test(written)) {
        continue;
      }
      const { rootNode } = await parsePython(withReadAfter(written));
      compared++;
      if (endsInWalk(rootNode) !== endsInSteps(rootNode)) {
        apart.add(`${name}\n${written}`);
      }
    }
    expect([...apart]).toEqual([]);
    expect(compared).toBeGreaterThan(1000);
  });

  it.each([
    ["ends at a return in a with", "with f():\n  return", true],
    ["goes on after a loop that nothing leaves", "while True:\n  f()", false],
  ])("%s", async (_, written, ends) => {
    const { rootNode } = await parsePython(withReadAfter(written));
    expect(endsInWalk(rootNode)).toBe(ends);
  });
});

/** The steps go on after a `with`, whose object may stop an error, and end at a loop that nothing leaves. */
const GOES_ELSEWHERE_IN_STEPS = /with|while True/;

/** The same by the walk: whether the name written at the end of the block has a path to it. */
function endsInWalk(rootNode: PyNode): boolean {
  const loop = rootNode.namedChildren.at(-1) as PyNode;
  const body = field(loop, "body") as PyNode;
  const language: Language<PyNode> = {
    flowOf,
    childrenOf: children,
    nameAt: (node) => (node.text === "after" ? "after" : null),
    keyOf: () => "after",
    startsNew: () => false,
    functionNamed: () => null,
  };
  return !pointsOf(statementsOf(children(body), language), "join").reads.has(
    "after",
  );
}
