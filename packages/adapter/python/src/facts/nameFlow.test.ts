import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { enumerateStructuredPaths, UnmodeledFlow } from "@suss/extractor";
import { pointsOf, statementsOf } from "@suss/resolution";

import { children, field } from "../ast.js";
import { parsePython } from "../parser.js";
import { lowerPythonBody } from "../paths/lowering.js";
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

type Construct = (one: string, other: string) => string;

/** A statement written further in, as the body of the one around it. */
const inside = (body: string): string => body.replace(/^/gm, "  ");

const CONSTRUCTS: Record<string, Construct> = {
  if: (one) => `if c:\n${one}`,
  "if else": (one, other) => `if c:\n${one}\nelse:\n${other}`,
  elif: (one, other) =>
    `if c:\n${one}\nelif d:\n${other}\nelse:\n${inside("raise E()")}`,
  match: (one, other) =>
    `match c:\n${inside(`case 1:\n${one}\ncase 2:\n${other}`)}`,
  "match with a default": (one, other) =>
    `match c:\n${inside(`case 1:\n${one}\ncase _:\n${other}`)}`,
  "match with a guard": (one, other) =>
    `match c:\n${inside(`case x if x > 1:\n${one}\ncase _ if d:\n${other}`)}`,
  except: (one, other) => `try:\n${one}\nexcept E:\n${other}`,
  "try else": (one, other) =>
    `try:\n${inside("f()")}\nexcept E:\n${one}\nelse:\n${other}`,
  finally: (one, other) => `try:\n${one}\nfinally:\n${other}`,
  with: (one) => `with f():\n${one}`,
  while: (one) => `while c:\n${one}`,
  "while True": (one) => `while True:\n${one}`,
  for: (one) => `for x in xs:\n${one}`,
  "for else": (one, other) => `for x in xs:\n${one}\nelse:\n${other}`,
};

const EXITS = ["f()", "return", "raise E()", "break", "continue"].map(inside);

/** Each construct with every pair of ways out, on its own and in every other construct. */
function* blocks(): Generator<[string, string]> {
  for (const [name, construct] of Object.entries(CONSTRUCTS)) {
    for (const one of EXITS) {
      for (const other of EXITS) {
        const written = construct(one, other);
        yield [name, written];
        for (const [around, outer] of Object.entries(CONSTRUCTS)) {
          yield [
            `${name} in ${around}`,
            outer(inside(written), inside("return")),
          ];
        }
      }
    }
  }
}

describe("the walk of names and the paths of a summary", () => {
  it("agree on which arms end", async () => {
    let compared = 0;
    const apart = new Set<string>();
    for (const [name, written] of blocks()) {
      // With code after a `with` that always leaves, the paths take it that
      // the manager swallows, so they get the block with nothing after it.
      const body = await loopBody(written);
      const ends = endsInPaths(body);
      if (ends === null) {
        continue;
      }
      if (ends || body.descendantsOfType(MAY_GO_ON_IN_PATHS).length === 0) {
        compared++;
        if (endsInWalk(await loopBody(`${written}\nafter`)) !== ends) {
          apart.add(`${name}\n${written}`);
        }
      }
    }
    expect([...apart]).toEqual([]);
    expect(compared).toBeGreaterThan(1000);
  });
});

/** The statements as the body of a loop, where every way out can be written. */
async function loopBody(statements: string): Promise<PyNode> {
  const { rootNode } = await parsePython(
    `for _ in xs:\n${inside(statements)}\n`,
  );
  return field(rootNode.namedChildren[0] as PyNode, "body") as PyNode;
}

/** The paths take a loop as one that may not run, and go on after a `finally` whose body ended. */
const MAY_GO_ON_IN_PATHS = [
  "for_statement",
  "while_statement",
  "finally_clause",
];

/** Whether nothing after the block runs, by the paths. Null for a block they don't read. */
function endsInPaths(body: PyNode): boolean | null {
  try {
    const { statements, terminalsByStmt } = lowerPythonBody(body, []);
    return (
      enumerateStructuredPaths({ statements, terminalsByStmt }).fallthrough
        .length === 0
    );
  } catch (error) {
    if (error instanceof UnmodeledFlow) {
      return null;
    }
    throw error;
  }
}

/** The same by the walk: whether the name written at the end of the block has a path to it. */
function endsInWalk(body: PyNode): boolean {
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
