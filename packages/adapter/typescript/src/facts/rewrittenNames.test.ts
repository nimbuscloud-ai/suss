import { Node, SyntaxKind, ts } from "ts-morph";
import { describe, expect, it } from "vitest";

import { enumerateStructuredPaths, UnmodeledFlow } from "@suss/extractor";
import { pointsOf, statementsOfBody } from "@suss/resolution";
import { createTestProject } from "@suss/test-project";

import { bodiesIn } from "../body/index.js";
import { statementsOfFunction } from "../paths/statementsIn.js";
import { declarationBehind } from "../resolve/declarationBehind.js";
import { NO_RUNTIME_SPELLINGS, nodeId } from "./extract.js";
import { linesSeen, randomNameProgram } from "./randomNamePrograms.js";
import { rewrittenNamesIn, type Span, unsetReadsOf } from "./rewrittenNames.js";
import { ResolutionStore } from "./store.js";

import type { Block, SourceFile } from "ts-morph";

function fileOf(source: string, name = "/mod.ts"): SourceFile {
  return createTestProject().createSourceFile(name, source);
}

/** What the argument of `see` can be, as the source writes each value, and `?` for one it doesn't write. */
function seenIn(source: string): string[] {
  const store = new ResolutionStore([], [], {
    ...NO_RUNTIME_SPELLINGS,
    exitCalls: ["process.exit"],
  });
  const read = seenReadIn(fileOf(source));
  const facts = store.factAccess();
  facts.state(read);

  const values = new Set<string>();
  const found = new Set([nodeId(read)]);
  for (const key of found) {
    const next = ["binds", "endsHolding", "mayHold"].flatMap((relation) =>
      facts.db.lookup(relation, 0, key).map((row) => String(row[1])),
    );
    next.forEach((one) => found.add(one));
    if (facts.db.has("writesUnstated", [key])) {
      values.add("?");
    } else if (next.length === 0) {
      values.add(facts.nodeOf(key)?.getText() ?? key);
    }
  }
  return [...values].sort();
}

function seenReadIn(file: SourceFile): Node {
  const [read] = file
    .getDescendantsOfKind(SyntaxKind.CallExpression)
    .filter((one) => one.getExpression().getText() === "see")
    .flatMap((one) => one.getArguments());
  if (read === undefined) {
    throw new Error("the source doesn't call see(...)");
  }
  return read;
}

describe("a read of a local written more than once", () => {
  it.each([
    ["the last write before it", "let x = f; x = g; see(x); x = h;", ["g"]],
    [
      "nothing from an arm that returned",
      "function run(c) { let x = f; if (c) { x = g; return; } see(x); x = h; }",
      ["f"],
    ],
    [
      "nothing from an arm that ends the process",
      "function run(c) { let x = f; if (c) { x = g; process.exit(1); } see(x); }",
      ["f"],
    ],
    [
      "a value from each arm that goes on",
      "let x = f; if (c) { x = g; } else { x = h; } see(x);",
      ["g", "h"],
    ],
    [
      "what the round before left in a loop",
      "let x = f; while (c) { see(x); x = g; }",
      ["f", "g"],
    ],
    [
      "every write of a try, in its catch",
      "let x = f; try { x = g; x = h; } catch { see(x); }",
      ["f", "g", "h"],
    ],
    [
      "what a parameter was called with, until the first write",
      "function run(x) { see(x); x = g; x = h; }",
      ["x"],
    ],
    [
      "the value a parameter was given",
      "function run(x) { if (!x) { x = g; } else { x = h; } see(x); }",
      ["g", "h"],
    ],
    [
      "what callers pass beside a default the body fills in",
      "function run(x) { x = x || f; if (c) { x = g; } see(x); }",
      ["g", "x"],
    ],
    [
      "any later write, in a function that runs later",
      "let x = f; const run = () => see(x); x = g; run(); x = h;",
      ["g", "h"],
    ],
    [
      "no write from before the first mention of a function with two names",
      "let x = f; const run = function again() { see(x); again(); }; x = g; run(); x = h;",
      ["g", "h"],
    ],
    [
      "what a function writes, once it may have run",
      "let x = f; function set() { x = g; } set(); see(x);",
      ["f", "g"],
    ],
    ["a value no source writes out", "let x = 1; x += 1; see(x);", ["?"]],
    [
      "the value before a sum, inside the sum",
      "let x = f; if (c) { x = g; } x += see(x);",
      ["f", "g"],
    ],
    [
      "the property a pattern takes",
      "let x = f; ({ x } = row); see(x);",
      ["?"],
    ],
    [
      "a construction once, when every write builds the same",
      "let x = null; if (a) { x = make(1); } else { x = make(1); } see(x);",
      ["make(1)"],
    ],
    [
      "one name through two declarations",
      "var x = f; see(x); var x = g;",
      ["f"],
    ],
    [
      "the shorthand of an object",
      "let x = f; x = g; const o = { x }; see(o.x);",
      ["o.x"],
    ],
  ])("has %s", (_what, source, expected) => {
    expect(seenIn(source)).toEqual(expected);
  });

  /** `see(x)` after a write of `h`, with a stored function that writes `g` to `x`. */
  const withBetween = (between: string): string =>
    `async function* run(a, b, row, rows) { let x = f; keep(() => { x = g; }); x = h; ${between} see(x); }`;

  it.each([
    "",
    "const one = 1;",
    "const one = a;",
    "const one = [1, a];",
    "const one = { a: 1, b };",
    "const one = () => row.id();",
  ])("has the write alone when only `%s` comes in between", (between) => {
    expect(seenIn(withBetween(between))).toEqual(["h"]);
  });

  it.each([
    "other();",
    "new Other();",
    "tag`a`;",
    "await a;",
    "yield a;",
    "row.id;",
    "row.id = 1;",
    "delete row.id;",
    "rows[a];",
    "const one = a in row;",
    "const one = a + b;",
    "const one = a < b;",
    "const one = `${a}`;",
    "const one = { [a]: 1 };",
    "const one = [...rows];",
    "const one = { ...row };",
    "const { id } = row;",
    "const [one] = rows;",
    "for (const one of rows) {}",
    "class Page extends Base {}",
    "try { b = 1; } finally { other(); }",
    "while (a) { try { break; } finally { other(); } }",
  ])("has what the function writes too after `%s`", (between) => {
    expect(seenIn(withBetween(between))).toEqual(["g", "h"]);
  });

  it("keeps every write for a read no path gets to", () => {
    expect(
      seenIn("function run() { let x = f; x = g; return; see(x); }"),
    ).toEqual(["f", "g"]);
  });

  it("still says which name it reads", () => {
    const read = seenReadIn(fileOf("export let x = f; see(x); x = g;"));
    expect(declarationBehind(read, new ResolutionStore())).toEqual({
      file: "/mod.ts",
      name: "x",
    });
  });
});

