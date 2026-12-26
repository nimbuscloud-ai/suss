import { describe, expect, it } from "vitest";

import { Database } from "@suss/datalog";

import { enclosingFunction, field, positionalArguments } from "../ast.js";
import { parsePython } from "../parser.js";
import { emitValueFacts, nodeAt, nodeId, readKey } from "./values.js";

import type { PyNode } from "../parser.js";

const FILE = "mod.py";

/** What the argument of `see` can be, as the source writes each value, and `?` for one it doesn't write. */
async function seenIn(...lines: string[]): Promise<string[]> {
  const { rootNode } = await parsePython(`${lines.join("\n")}\n`);
  const db = new Database();
  emitValueFacts(db, FILE, rootNode);
  const read = seenReadIn(rootNode);

  const values = new Set<string>();
  const found = new Set([readKey(FILE, read, enclosingFunction(read))]);
  for (const key of found) {
    const next = [
      "binds",
      "endsHolding",
      "mayHold",
      "elementOf",
      "entersAs",
    ].flatMap((relation) =>
      db.lookup(relation, 0, key).map((row) => ({
        relation,
        key: String(row[1]),
      })),
    );
    for (const one of next) {
      if (one.relation === "elementOf" || one.relation === "entersAs") {
        values.add(`${one.relation} ${textOf(rootNode, one.key)}`);
        continue;
      }
      found.add(one.key);
    }
    if (next.length > 0) {
      continue;
    }
    values.add(db.has("writesUnstated", [key]) ? "?" : textOf(rootNode, key));
  }
  return [...values].sort();
}

/** The source of a key, or the name for the key of one. */
function textOf(root: PyNode, key: string): string {
  return key.includes("#")
    ? key.slice(key.lastIndexOf("#") + 1)
    : (nodeAt(FILE, root, key)?.text.split("\n")[0] ?? key);
}

function seenReadIn(root: PyNode): PyNode {
  const [read] = root
    .descendantsOfType("call")
    .filter((one) => field(one, "function")?.text === "see")
    .flatMap(positionalArguments);
  if (read === undefined) {
    throw new Error("the source doesn't call see(...)");
  }
  return read;
}

