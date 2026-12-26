import { describe, expect, it } from "vitest";

import { type Fake, fakeTree } from "./__fixtures__/fakeTree.js";
import { copyAndFree, MirroredTree } from "./mirroredTree.js";

// `f(x)` on the second line of a two-line source.
const SOURCE = "\nf(x)";
const CALL: Fake = {
  type: "program",
  start: 0,
  end: 5,
  children: [
    {
      type: "call",
      start: 1,
      end: 5,
      children: [
        { type: "identifier", start: 1, end: 2, field: "function" },
        {
          type: "arguments",
          start: 2,
          end: 5,
          field: "arguments",
          children: [
            { type: "(", start: 2, end: 3, named: false },
            { type: "identifier", start: 3, end: 4 },
            { type: ")", start: 4, end: 5, named: false },
          ],
        },
      ],
    },
  ],
};

describe("a copied parse", () => {
  const tree = new MirroredTree(SOURCE, fakeTree(CALL));
  const call = tree.rootNode.namedChild(0);
  const args = call?.childForFieldName("arguments") ?? null;

  it("keeps each node's type, text, field and parent", () => {
    expect(call?.type).toBe("call");
    expect(call?.text).toBe("f(x)");
    expect(call?.childForFieldName("function")?.text).toBe("f");
    expect(call?.childrenForFieldName("arguments").map((n) => n.type)).toEqual([
      "arguments",
    ]);
    expect(args?.parent).toBe(call);
    expect(call?.tree).toBe(tree);
  });

  it("tells named children from tokens", () => {
    expect(args?.childCount).toBe(3);
    expect(args?.namedChildCount).toBe(1);
    expect(args?.namedChild(0)?.text).toBe("x");
    expect(args?.child(0)?.isNamed).toBe(false);
    expect(args?.namedChild(5)).toBeNull();
    expect(call?.namedChildren).toBe(call?.children);
  });

  it("gives rows and columns from the start of the source", () => {
    expect(call?.startPosition).toEqual({ row: 1, column: 0 });
    expect(call?.endPosition).toEqual({ row: 1, column: 4 });
    expect(tree.rootNode.startPosition).toEqual({ row: 0, column: 0 });
  });

  it("finds descendants by type, and the smallest node over a range", () => {
    expect(
      tree.rootNode.descendantsOfType("identifier").map((n) => n.text),
    ).toEqual(["f", "x"]);
    expect(tree.rootNode.descendantsOfType(["call", "arguments"]).length).toBe(
      2,
    );
    expect(tree.rootNode.descendantForIndex(3).text).toBe("x");
    expect(tree.rootNode.descendantForIndex(2, 4).type).toBe("arguments");
    expect(tree.rootNode.descendantForIndex(9).type).toBe("program");
  });

  it("reports an error from an ERROR node or a missing one", () => {
    expect(tree.rootNode.hasError).toBe(false);
    const broken = new MirroredTree(
      "f(",
      fakeTree({
        type: "program",
        start: 0,
        end: 2,
        children: [
          { type: ")", start: 2, end: 2, named: false, missing: true },
        ],
      }),
    );
    expect(broken.rootNode.hasError).toBe(true);
    expect(broken.rootNode.child(0)?.isMissing).toBe(true);
  });

  it("frees the tree it copied from", () => {
    const parsed = fakeTree(CALL);
    const copy = copyAndFree(SOURCE, parsed);
    expect(parsed.deleted).toBe(true);
    expect(copy.rootNode.text).toBe(SOURCE);
    copy.delete();
  });
});
