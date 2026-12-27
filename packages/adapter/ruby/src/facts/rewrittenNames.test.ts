import { describe, expect, it } from "vitest";

import { Database } from "@suss/datalog";
import { nodeOfKey } from "@suss/resolution";

import { bodyStatements, enclosingDefinition, field } from "../ast.js";
import { parseRuby } from "../parser.js";
import { emitValueFacts, nodeId, readKey } from "./values.js";

import type { RbNode } from "../parser.js";

const FILE = "mod.rb";

async function factsOf(
  source: string,
): Promise<{ db: Database; root: RbNode }> {
  const { rootNode } = await parseRuby(source);
  const db = new Database();
  emitValueFacts(db, FILE, rootNode);
  return { db, root: rootNode };
}

/** What the argument of `see` can be. */
async function seenIn(...lines: string[]): Promise<string[]> {
  const { db, root } = await factsOf(`${lines.join("\n")}\n`);
  return valuesAt(db, root, seenReadIn(root));
}

/** What a read can be, as the source writes each value, and `?` for one it doesn't write. */
function valuesAt(db: Database, root: RbNode, read: RbNode): string[] {
  const values = new Set<string>();
  const found = new Set([readKey(FILE, read, enclosingDefinition(read))]);
  for (const key of found) {
    const next = ["binds", "endsHolding", "mayHold"].flatMap((relation) =>
      db.lookup(relation, 0, key).map((row) => String(row[1])),
    );
    next.forEach((one) => found.add(one));
    const elements = db
      .lookup("elementOf", 0, key)
      .map((row) => `element of ${textOf(root, String(row[1]))}`);
    elements.forEach((one) => values.add(one));
    if (elements.length === 0 && db.has("writesUnstated", [key])) {
      values.add("?");
    } else if (next.length + elements.length === 0) {
      values.add(textOf(root, key));
    }
  }
  return [...values].sort();
}

/** The source of a key, or the name for the key of one. */
function textOf(root: RbNode, key: string): string {
  return key.includes("#")
    ? key.slice(key.lastIndexOf("#") + 1)
    : (nodeOfKey(new Map([[FILE, root]]), key)?.text.split("\n")[0] ?? key);
}

function seenReadIn(root: RbNode): RbNode {
  const [read] = root
    .descendantsOfType("call")
    .filter((one) => field(one, "method")?.text === "see")
    .flatMap((one) => bodyStatements(field(one, "arguments") as RbNode));
  if (read === undefined) {
    throw new Error("the source doesn't call see(...)");
  }
  // `see(x:)` passes the local under its own name.
  return read.type === "pair" ? (field(read, "key") as RbNode) : read;
}