describe("a read of a name written more than once", () => {
  it.each<[string, string[], string[]]>([
    ["the last write before it", ["x = f", "x = g", "see(x)", "x = h"], ["g"]],
    [
      "nothing from an arm that returned",
      [
        "def run(c):",
        "  x = f",
        "  if c:",
        "    x = g",
        "    return",
        "  see(x)",
        "  x = h",
      ],
      ["f"],
    ],
    [
      "nothing from an arm that raised",
      ["x = f", "if c:", "  x = g", "  raise E()", "see(x)"],
      ["f"],
    ],
    [
      "a value from each arm that goes on",
      [
        "x = f",
        "if a:",
        "  x = g",
        "elif b:",
        "  x = h",
        "else:",
        "  x = i",
        "see(x)",
      ],
      ["g", "h", "i"],
    ],
    [
      "what the round before left in a loop",
      ["x = f", "while c:", "  see(x)", "  x = g"],
      ["f", "g"],
    ],
    [
      "what a loop's `else` wrote, unless the loop broke off",
      [
        "x = f",
        "for i in xs:",
        "  if i: break",
        "  x = g",
        "else:",
        "  x = h",
        "see(x)",
      ],
      ["f", "g", "h"],
    ],
    [
      "every write of a try, in its except",
      ["x = f", "try:", "  x = g", "  x = h", "except E:", "  see(x)"],
      ["f", "g", "h"],
    ],
    [
      "what the body had before a with that catches",
      ["x = f", "with suppress(E):", "  x = g", "see(x)"],
      ["f", "g"],
    ],
    [
      "what the body wrote in a with that doesn't",
      ["x = f", "with open(p):", "  x = g", "see(x)"],
      ["g"],
    ],
    [
      "what a caller passes, until the first write",
      ["def run(x):", "  see(x)", "  x = g"],
      ["x"],
    ],
    [
      "what a caller passes beside a value the body fills in",
      ["def run(x):", "  if x is None:", "    x = g", "  see(x)"],
      ["g", "x"],
    ],
    [
      "nothing a caller passes once the name is written",
      ["def run(x):", "  x = g", "  see(x)"],
      ["g"],
    ],
    [
      "any later write, in a function that runs later",
      ["x = f", "run = lambda: see(x)", "x = g", "run()", "x = h"],
      ["g", "h"],
    ],
    [
      "what a function writes, once the function exists",
      ["x = f", "def set():", "  global x", "  x = g", "set()", "see(x)"],
      ["f", "g"],
    ],
    [
      "a function's own name, apart from the module's",
      ["x = f", "x = g", "def run():", "  x = h", "  see(x)"],
      ["h"],
    ],
    [
      "the module's name in a default",
      ["x = f", "x = g", "def run(y=see(x)):", "  x = h", "  x = i"],
      ["g"],
    ],
    ["a value no source writes out", ["x = 1", "x += 1", "see(x)"], ["?"]],
    [
      "the value before a sum, inside the sum",
      ["x = f", "if c:", "  x = g", "x += see(x)"],
      ["f", "g"],
    ],
    [
      "the call a name is given of itself",
      ["x = f", "x = x.only(c)", "see(x)"],
      ["x.only(c)"],
    ],
    [
      "what the module has when it calls a method that reads it",
      [
        "x = f",
        "class A:",
        "  def run(self): see(x)",
        "x = g",
        "A().run()",
        "x = h",
      ],
      ["g", "h"],
    ],
    [
      "the last function of a name",
      ["def x(): return 1", "def x(): return 2", "see(x)"],
      ["def x(): return 2"],
    ],
    [
      "a name written in a condition",
      ["x = f", "if a and (x := g):", "  pass", "see(x)"],
      ["f", "g"],
    ],
    [
      "what a case took out of the subject",
      ["x = f", "match row:", "  case Point(at=x):", "    see(x)"],
      ["?"],
    ],
    [
      "the argument it took out of `*args`",
      ["def run(*args):", "  x = f", "  a, x = args", "  see(x)", "  x = g"],
      ["args[1]"],
    ],
    [
      "the argument it took out of `*args`, or the value it had before",
      ["def run(*args):", "  x = f", "  if c: a, x = args", "  see(x)"],
      ["args[1]", "f"],
    ],
  ])("has %s", async (_what, source, expected) => {
    expect(await seenIn(...source)).toEqual(expected);
  });

  it("says that the last branch builds what an earlier one built", async () => {
    const { rootNode } = await parsePython(
      "if a:\n  x = make(1)\nelse:\n  x = make(1)\nsee(x)\n",
    );
    const db = new Database();
    emitValueFacts(db, FILE, rootNode);
    const read = nodeId(FILE, seenReadIn(rootNode));
    const [[, join] = []] = db.lookup("binds", 0, read);
    const built = db
      .lookup("mayHold", 0, String(join))
      .map((row) => String(row[1]))
      .sort();
    expect(built.map((one) => nodeAt(FILE, rootNode, one)?.text)).toEqual([
      "make(1)",
      "make(1)",
    ]);
    expect(db.has("builtAgain", built)).toBe(true);
  });

  it("has the element of the last loop that ran", async () => {
    expect(
      await seenIn(
        "for x in first:",
        "  pass",
        "for x in second:",
        "  pass",
        "see(x)",
      ),
    ).toEqual(["elementOf first", "elementOf second"]);
  });

  it("has what a `with` opened", async () => {
    expect(
      await seenIn("x = f", "with open(p) as x:", "  see(x)", "x = g"),
    ).toEqual(["entersAs open(p)"]);
  });

  it("isn't mixed up with the variable of a comprehension", async () => {
    expect(await seenIn("x = f", "ids = [x.id for x in xs]", "see(x)")).toEqual(
      ["f"],
    );
  });

  it.each([
    ["a list", "ids = [see(x) for x in xs]"],
    ["a generator", "total = sum(see(x) for x in xs)"],
    ["one of two in a function", "ids = [x for x in ys], [see(x) for x in xs]"],
  ])("has the element in a comprehension that makes %s", async (_, line) => {
    expect(await seenIn("for x in first:", "  pass", line)).toEqual([
      "elementOf xs",
    ]);
  });

  it.each([
    ["a comparison with a side missing", "h", ["if x <:", "  see(x)"]],
    ["a bracket that never closes", "h", ["x = g(", "see(x)"]],
    [
      "a method the parser can't place, for its parameter",
      "x",
      ["class A:", "  def f(self) x = 1", "    def g(x):", "      x = see(x)"],
    ],
  ])("still has a value next to %s", async (_, value, lines) => {
    expect(await seenIn("x = f", "x = h", ...lines)).toContain(value);
  });

  it("isn't mixed up with a field of a class", async () => {
    expect(
      await seenIn("x = f", "x = g", "class A:", "  x = h", "  see(x)"),
    ).not.toContain("h");
  });

  it("keeps every write for a read no path gets to", async () => {
    expect(
      await seenIn(
        "def run():",
        "  if c: x = f",
        "  else: x = g",
        "  return",
        "  see(x)",
      ),
    ).toEqual(["f", "g"]);
  });

  it("still says which name it reads", async () => {
    const { rootNode } = await parsePython("x = f\nsee(x)\nx = g\n");
    const db = new Database();
    emitValueFacts(db, FILE, rootNode);
    expect(db.facts("readsName")).toEqual([
      [nodeId(FILE, seenReadIn(rootNode)), `${FILE}#x`],
    ]);
  });
});