describe("a read of a local declared without a value", () => {
  it.each([
    ["may be unset", "let x; if (c) { x = f; } see(x);", true],
    ["may be unset in a chain", "let x; if (c) { x = f; } see(x?.name);", true],
    ["may be unset in a loop", "for (;;) { let x; see(x); x = f; }", true],
    ["has a value after every write", "let x; x = f; see(x);", false],
    [
      "has a value once a test has seen one",
      "function run(c) { let x; if (c) { x = f; } if (!x) return; see(x); }",
      false,
    ],
    [
      "has a value in the arm of a test that has seen one",
      "let x; if (c) { x = f; } if (d && x != null) { see(x); }",
      false,
    ],
    [
      "may be unset after a test on something else",
      "let x; if (c) { x = f; } if (d || x) { see(x); }",
      true,
    ],
  ])("%s", (_what, source, mayBeUnset) => {
    const store = new ResolutionStore();
    const read = seenReadIn(fileOf(source));
    const name = Node.isPropertyAccessExpression(read)
      ? read.getExpression()
      : read;
    expect(store.mayBeUnset(name)).toBe(mayBeUnset);
  });
});

const PROGRAMS = 150;

/** The line a key's node starts on, for a file of random code. */
const lineOf = (file: SourceFile, start: number): number =>
  file.getLineAndColumnAtPos(start).line;

describe("random programs", () => {
  const seed = (Number(process.env.SUSS_FUZZ_SEED) || 20261224) % 1_000_000;

  it("lists every line a run gave a read", () => {
    let compared = 0;
    for (let i = 0; i < PROGRAMS; i++) {
      const source = randomNameProgram(seed + i);
      const listed = linesListedIn(fileOf(source, "/program.js"));
      for (const [read, lines] of linesSeen(source, 60)) {
        const known = listed.get(read);
        if (known === undefined) {
          continue;
        }
        compared++;
        const missed = [...lines].filter((line) => !known.has(line));
        expect(missed, `${read} in program ${seed + i}\n${source}`).toEqual([]);
      }
    }
    expect(compared).toBeGreaterThan(PROGRAMS);
  });

  it("agrees with the paths of a summary on which arms end", () => {
    let ended = 0;
    for (let i = 0; i < PROGRAMS; i++) {
      const file = fileOf(randomNameProgram(seed + i), "/program.js");
      const blocks = file
        .getDescendantsOfKind(SyntaxKind.Block)
        .map((block) => ({
          text: `${labelsAround(block)}for (;;) { ${block.getText()}`,
          isExact: !block.getDescendants().some(mayGoOnInPaths),
        }));
      for (const { text, isExact } of blocks) {
        const ends = endsInPaths(`${text} return; }`);
        if (ends === true || (ends === false && isExact)) {
          ended += Number(ends);
          expect(endsInBody(`${text} after; }`), text).toBe(ends);
        }
      }
    }
    expect(ended).toBeGreaterThan(PROGRAMS / 10);
  });
});

