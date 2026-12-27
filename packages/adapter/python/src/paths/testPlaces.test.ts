import { describe, expect, it } from "vitest";

import { children, field } from "../ast.js";
import { parsePython } from "../parser.js";
import { placeOfTest } from "./testPlaces.js";

import type { PyNode } from "../parser.js";

const testsIn = (node: PyNode): PyNode[] => [
  ...(node.type === "if_statement" ? [field(node, "condition") as PyNode] : []),
  ...children(node).flatMap(testsIn),
];

/** Whether the two tests that aren't of `other` read the same values. */
async function bothReadSame(...lines: string[]): Promise<boolean> {
  const tree = await parsePython(
    ["def work(conn, state, rows, other):", ...lines.map((one) => `  ${one}`)]
      .join("\n")
      .concat("\n"),
  );
  const [one, second, ...more] = testsIn(tree.rootNode).filter(
    ({ text }) => text !== "other",
  );
  expect(more).toEqual([]);
  const { places, file } = placeOfTest(one as PyNode);
  return file.readSame(places, placeOfTest(second as PyNode).places);
}

const CLOSE = ["if conn:", "  close()"];
const CLOSE_LATER = ["def late():", "  if conn:", "    close()"];

describe("two Python tests with the same text", () => {
  it.each([
    ["a write", ["if conn: return", "conn = open()", ...CLOSE]],
    [
      "a write after the function was made and before it runs",
      ["if conn: return", ...CLOSE_LATER, "conn = open()", "late()"],
    ],
    [
      "a write in each round, and a function that runs after the loop",
      [
        "for one in rows:",
        "  if one: log()",
        "  def late():",
        "    if one: close()",
        "  add(late)",
      ],
    ],
    ["an append", ["if rows: return", "rows.append(1)", "if rows: close()"]],
    [
      "a function that appends",
      [
        "def add():",
        "  rows.append(1)",
        "if rows: return",
        "add()",
        "if rows: close()",
      ],
    ],
    [
      "a field and a call",
      ["if state.conn: return", "log()", "if state.conn: close()"],
    ],
  ])("may read other values with %s", async (_what, lines) => {
    expect(await bothReadSame(...lines)).toBe(false);
  });

  it.each([
    ["a call", ["if conn: return", "log()", ...CLOSE]],
    [
      "a function around the second one",
      ["if conn: return", ...CLOSE_LATER, "late()"],
    ],
    [
      "one write, and a function around the second one",
      ["one = open()", "if one: return", "def late():", "  if one: close()"],
    ],
    [
      "a write on a way that never got to the first one",
      ["if other:", "  conn = open()", "else:", "  if conn: return", ...CLOSE],
    ],
    [
      "a function that reads the list",
      [
        "def count():",
        "  return rows[0]",
        "if rows: return",
        "count()",
        "if rows: close()",
      ],
    ],
  ])("read the same values with %s", async (_what, lines) => {
    expect(await bothReadSame(...lines)).toBe(true);
  });
});

/** The lines where only one of the first and the last `case` can run. */
async function linesOfOneArm(
  ...lines: string[]
): Promise<{ start: number; end: number } | null> {
  const tree = await parsePython(lines.join("\n").concat("\n"));
  const armsIn = (node: PyNode): PyNode[] => [
    ...(node.type === "case_clause" ? [node] : []),
    ...children(node).flatMap(armsIn),
  ];
  const arms = armsIn(tree.rootNode).map(placeOfTest);
  const [first, last] = [arms[0], arms.at(-1)];
  if (first === undefined || last === undefined) {
    throw new Error("the program has no match");
  }
  expect(arms.every(({ isArm }) => isArm)).toBe(true);
  return first.file.linesOfOneArm(first.places, last.places);
}

describe("the tests of two arms", () => {
  it.each([
    ["two values", ['    case "a":', "      one()", '    case "b":']],
    ["a guard", ['    case "a" if rows:', "      one()", '    case "a":']],
    ["a name", ['    case "a" | "b":', "      one()", "    case other:"]],
  ])("run one at a time with %s", async (_what, arms) => {
    const lines = ["def work(kind, rows):", "  match kind:", ...arms];

    expect(await linesOfOneArm(...lines, "      two()")).toEqual({
      start: 1,
      end: 6,
    });
  });

  it("run one at a time in one round of a loop", async () => {
    const lines = [
      "def work(rows):",
      "  for kind in rows:",
      "    match kind:",
      '      case "a":',
      "        one()",
      '      case "b":',
      "        break",
      "  return rows",
    ];

    expect(await linesOfOneArm(...lines)).toEqual({ start: 2, end: 7 });
  });
});
