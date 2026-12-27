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

const ARMS = new Set(["when", "in_clause"]);

const armsIn = (node: RbNode): RbNode[] => [
  ...(ARMS.has(node.type) ? [node] : []),
  ...children(node).flatMap(armsIn),
];

/** The lines where only one of the first and the last arm can run. */
async function linesOfOneArm(
  ...lines: string[]
): Promise<{ start: number; end: number } | null> {
  const tree = await parseRuby(lines.join("\n"));
  const arms = armsIn(tree.rootNode).map(placeOfTest);
  const [first, last] = [arms[0], arms.at(-1)];
  if (first === undefined || last === undefined) {
    throw new Error("the program has no case");
  }
  expect(arms.every(({ isArm }) => isArm)).toBe(true);
  return first.file.linesOfOneArm(first.places, last.places);
}

describe("the tests of two arms", () => {
  it.each([
    ["two values", ["  case kind", '  when "a", "b" then one', '  when "c"']],
    ["no subject", ["  case", "  when rows.a? then one", "  when rows.b?"]],
    ["a field", ["  case @kind", '  when "a" then @kind = 1', "  when 1"]],
    ["patterns", ["  case kind", "  in { a: 1 } then one", "  in { b: 1 }"]],
  ])("run one at a time with %s", async (_what, arms) => {
    const lines = ["def work(kind, rows)", ...arms, "    two", "  end", "end"];

    expect(await linesOfOneArm(...lines)).toEqual({ start: 1, end: 7 });
  });

  it("run one at a time until a `retry` starts again", async () => {
    const lines = [
      "def work(kind)",
      "  begin",
      "    case kind.call",
      '    when "a" then one',
      '    when "b" then two',
      "    end",
      "  rescue IOError",
      "    retry",
      "  end",
      "  head :ok",
      "end",
    ];

    expect(await linesOfOneArm(...lines)).toEqual({ start: 2, end: 9 });
  });

  it("run one at a time in one call of a block, and in one round of a loop", async () => {
    const arms = ['when "a" then one', 'when "b" then next', "end"];

    expect(
      await linesOfOneArm(
        "def work(rows)",
        "  rows.each do |kind|",
        "    case kind",
        ...arms,
        "  end",
        "end",
      ),
    ).toEqual({ start: 2, end: 7 });
    expect(
      await linesOfOneArm(
        "begin_work",
        "while more?",
        "case kind",
        ...arms,
        "end",
      ),
    ).toEqual({ start: 2, end: 7 });
  });
});