describe("a read of a local written more than once", () => {
  it.each<[string, string[], string[]]>([
    [
      "the last write before it",
      ["x = f(1)", "x = f(2)", "see(x)", "x = f(3)"],
      ["f(2)"],
    ],
    [
      "nothing from an arm that returned",
      [
        "def run(c)",
        "  x = 1",
        "  if c",
        "    x = 2",
        "    return",
        "  end",
        "  see(x)",
        "  x = 3",
        "end",
      ],
      ["1"],
    ],
    [
      "nothing from an arm that raised",
      ["x = 1", "if c", "  x = 2", "  raise E", "end", "see(x)"],
      ["1"],
    ],
    [
      "a value from each arm that goes on",
      [
        "x = 1",
        "if a",
        "  x = 2",
        "elsif b",
        "  x = 3",
        "else",
        "  x = 4",
        "end",
        "see(x)",
      ],
      ["2", "3", "4"],
    ],
    [
      "both values around a write with a condition after it",
      ["x = 1", "x = 2 if c", "see(x)"],
      ["1", "2"],
    ],
    [
      "both sides of a ||=",
      ["x = f(1)", "x ||= f(2)", "see(x)"],
      ["f(1)", "f(2)"],
    ],
    [
      "what the round before left in a loop",
      ["x = 1", "while c", "  see(x)", "  x = 2", "end"],
      ["1", "2"],
    ],
    [
      "what the body wrote, when a loop tests after it",
      ["x = 1", "begin", "  x = 2", "end while c", "see(x)"],
      ["2"],
    ],
    [
      "every write of a begin, in its rescue",
      ["x = 1", "begin", "  x = 2", "  x = 3", "rescue E", "  see(x)", "end"],
      ["1", "2", "3"],
    ],
    [
      "what a caller passes, until the first write",
      ["def run(x)", "  see(x)", "  x = 1", "end"],
      ["x"],
    ],
    [
      "what a caller passes beside a value the body fills in",
      ["def run(x)", "  x = 1 if x.nil?", "  see(x)", "end"],
      ["1", "x"],
    ],
    [
      "nothing a caller passes once the name is written",
      ["def run(x)", "  x = 1", "  see(x)", "end"],
      ["1"],
    ],
    [
      "what a caller passes, in the default of the next parameter",
      ["def run(x, y = see(x))", "  x = 1", "end"],
      ["x"],
    ],
    [
      "the element of a loop, until the block writes its variable",
      ["rows.each do |x|", "  see(x)", "  x = 1", "end"],
      ["element of rows"],
    ],
    [
      "what a block may have written, once the block exists",
      ["x = 1", "later { x = 2 }", "see(x)"],
      ["1", "2"],
    ],
    [
      "nothing from a block that `each` has already run",
      ["x = 1", "rows.each { x = 2 }", "x = 3", "see(x)"],
      ["3"],
    ],
    [
      "any later write, in a block that runs later",
      ["x = 1", "later { see(x) }", "x = 2"],
      ["1", "2"],
    ],
    [
      "what it has where a lambda is first mentioned, in the lambda",
      ["x = 1", "run = -> { see(x) }", "x = 2", "run.call", "x = 3"],
      ["2", "3"],
    ],
    [
      "the same for a lambda made with a call",
      ["x = 1", "run = lambda { see(x) }", "x = 2", "run.call", "x = 3"],
      ["2", "3"],
    ],
    [
      "what a lambda wrote to the local around it",
      ["x = 1", "set = ->(row) { x = row }", "set.call(2)", "see(x)"],
      ["1", "row"],
    ],
    [
      "what a lambda wrote to a parameter around it",
      ["def run(x)", "  later(->(row) { x = row })", "  see(x)", "end"],
      ["row", "x"],
    ],
    [
      "what a lambda wrote to the parameter of a block around it",
      ["rows.each do |x|", "  later(->(row) { x = row })", "  see(x)", "end"],
      ["element of rows", "row"],
    ],
    [
      "nothing a lambda wrote to a parameter of its own",
      ["x = 1", "later(->(x, row) { x = row })", "see(x)"],
      ["1"],
    ],
    [
      "what a lambda wrote to its own parameter, in the lambda",
      ["x = 1", "later(->(x, row) { x = row; see(x) })"],
      ["row"],
    ],
    [
      "nothing a block in a lambda wrote to the block's parameter",
      ["x = 1", "later(->(rows) { rows.each { |x, row| x = row } })", "see(x)"],
      ["1"],
    ],
    [
      "a block's own variable, apart from another block's",
      ["one { x = 1 }", "two { x = 2", "see(x) }"],
      ["2"],
    ],
    [
      "a method's own local, apart from the file's",
      ["x = 1", "x = 2", "def run", "  x = 3", "  see(x)", "end"],
      ["3"],
    ],
    ["a value no source writes out", ["x = 1", "x += 1", "see(x)"], ["?"]],
    [
      "the value before a sum, inside the sum",
      ["x = 1", "x = 2 if c", "x += see(x)"],
      ["1", "2"],
    ],
    [
      "the call a name is given of itself",
      ["x = f(1)", "x = x.only(c)", "see(x)"],
      ["x.only(c)"],
    ],
    [
      "a name written in a condition",
      ["x = 1", "nil if a && (x = 2)", "see(x)"],
      ["1", "2"],
    ],
    [
      "what a pattern took out of the subject",
      ["x = 1", "case row", "in { x: }", "  see(x)", "end"],
      ["?"],
    ],
    [
      "what a pattern may have taken out before it failed",
      ["x = 1", "case row", "in [x, 2]", "  0", "else", "  see(x)", "end"],
      ["1", "?"],
    ],
    [
      "what a regular expression matched",
      ["x = 1", "/(?<x>\\d+)/ =~ row", "see(x)"],
      ["?"],
    ],
    [
      "the value before the statement, in the text of a heredoc",
      ["x = 1", "x = <<~TEXT", "  #{see(x)}", "TEXT", "x = 2"],
      ["1"],
    ],
    [
      "the exception a rescue caught",
      ["x = 1", "begin", "  f", "rescue E => x", "  see(x)", "end"],
      ["rescue E => x"],
    ],
    ["a shorthand key's local", ["x = 1", "x = 2", "see(x:)", "x = 3"], ["2"]],
    [
      "the argument it took out of `*args`",
      [
        "def run(*args)",
        "  x = 1",
        "  a, x = args",
        "  see(x)",
        "  x = 2",
        "end",
      ],
      ["args[1]"],
    ],
    [
      "the argument it took out of `*args`, or the value it had before",
      [
        "def run(*args)",
        "  x = 1",
        "  if c then a, x = args end",
        "  see(x)",
        "end",
      ],
      ["1", "args[1]"],
    ],
  ])("has %s", async (_what, source, expected) => {
    expect(await seenIn(...source)).toEqual(expected);
  });

  /** `see(x)` after a write of 3, with a stored block that writes 2 to `x`. */
  const withBetween = (...between: readonly string[]): string[] => [
    "def run(a, b, row, rows)",
    "  x = 1",
    "  keep { x = 2 }",
    "  x = 3",
    ...between.map((line) => `  ${line}`),
    "  see(x)",
    "end",
  ];

  it.each([
    "",
    "one = 1",
    "one = a",
    "one = [1, a]",
    "one = { a: 1 }",
    "one = -> { row.id }",
  ])("has the write alone when only `%s` comes in between", async (between) => {
    expect(await seenIn(...withBetween(between))).toEqual(["3"]);
  });

  it.each([
    "other()",
    "other",
    "Other.new",
    "yield a",
    "row.id",
    "row.id = 1",
    "rows[a]",
    "one = a + b",
    "one = a <=> b",
    "one = a == b",
    'one = "#{a}"',
    "one = [*rows]",
    "one, two = rows",
    "rows.each { |one| one }",
    "for one in rows do end",
    "class << row; end",
    "begin; b = 1; ensure; other; end",
  ])("has what the block writes too after `%s`", async (between) => {
    expect(await seenIn(...withBetween(between))).toEqual(["2", "3"]);
  });

  it("says that the last branch builds what an earlier one built", async () => {
    const { db, root } = await factsOf(
      "if a\n  x = make(1)\nelse\n  x = make(1)\nend\nsee(x)\n",
    );
    const read = nodeId(FILE, seenReadIn(root));
    const [[, join] = []] = db.lookup("binds", 0, read);
    const built = db
      .lookup("mayHold", 0, String(join))
      .map((row) => String(row[1]))
      .sort();
    expect(built.map((one) => textOf(root, one))).toEqual([
      "make(1)",
      "make(1)",
    ]);
    expect(db.has("builtAgain", built)).toBe(true);
  });

  it.each(["x += 2", "x ||= 2"])(
    "has the value before `%s`, also when the method gives the result back",
    async (last) => {
      const { db, root } = await factsOf(`def run\n  x = 1\n  ${last}\nend\n`);
      const [assignment] = root.descendantsOfType("operator_assignment");
      const read = field(assignment as RbNode, "left") as RbNode;
      expect(valuesAt(db, root, read)).toEqual(["1"]);
    },
  );

  it("is a part of the list between brackets", async () => {
    expect(await seenIn("x = 1", "x = 2", "y = Hash[*see(x)]")).toEqual(["2"]);
  });

  it("is walked in a lambda that a class body writes", async () => {
    expect(
      await seenIn(
        "class A",
        "  scope :open, ->(x) { x = 1; see(x); x = 2 }",
        "end",
      ),
    ).toEqual(["1"]);
  });

  it("keeps every write for a read no path gets to", async () => {
    expect(
      await seenIn(
        "def run",
        "  if c then x = 1 else x = 2 end",
        "  return",
        "  see(x)",
        "end",
      ),
    ).toEqual(["1", "2"]);
  });

  it("has the key of the whole name when a write is under a syntax error", async () => {
    const { root } = await factsOf("x = 1\nsee(x)\nrows.each do |r|\nx = 2\n");
    const read = seenReadIn(root);
    expect(readKey(FILE, read, enclosingDefinition(read))).toBe(`${FILE}#x`);
  });

  it("shares its key with the next read of the same value", async () => {
    const { db, root } = await factsOf(
      "x = 1\nsee(x)\nlog(x)\nx = 2\nsee(x)\n",
    );
    const [first, second, last] = root
      .descendantsOfType("argument_list")
      .map((list) => list.namedChildren[0] as RbNode);
    const keyOf = (read: RbNode | undefined) =>
      read === undefined ? null : readKey(FILE, read, null);
    expect(keyOf(second)).toBe(keyOf(first));
    expect(keyOf(last)).not.toBe(keyOf(first));
    expect(db.lookup("binds", 0, String(keyOf(first)))).toHaveLength(1);
  });

  it("still says which name it reads", async () => {
    const { db, root } = await factsOf("x = 1\nsee(x)\nx = 2\n");
    expect(db.facts("readsName")).toEqual([
      [nodeId(FILE, seenReadIn(root)), `${FILE}#x`],
    ]);
  });
});
