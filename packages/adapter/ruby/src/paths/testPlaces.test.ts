import { describe, expect, it } from "vitest";

import { children, field } from "../ast.js";
import { parseRuby } from "../parser.js";
import { placeOfTest } from "./testPlaces.js";

import type { RbNode } from "../parser.js";

const TESTED = new Set(["if", "if_modifier"]);

const testsIn = (node: RbNode): RbNode[] => [
  ...(TESTED.has(node.type) ? [field(node, "condition") as RbNode] : []),
  ...children(node).flatMap(testsIn),
];

/** Whether the two tests that aren't of `other` read the same values. */
async function bothReadSame(...lines: string[]): Promise<boolean> {
  const tree = await parseRuby(
    ["def work(conn, state, rows, other)", ...lines, "end"].join("\n"),
  );
  const [one, second, ...more] = testsIn(tree.rootNode).filter(
    ({ text }) => text !== "other",
  );
  expect(more).toEqual([]);
  const { places, file } = placeOfTest(one as RbNode);
  return file.readSame(places, placeOfTest(second as RbNode).places);
}

describe("two Ruby tests with the same text", () => {
  it.each([
    ["a write", ["return if conn", "conn = open", "close if conn"]],
    [
      "a write after the block was made and before it runs",
      [
        "return if conn",
        "late = proc { close if conn }",
        "conn = open",
        "late.call",
      ],
    ],
    [
      "a write in another block",
      [
        "return if conn",
        "transaction { conn = open }",
        "transaction { close if conn }",
      ],
    ],
    [
      "an instance variable and a call",
      ["return if @conn", "log", "close if @conn"],
    ],
    [
      "an instance variable and a block",
      ["return if @conn", "transaction { close if @conn }"],
    ],
  ])("may read other values with %s", async (_what, lines) => {
    expect(await bothReadSame(...lines)).toBe(false);
  });

  it.each([
    ["a call", ["return if conn", "log", "close if conn"]],
    [
      "a block around the second one",
      ["return if conn", "transaction { close if conn }"],
    ],
    [
      "one write, and a block around the second one",
      ["one = open", "return if one", "transaction { close if one }"],
    ],
    [
      "a write on a way that never got to the first one",
      [
        "if other",
        "  conn = open",
        "else",
        "  return if conn",
        "end",
        "close if conn",
      ],
    ],
    [
      "a new element, since an empty list is true",
      ["return if rows", "rows << 1", "close if rows"],
    ],
  ])("read the same values with %s", async (_what, lines) => {
    expect(await bothReadSame(...lines)).toBe(true);
  });
});
