import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";
import { Language as Grammar, Parser } from "web-tree-sitter";

import { enumerateStructuredPaths, UnmodeledFlow } from "@suss/extractor";
import { pointsOf, statementsOf } from "@suss/resolution";

import { children, field } from "../ast.js";
import { parseRuby } from "../parser.js";
import { lowerRubyBody } from "../paths/lowering.js";
import { flowOf, hasFlow, type NamePlace } from "./nameFlow.js";

import type { Language } from "@suss/resolution";
import type { RbNode } from "../parser.js";

describe("the table of constructs", () => {
  it("says how every kind of node runs", async () => {
    await Parser.init();
    const grammar = await Grammar.load(
      fileURLToPath(
        new URL("../../grammar/tree-sitter-ruby.wasm", import.meta.url),
      ),
    );
    const kinds = grammar.types.filter(
      (kind, id) =>
        kind !== undefined &&
        grammar.nodeTypeIsNamed(id) &&
        grammar.nodeTypeIsVisible(id),
    );
    expect(kinds).toContain("while_modifier");
    expect([...new Set(kinds)].filter((kind) => !hasFlow(kind))).toEqual([]);
  });
});

type Construct = (one: string, other: string) => string;

const CONSTRUCTS: Record<string, Construct> = {
  if: (one) => `if c\n${one}\nend`,
  "if else": (one, other) => `if c\n${one}\nelse\n${other}\nend`,
  elsif: (one, other) => `if c\n${one}\nelsif d\n${other}\nelse\nraise E\nend`,
  unless: (one, other) => `unless c\n${one}\nelse\n${other}\nend`,
  "modifier if": (one) => `(${one}) if c`,
  "ternary operator": (one, other) => `c ? (${one}) : (${other})`,
  and: (one) => `c && (${one})`,
  or: (one) => `(${one}) || c`,
  case: (one, other) => `case c\nwhen 1\n${one}\nwhen 2, d\n${other}\nend`,
  "case with a default": (one, other) =>
    `case c\nwhen 1\n${one}\nelse\n${other}\nend`,
  "case in": (one, other) =>
    `case c\nin { a: } if a\n${one}\nin [b, *]\n${other}\nend`,
  "case in with a default": (one, other) =>
    `case c\nin { a: }\n${one}\nelse\n${other}\nend`,
  rescue: (one, other) => `begin\n${one}\nrescue E\n${other}\nend`,
  "rescue else": (one, other) =>
    `begin\nf\nrescue E => e\n${one}\nelse\n${other}\nend`,
  ensure: (one, other) => `begin\n${one}\nensure\n${other}\nend`,
  while: (one) => `while c\n${one}\nend`,
  "while true": (one) => `while true\n${one}\nend`,
  "begin while": (one) => `begin\n${one}\nend while c`,
  for: (one) => `for x in xs\n${one}\nend`,
  "a block": (one) => `f do\n${one}\nend`,
};

const EXITS = ["f", "return", "raise E", "break", "next"];

/** Each construct with every pair of ways out, on its own and in every other construct. */
function* blocks(): Generator<[string, string]> {
  for (const [name, construct] of Object.entries(CONSTRUCTS)) {
    for (const one of EXITS) {
      for (const other of EXITS) {
        const written = construct(one, other);
        yield [name, written];
        for (const [around, outer] of Object.entries(CONSTRUCTS)) {
          yield [`${name} in ${around}`, outer(written, "return")];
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
      const body = await loopBody(`${written}\nafter`);
      const ends = endsInPaths(body);
      if (ends === null) {
        continue;
      }
      if (ends || body.descendantsOfType(MAY_GO_ON_IN_PATHS).length === 0) {
        compared++;
        if (endsInWalk(body) !== ends) {
          apart.add(`${name}\n${written}`);
        }
      }
    }
    expect([...apart]).toEqual([]);
    expect(compared).toBeGreaterThan(1000);
  });
});

/** The statements as the body of a loop, where every way out can be written. */
async function loopBody(statements: string): Promise<RbNode> {
  const { rootNode } = await parseRuby(`while go\n${statements}\nend\n`);
  return field(rootNode.namedChildren[0] as RbNode, "body") as RbNode;
}

/** The paths take a loop as one that may not run, and go on after an `ensure` whose body ended. */
const MAY_GO_ON_IN_PATHS = [
  "while",
  "while_modifier",
  "for",
  "do_block",
  "ensure",
];

/** Whether nothing after the block runs, by the paths. Null for a block they don't read. */
function endsInPaths(body: RbNode): boolean | null {
  try {
    const { statements, terminalsByStmt } = lowerRubyBody(body, [], {
      endings: true,
    });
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
function endsInWalk(body: RbNode): boolean {
  const language: Language<NamePlace> = {
    flowOf: (place) => flowOf(place as RbNode),
    childrenOf: (place) => children(place as RbNode),
    nameAt: (place) =>
      "text" in place && place.text === "after" ? "after" : null,
    keyOf: () => "after",
    startsNew: () => false,
    functionNamed: () => null,
  };
  return !pointsOf(statementsOf(children(body), language), "join").reads.has(
    "after",
  );
}