/** Whether the paths of a summary may go on after a statement that always ends, as after a loop, which they take as one that may not run. */
const mayGoOnInPaths = ({ compilerNode }: Node): boolean =>
  ts.isIterationStatement(compilerNode, false) ||
  ts.isLabeledStatement(compilerNode) ||
  ts.isClassStaticBlockDeclaration(compilerNode) ||
  (ts.isTryStatement(compilerNode) && compilerNode.finallyBlock !== undefined);

/**
 * The lines suss lists for each read of a rewritten name, by the read's line and name.
 * A 0 is a value no line wrote: what a caller passes, or a `let` that is still undefined.
 */
function linesListedIn(file: SourceFile): Map<string, Set<number>> {
  const listed = new Map<string, Set<number>>();
  const keys = {
    exitCalls: [],
    keyAt: ({ start, end }: Span) => `${start}-${end}`,
  };
  const rewritten = rewrittenNamesIn(file, keys);
  if (rewritten === null) {
    return listed;
  }
  const unset = new Set(
    file
      .getDescendantsOfKind(SyntaxKind.VariableDeclaration)
      .flatMap((one) => [...unsetReadsOf(one, keys)]),
  );
  const { locals, points } = rewritten;
  // Which name is which comes from the compiler here, so that a scope the
  // body has wrong shows as a read without its lines.
  const declared = new Set<ts.Node>(
    locals.flatMap(({ declarations }) =>
      declarations.map((one) => one.compilerNode),
    ),
  );
  const checker = file.getProject().getTypeChecker().compilerObject;
  const parameters = new Set(
    file
      .getDescendantsOfKind(SyntaxKind.Parameter)
      .map((one) => one.getNameNode().getStart()),
  );
  for (const name of file.getDescendantsOfKind(SyntaxKind.Identifier)) {
    const behind = symbolOf(name.compilerNode, checker)?.declarations ?? [];
    if (!behind.some((one) => declared.has(one))) {
      continue;
    }
    const read = `${lineOf(file, name.getStart())} ${name.getText()}`;
    const lines = listed.get(read) ?? new Set();
    listed.set(read, lines);
    const key = keys.keyAt({ start: name.getStart(), end: name.getEnd() });
    if (unset.has(key)) {
      lines.add(0);
    }
    const point = points.reads.get(key);
    const found = new Set(point === undefined || point === null ? [] : [point]);
    for (const one of found) {
      const inputs = points.joins.get(one);
      if (inputs === undefined) {
        const start = Number.parseInt(one, 10);
        lines.add(parameters.has(start) ? 0 : lineOf(file, start));
      }
      inputs?.forEach((input) => found.add(input));
    }
  }
  return listed;
}

/** The local a name refers to. In `{ url }` the checker gives a name the property's symbol. */
function symbolOf(
  name: ts.Identifier,
  checker: ts.TypeChecker,
): ts.Symbol | undefined {
  const { parent } = name;
  return ts.isShorthandPropertyAssignment(parent) && parent.name === name
    ? checker.getShorthandAssignmentValueSymbol(parent)
    : checker.getSymbolAtLocation(name);
}

/** The labels a `break` or a `continue` in the block can be aimed at. */
function labelsAround(block: Block): string {
  return block
    .getAncestors()
    .filter(Node.isLabeledStatement)
    .map((one) => `${one.getLabel().getText()}: `)
    .join("");
}

/**
 * Whether no path gets to the last `return`, by the paths the summaries are
 * made of. Null for a block they don't read.
 */
function endsInPaths(block: string): boolean | null {
  const run = fileOf(
    `async function* run() { ${block} }`,
    "/one.js",
  ).getFunctionOrThrow("run");
  const after = run.getDescendantsOfKind(SyntaxKind.ReturnStatement).at(-1);
  try {
    const { byTerminal } = enumerateStructuredPaths(
      statementsOfFunction(run, after === undefined ? [] : [after]),
    );
    return byTerminal.size === 0;
  } catch (error) {
    if (error instanceof UnmodeledFlow) {
      return null;
    }
    throw error;
  }
}

/** The same by the steps of a body: whether no path gets to a read of `after`. */
function endsInBody(block: string): boolean {
  const source = ts.createSourceFile(
    "after.js",
    `async function* run() { let after; ${block} }`,
    ts.ScriptTarget.Latest,
    true,
  );
  const [run] = source.statements;
  const { body } = bodiesIn("after.js", source).of(run as ts.Statement);
  const statements = statementsOfBody(body, {
    nameOf: ({ name }) => (name === "after" ? name : null),
    keyOf: (_place, use) => use,
  });
  return !pointsOf(statements, "join").reads.has("read");
}

describe("the order of a file", () => {
  it("hides nothing behind a statement whose names can't be told", () => {
    expect(seenIn("let x = f; x = g; with (o) { x = h; } see(x);")).toEqual([
      "?",
      "g",
    ]);
  });

  it.each([
    ["an object", "const o = { [see(x)]() {} };"],
    ["a class", "class C { [see(x)]() {} }"],
  ])("runs the key of a method in %s where it is written", (_, source) => {
    expect(seenIn(`let x = f; ${source} x = g; x = h;`)).toEqual(["f"]);
  });
});
